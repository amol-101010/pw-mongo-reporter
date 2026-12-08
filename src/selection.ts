import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

export interface SelectionOptions {
  config: string;
  spec?: string;
  project?: string;
  grep: string;
  grepInvert: string;
  list: boolean;
}

export function resolveConfigFile(config: string | undefined, cwd: string): string {
  const found = config || ["ts", "js", "mts", "mjs", "cts", "cjs"]
    .map(ext => "playwright.config." + ext).find(file => existsSync(path.resolve(cwd, file)));
  if (!found) throw new Error("Selection requires a Playwright config file. Supply --config.");
  return found;
}

export function parseSelectionArgs(args: string[], cwd = process.cwd()): SelectionOptions {
  const values: Record<string, string> = {};
  let list = false;
  const valid = new Set(["--config", "--spec", "--project", "--grep", "--grep-invert"]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--list") { list = true; continue; }
    if (!valid.has(arg) || args[i + 1] === undefined) throw new Error("Usage: pw-mongo run [--config file] [--spec file] [--project name] [--grep pattern] [--grep-invert pattern] [--list]");
    values[arg] = args[++i];
  }
  const config = resolveConfigFile(values["--config"], cwd);
  const grep = values["--grep"] ?? ".*";
  const grepInvert = values["--grep-invert"] ?? "(?!)";
  try { new RegExp(grep); new RegExp(grepInvert); }
  catch { throw new Error("Invalid selection regular expression."); }
  if (values["--project"]?.includes("*")) throw new Error("Selection requires a literal project name.");
  return { config: path.resolve(cwd, config), spec: values["--spec"], project: values["--project"], grep, grepInvert, list };
}

export function selectionConfigSource(options: SelectionOptions) {
  const specifier = "./" + path.basename(options.config);
  // Only allowlisted selection fields are overridden. Original fixtures, use, setup and reporters are retained.
  return `import original from ${JSON.stringify(specifier)};
const configuration = original;
const selectedProject = ${JSON.stringify(options.project || "")};
const include = new RegExp(${JSON.stringify(options.grep)});
const exclude = new RegExp(${JSON.stringify(options.grepInvert)});
const dependencies = new Set((configuration.projects || []).flatMap(project => [...(project.dependencies || []), ...(project.teardown ? [project.teardown] : [])]));
export default {
  ...configuration,
  grep: include,
  grepInvert: exclude,
  ...(configuration.projects && {
    projects: configuration.projects.map(project => {
      const primary = selectedProject ? (project.name || "").toLowerCase() === selectedProject.toLowerCase() : !dependencies.has(project.name);
      return primary ? { ...project, grep: include, grepInvert: exclude } : {
        ...project, grep: project.grep ?? configuration.grep ?? /.*/,
        grepInvert: project.grepInvert ?? configuration.grepInvert ?? null,
      };
    }),
  }),
};
`;
}

function literalSpecPattern(file: string) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return "(?:^|[\\\\/])" + file.replace(/\\/g, "/").split("/").map(escape).join("[\\\\/]") + "$";
}

/** Writes the temporary selection config beside the original, runs `fn`, and always removes the file. */
export async function withSelectionConfig<T>(
  options: SelectionOptions,
  fn: (temporaryConfig: string, cli: string) => Promise<T>,
): Promise<T> {
  if (!existsSync(options.config)) throw new Error("Selection config file does not exist.");
  const requireFromProject = createRequire(path.join(path.dirname(options.config), "package.json"));
  const cli = requireFromProject.resolve("@playwright/test/cli");
  const temporaryConfig = path.join(path.dirname(options.config), ".pw-mongo-selection-" + randomUUID() + ".ts");
  await writeFile(temporaryConfig, selectionConfigSource(options), { flag: "wx" });
  try {
    return await fn(temporaryConfig, cli);
  } finally {
    await unlink(temporaryConfig);
  }
}

export async function runSelection(args: string[]): Promise<number> {
  const cwd = process.cwd();
  const options = parseSelectionArgs(args, cwd);
  return withSelectionConfig(options, (temporaryConfig, cli) => {
    const command = ["test"];
    if (options.spec) command.push(literalSpecPattern(options.spec));
    command.push("--config", temporaryConfig, "--grep", options.grep, "--grep-invert", options.grepInvert);
    if (options.project) command.push("--project", options.project);
    if (options.list) command.push("--list");
    return new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...command], {
        cwd, stdio: "inherit", windowsHide: true,
        env: { ...process.env, MONGO_REPORTER_ORIGINAL_CONFIG: options.config },
      });
      child.once("error", reject);
      child.once("exit", code => resolve(code ?? 1));
    });
  });
}
