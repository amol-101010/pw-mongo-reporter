import os from "node:os";
import path from "node:path";
import type { Collection } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { buildCatalogDocuments, catalogKey, parseCatalogArgs, runCatalog, staleFilter, type CatalogDependencies, type PlaywrightJsonReport } from "../src/catalog";
import type { CatalogDocument } from "../src/schema";

const rootDir = path.resolve("repo", "tests");
const now = new Date("2026-01-02T03:04:05Z");
const context = { discoveryId: "abc123", now, repository: { name: "shop", url: "https://example.com/shop.git" }, branch: "main", commitSha: "deadbeef" };
const location = { file: "ignored", line: 1, column: 1 };

const report: PlaywrightJsonReport = {
  config: {
    rootDir,
    projects: [
      { name: "setup", testDir: rootDir, retries: 0 },
      { name: "chromium", testDir: rootDir, retries: 2 },
      { name: "webkit", testDir: rootDir, retries: 2 },
    ],
  },
  suites: [
    {
      title: "auth\\login.spec.ts", file: "auth\\login.spec.ts",
      specs: [
        {
          title: "signs in @critical", id: "s1", file: "auth\\login.spec.ts", line: 4, column: 1,
          tags: ["feature:login", "role:buyer", "app:store", "type:smoke", "critical"],
          tests: [
            { projectName: "chromium", timeout: 30000, expectedStatus: "passed", annotations: [{ type: "owner", description: "team-id", location }, { type: "owner", description: "team-id" }] },
            { projectName: "webkit", timeout: 30000, expectedStatus: "passed", annotations: [] },
          ],
        },
      ],
      suites: [
        {
          title: "Magic link",
          specs: [
            { title: "works", id: "s2", file: "auth\\login.spec.ts", line: 20, column: 5, tags: [], tests: [{ projectName: "chromium", expectedStatus: "passed", annotations: [] }] },
            { title: "later", id: "s3", file: "auth\\login.spec.ts", line: 30, column: 5, tags: [], tests: [{ projectName: "chromium", expectedStatus: "skipped", annotations: [{ type: "skip", location }] }] },
            { title: "broken", id: "s4", file: "auth\\login.spec.ts", line: 40, column: 5, tags: [], tests: [{ projectName: "chromium", expectedStatus: "skipped", annotations: [{ type: "fixme", description: "not built", location }] }] },
          ],
          suites: [
            { title: "Nested", specs: [{ title: "deep", id: "s5", file: "auth\\login.spec.ts", line: 50, column: 7, tags: [], tests: [{ projectName: "chromium", annotations: [] }] }] },
          ],
        },
      ],
    },
    {
      title: "global.setup.ts", file: "global.setup.ts",
      specs: [{ title: "seed data", id: "s6", file: "global.setup.ts", line: 1, column: 1, tags: [], tests: [{ projectName: "setup", expectedStatus: "passed", annotations: [] }] }],
    },
  ],
};

const docs = buildCatalogDocuments(report, context);
const find = (name: string, project = "chromium") => docs.find(d => d.testName === name && d.projectName === project)!;

describe("buildCatalogDocuments", () => {
  it("creates one document per test and project, including dependency projects", () => {
    expect(docs).toHaveLength(7);
    expect(docs.filter(d => d.projectName === "setup").map(d => d.testName)).toEqual(["seed data"]);
    expect(docs.filter(d => d.testName.startsWith("signs in")).map(d => d.projectName)).toEqual(["chromium", "webkit"]);
  });

  it("fills identity, tags and dimensions the way results do", () => {
    const doc = find("signs in @critical");
    expect(doc).toMatchObject({
      schemaVersion: 1, testFilePath: "auth/login.spec.ts", testSuite: "auth/login", testName: "signs in @critical",
      titlePath: ["signs in @critical"], testLocation: { file: "auth/login.spec.ts", line: 4, column: 1 },
      tags: ["feature:login", "role:buyer", "app:store", "type:smoke", "critical"],
      dimensions: { feature: "login", role: "buyer", app: "store", testType: "smoke" },
      retries: 2, timeout: 30000, expectedStatus: "passed", testId: "s1",
      repository: { name: "shop", url: "https://example.com/shop.git" }, branch: "main", commitSha: "deadbeef",
      discoveryId: "abc123", firstSeenAt: now, lastSeenAt: now,
    });
  });

  it("keeps the describe chain in titlePath but only the title in testName", () => {
    expect(find("works").titlePath).toEqual(["Magic link", "works"]);
    expect(find("deep").titlePath).toEqual(["Magic link", "Nested", "deep"]);
    expect(find("deep").testName).toBe("deep");
    expect(find("works").dimensions).toBeUndefined();
  });

  it("records static skip and fixme annotations without locations, and removes duplicates", () => {
    expect(find("later")).toMatchObject({ expectedStatus: "skipped", annotations: [{ type: "skip" }] });
    expect(find("broken").annotations).toEqual([{ type: "fixme", description: "not built" }]);
    expect(find("signs in @critical").annotations).toEqual([{ type: "owner", description: "team-id" }]);
  });

  it("uses POSIX separators for files written with Windows separators", () => {
    expect(docs.every(d => !d.testFilePath.includes("\\"))).toBe(true);
    expect(find("works").testFilePath).toBe("auth/login.spec.ts");
  });

  it("omits optional fields that are unknown", () => {
    const [doc] = buildCatalogDocuments(report, { discoveryId: "x", now });
    expect(doc).not.toHaveProperty("repository");
    expect(doc).not.toHaveProperty("branch");
    expect(doc.catalogKey.startsWith("local::")).toBe(true);
    expect(find("deep")).not.toHaveProperty("timeout");
  });
});

describe("catalogKey", () => {
  it("is stable and unique across projects", () => {
    const keys = docs.map(d => d.catalogKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(find("signs in @critical").catalogKey).toBe("shop::chromium::auth/login.spec.ts::signs in @critical");
    expect(find("signs in @critical", "webkit").catalogKey).toBe("shop::webkit::auth/login.spec.ts::signs in @critical");
    expect(buildCatalogDocuments(report, { ...context, discoveryId: "other" }).map(d => d.catalogKey)).toEqual(keys);
    expect(catalogKey(undefined, "p", "a.spec.ts", ["d", "t"])).toBe("local::p::a.spec.ts::d > t");
  });

  it("ignores a repeated key instead of producing duplicates", () => {
    const duplicated = { ...report, suites: [...report.suites, report.suites[1]] };
    expect(buildCatalogDocuments(duplicated, context)).toHaveLength(docs.length);
  });
});

const configFile = path.join(os.tmpdir(), "pw-mongo-catalog-test", "playwright.config.ts");

describe("parseCatalogArgs", () => {
  it("accepts the documented flags", () => {
    expect(parseCatalogArgs(["--config", configFile, "--project", "chromium", "--prune", "--dry-run"])).toEqual({
      config: configFile, project: "chromium", prune: true, dryRun: true,
    });
    expect(parseCatalogArgs(["--config", configFile])).toMatchObject({ prune: false, dryRun: false, project: undefined });
  });

  it("rejects unknown flags, missing values and wildcard projects", () => {
    expect(() => parseCatalogArgs(["--config", configFile, "--force"])).toThrow(/^Usage: pw-mongo catalog/);
    expect(() => parseCatalogArgs(["--project"])).toThrow(/^Usage: pw-mongo catalog/);
    expect(() => parseCatalogArgs(["--config", configFile, "--project", "chr*"])).toThrow(/^Catalog requires a literal project name/);
  });
});

function fakeStore(counts = { upserted: 2, stale: 3 }) {
  const calls = { bulk: 0, count: [] as unknown[], remove: [] as unknown[], closed: false };
  const collection = {
    bulkWrite: async () => { calls.bulk++; return { upsertedCount: counts.upserted }; },
    countDocuments: async (filter: unknown) => { calls.count.push(filter); return counts.stale; },
    deleteMany: async (filter: unknown) => { calls.remove.push(filter); return { deletedCount: counts.stale }; },
  } as unknown as Collection<CatalogDocument>;
  return { calls, store: { collection, close: async () => { calls.closed = true; } } };
}

function deps(over: Partial<CatalogDependencies> = {}) {
  const log: string[] = [];
  const warn: string[] = [];
  const dependencies: Partial<CatalogDependencies> = {
    discover: async () => report, log: m => log.push(m), warn: m => warn.push(m),
    open: vi.fn(async () => { throw new Error("open must not be called"); }), writeFallback: vi.fn(async () => undefined), ...over,
  };
  return { dependencies, log, warn };
}

const env = { MONGO_URL: "mongodb://user:secret@db.example:27017/x" };

describe("runCatalog", () => {
  it("dry run prints a summary and samples, never connects and needs no MONGO_URL", async () => {
    const { dependencies, log } = deps();
    expect(await runCatalog(["--config", configFile, "--dry-run"], dependencies, {})).toBe(0);
    expect(log[0]).toMatch(/^\[mongo-reporter\] catalog \(dry run\): 7 tests discovered, nothing written/);
    expect(log).toHaveLength(4);
    expect(dependencies.open).not.toHaveBeenCalled();
    expect(log.join("\n")).not.toMatch(/mongodb:|secret/);
  });

  it("requires MONGO_URL when it would write", async () => {
    await expect(runCatalog(["--config", configFile], deps().dependencies, {})).rejects.toThrow(/^Set MONGO_URL/);
  });

  it("refuses to write an empty catalog", async () => {
    const { dependencies } = deps({ discover: async () => ({ ...report, suites: [] }) });
    await expect(runCatalog(["--config", configFile], dependencies, env)).rejects.toThrow(/^Catalog discovery found no tests/);
  });

  it("upserts and reports new and not-seen documents without deleting anything", async () => {
    const { calls, store } = fakeStore();
    const { dependencies, log } = deps({ open: async () => store });
    expect(await runCatalog(["--config", configFile], dependencies, env)).toBe(0);
    expect(log[0]).toMatch(/^\[mongo-reporter\] catalog: 7 tests discovered, 2 new, 3 not seen this time \(discovery [0-9a-f]{16}\)$/);
    expect(calls.bulk).toBe(1);
    expect(calls.remove).toEqual([]);
    expect(calls.count[0]).toMatchObject({ discoveryId: { $ne: expect.any(String) } });
    expect(calls.closed).toBe(true);
  });

  it("prunes only documents of other discoveries, limited to the discovered projects with --project", async () => {
    const { calls, store } = fakeStore();
    const { dependencies, log } = deps({ open: async () => store });
    await runCatalog(["--config", configFile, "--prune", "--project", "chromium"], dependencies, env);
    expect(log[0]).toMatch(/2 new, 3 removed/);
    expect(calls.count).toEqual([]);
    expect(calls.remove[0]).toMatchObject({ discoveryId: { $ne: expect.any(String) }, projectName: { $in: ["chromium", "webkit", "setup"] } });
  });

  it("writes a fallback file and exits non-zero when MongoDB fails, without leaking the connection string", async () => {
    const writeFallback = vi.fn(async () => undefined);
    const { dependencies, warn, log } = deps({ open: async () => { throw new Error("connect mongodb://user:secret@db.example failed"); }, writeFallback });
    expect(await runCatalog(["--config", configFile], dependencies, { ...env, MONGO_REPORTER_CATALOG_FALLBACK: "out/catalog.jsonl" })).toBe(1);
    expect(writeFallback).toHaveBeenCalledWith("out/catalog.jsonl", expect.arrayContaining([expect.objectContaining({ schemaVersion: 1 })]));
    expect(warn[0]).toContain("pw-mongo upload --catalog out/catalog.jsonl");
    expect([...warn, ...log].join("\n")).not.toMatch(/secret|mongodb:\/\//);
  });
});

describe("staleFilter", () => {
  it("matches documents without a repository when there is none", () => {
    expect(staleFilter(undefined, "id")).toEqual({ repository: { $exists: false }, discoveryId: { $ne: "id" } });
    expect(staleFilter({ name: "shop" }, "id", ["a"])).toEqual({ "repository.name": "shop", discoveryId: { $ne: "id" }, projectName: { $in: ["a"] } });
  });
});
