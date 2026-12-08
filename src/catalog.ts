import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Collection } from "mongodb";
import { detectRunMetadata } from "./ci";
import { repositoryIdentity } from "./execution";
import { parseDimensions, plainAnnotations, suiteName, titleTags } from "./identity";
import type { CatalogDocument, TestStatus } from "./schema";
import { resolveConfigFile, withSelectionConfig, type SelectionOptions } from "./selection";
import { createClient, ensureCatalogIndexes, upsertCatalog, writeCatalogFallback } from "./writer";

/** The part of `playwright test --list --reporter=json` that the catalog reads. */
export interface PlaywrightJsonReport {
  config: { rootDir: string; projects?: Array<{ name: string; testDir?: string; retries?: number }> };
  suites: JsonSuite[];
}
interface JsonSuite { title: string; file?: string; specs?: JsonSpec[]; suites?: JsonSuite[] }
interface JsonSpec {
  title: string; id: string; file: string; line: number; column: number; tags?: string[];
  tests: Array<{ projectName: string; timeout?: number; expectedStatus?: string; annotations?: Array<{ type: string; description?: string; location?: unknown }> }>;
}

export interface CatalogContext {
  repository?: { name: string; url?: string };
  branch?: string;
  commitSha?: string;
  discoveryId: string;
  now: Date;
  includeTitleTags?: boolean;
}

export function catalogKey(repositoryName: string | undefined, projectName: string, testFilePath: string, titlePath: string[]): string {
  return `${repositoryName ?? "local"}::${projectName}::${testFilePath}::${titlePath.join(" > ")}`;
}

/** Pure parser: Playwright's JSON list report to catalog documents. Identity fields use the same helpers as the reporter. */
export function buildCatalogDocuments(report: PlaywrightJsonReport, context: CatalogContext): CatalogDocument[] {
  const { repository, branch, commitSha, discoveryId, now, includeTitleTags = true } = context;
  const projects = new Map((report.config.projects ?? []).map(project => [project.name, project]));
  const documents = new Map<string, CatalogDocument>();

  const visit = (suite: JsonSuite, describes: string[]) => {
    for (const spec of suite.specs ?? []) {
      const titlePath = [...describes, spec.title];
      const testFilePath = spec.file.replace(/\\/g, "/");
      const absoluteFile = path.resolve(report.config.rootDir, testFilePath);
      const tags = titleTags(spec.tags ?? [], spec.title, includeTitleTags);
      const dimensions = parseDimensions(tags);
      for (const test of spec.tests) {
        const project = projects.get(test.projectName);
        const key = catalogKey(repository?.name, test.projectName, testFilePath, titlePath);
        if (documents.has(key)) continue;
        documents.set(key, {
          schemaVersion: 1, catalogKey: key, ...(repository && { repository }),
          testId: spec.id, testFilePath, testSuite: suiteName(project?.testDir ?? report.config.rootDir, absoluteFile),
          testName: spec.title, titlePath, testLocation: { file: testFilePath, line: spec.line, column: spec.column },
          projectName: test.projectName, tags, ...(dimensions && { dimensions }),
          annotations: plainAnnotations(test.annotations ?? []),
          expectedStatus: (test.expectedStatus ?? "passed") as TestStatus, retries: project?.retries ?? 0,
          ...(test.timeout !== undefined && { timeout: test.timeout }),
          ...(branch && { branch }), ...(commitSha && { commitSha }),
          discoveryId, firstSeenAt: now, lastSeenAt: now,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, [...describes, child.title]);
  };
  // Top-level suites are files. Their titles are file names, not describe blocks.
  for (const file of report.suites) visit(file, []);
  return Array.from(documents.values());
}

export interface CatalogOptions { config: string; project?: string; prune: boolean; dryRun: boolean }

const CATALOG_USAGE = "Usage: pw-mongo catalog [--config file] [--project name] [--prune] [--dry-run]";

export function parseCatalogArgs(args: string[], cwd = process.cwd()): CatalogOptions {
  const values: Record<string, string> = {};
  let prune = false;
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--prune") { prune = true; continue; }
    if (arg === "--dry-run") { dryRun = true; continue; }
    if ((arg !== "--config" && arg !== "--project") || args[i + 1] === undefined) throw new Error(CATALOG_USAGE);
    values[arg] = args[++i];
  }
  if (values["--project"]?.includes("*")) throw new Error("Catalog requires a literal project name.");
  return { config: path.resolve(cwd, resolveConfigFile(values["--config"], cwd)), project: values["--project"], prune, dryRun };
}

/** Lists every test of the config, ignoring grep filters, through the temporary-config technique of `pw-mongo run`. */
export async function discoverTests(options: CatalogOptions, cwd = process.cwd()): Promise<PlaywrightJsonReport> {
  const selection: SelectionOptions = { config: options.config, project: options.project, grep: ".*", grepInvert: "(?!)", list: true };
  const output = path.join(tmpdir(), "pw-mongo-catalog-" + randomBytes(8).toString("hex") + ".json");
  try {
    const code = await withSelectionConfig(selection, (temporaryConfig, cli) => {
      const command = ["test", "--list", "--reporter=json", "--config", temporaryConfig, "--grep", ".*", "--grep-invert", "(?!)"];
      if (options.project) command.push("--project", options.project);
      return new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, [cli, ...command], {
          cwd, stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
          env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: output, MONGO_REPORTER_ENABLED: "false", MONGO_REPORTER_ORIGINAL_CONFIG: options.config },
        });
        child.once("error", reject);
        child.once("exit", status => resolve(status ?? 1));
      });
    });
    let report: PlaywrightJsonReport & { errors?: unknown[] };
    try { report = JSON.parse(await readFile(output, "utf8")); }
    catch { throw new Error("Catalog discovery produced no report (Playwright exited with code " + code + ")."); }
    // A partial catalog would make --prune delete real tests, so any discovery error aborts.
    if (code !== 0 || report.errors?.length) throw new Error("Catalog discovery failed (Playwright exited with code " + code + "). Nothing was written.");
    return report;
  } finally {
    await unlink(output).catch(() => undefined);
  }
}

export interface CatalogStore {
  collection: Collection<CatalogDocument>;
  close(): Promise<void>;
}

export interface CatalogDependencies {
  discover(options: CatalogOptions): Promise<PlaywrightJsonReport>;
  open(url: string, dbName: string, collectionName: string): Promise<CatalogStore>;
  writeFallback(file: string, docs: CatalogDocument[]): Promise<void>;
  log(message: string): void;
  warn(message: string): void;
}

const defaults: CatalogDependencies = {
  discover: options => discoverTests(options),
  async open(url, dbName, collectionName) {
    const client = createClient(url);
    await client.connect();
    const collection = client.db(dbName).collection<CatalogDocument>(collectionName);
    await ensureCatalogIndexes(collection);
    return { collection, close: () => client.close() };
  },
  writeFallback: writeCatalogFallback,
  log: message => console.info(message),
  warn: message => console.warn(message),
};

/** Documents of the same repository that this discovery did not see. Scoped to the discovered projects when `--project` was used. */
export function staleFilter(repository: { name: string } | undefined, discoveryId: string, projects?: string[]) {
  return {
    ...(repository ? { "repository.name": repository.name } : { repository: { $exists: false } }),
    discoveryId: { $ne: discoveryId },
    ...(projects && { projectName: { $in: projects } }),
  };
}

/** Returns the process exit code. */
export async function runCatalog(args: string[], overrides: Partial<CatalogDependencies> = {}, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const deps = { ...defaults, ...overrides };
  const options = parseCatalogArgs(args);
  const report = await deps.discover(options);
  const discoveryId = randomBytes(8).toString("hex");
  const { repository } = repositoryIdentity(path.dirname(options.config));
  const { branch, commitSha } = detectRunMetadata(env);
  const docs = buildCatalogDocuments(report, { repository, branch, commitSha, discoveryId, now: new Date() });
  if (!docs.length) throw new Error("Catalog discovery found no tests. Nothing was written.");

  if (options.dryRun) {
    deps.log(`[mongo-reporter] catalog (dry run): ${docs.length} tests discovered, nothing written (discovery ${discoveryId})`);
    for (const doc of docs.slice(0, 3)) deps.log(JSON.stringify(doc, null, 2));
    return 0;
  }

  const url = env.MONGO_URL;
  if (!url) throw new Error("Set MONGO_URL to your MongoDB connection URI.");
  const dbName = env.MONGO_DB_NAME || "playwright_tests";
  const collectionName = env.MONGO_CATALOG_COLLECTION || "test_catalog";
  let store: CatalogStore | undefined;
  try {
    store = await deps.open(url, dbName, collectionName);
    const { inserted } = await upsertCatalog(store.collection, docs);
    const scope = options.project ? Array.from(new Set(docs.map(doc => doc.projectName))) : undefined;
    const filter = staleFilter(repository, discoveryId, scope);
    let summary: string;
    if (options.prune) {
      const { deletedCount } = await store.collection.deleteMany(filter);
      summary = `${deletedCount} removed`;
    } else {
      summary = `${await store.collection.countDocuments(filter)} not seen this time`;
    }
    deps.log(`[mongo-reporter] catalog: ${docs.length} tests discovered, ${inserted} new, ${summary} (discovery ${discoveryId})`);
    return 0;
  } catch {
    const fallback = env.MONGO_REPORTER_CATALOG_FALLBACK || "mongo-catalog-fallback.jsonl";
    try {
      await deps.writeFallback(fallback, docs);
      deps.warn(`[mongo-reporter] MongoDB write failed. Saved ${docs.length} catalog documents to ${fallback}. Import them with: pw-mongo upload --catalog ${fallback}`);
    } catch {
      deps.warn("[mongo-reporter] MongoDB write failed and the fallback file could not be written.");
    }
    return 1;
  } finally {
    await store?.close().catch(() => undefined);
  }
}
