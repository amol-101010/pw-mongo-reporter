import { execFileSync } from "node:child_process";
import path from "node:path";
import type { FullConfig, FullProject } from "@playwright/test/reporter";
import type { ExecutionContext, ExecutionProject, RecordedPattern } from "./schema";

function git(cwd: string, args: string[]) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    }).trim() || undefined;
  } catch { return undefined; }
}

export function safeRepositoryUrl(raw?: string) {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return undefined;
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
    return url.toString();
  } catch {
    const ssh = /^git@([\w.-]+):([\w./-]+)$/.exec(raw);
    return ssh ? "ssh://" + ssh[1] + "/" + ssh[2] : undefined;
  }
}

export function patterns(input: string | RegExp | (string | RegExp)[] | null | undefined): RecordedPattern[] {
  return (input == null ? [] : Array.isArray(input) ? input : [input]).map(value =>
    value instanceof RegExp ? { kind: "regex", source: value.source, flags: value.flags }
      : { kind: "glob", source: value });
}

/** Repository root and a credential-free identity for the Git repository containing `configDirectory`. */
export function repositoryIdentity(configDirectory: string): { root?: string; repository?: { name: string; url?: string } } {
  const root = git(configDirectory, ["rev-parse", "--show-toplevel"]);
  if (!root) return {};
  return { root, repository: { name: path.basename(root), url: safeRepositoryUrl(git(configDirectory, ["remote", "get-url", "origin"])) } };
}

export function executionRecorder(config: FullConfig) {
  const originalConfig = process.env.MONGO_REPORTER_ORIGINAL_CONFIG || config.configFile;
  const configDirectory = originalConfig ? path.dirname(originalConfig) : config.rootDir;
  const { root: repositoryRoot, repository } = repositoryIdentity(configDirectory);
  const base = repositoryRoot || configDirectory;
  const relative = (file: string) => path.relative(base, file).split(path.sep).join("/") || ".";
  const projects: ExecutionProject[] = config.projects.map(project => ({
    name: project.name, testDir: relative(project.testDir), dependencies: project.dependencies,
    ...(project.teardown && { teardown: project.teardown }),
    ...(project.use.browserName && { browserName: project.use.browserName }),
    grep: patterns(project.grep), grepInvert: patterns(project.grepInvert),
    testMatch: patterns(project.testMatch), testIgnore: patterns(project.testIgnore),
  }));
  return (project: FullProject | undefined, file: string): ExecutionContext | undefined => {
    const recordedProject = projects.find(p => p.name === project?.name);
    if (!recordedProject) return undefined;
    return {
      pathBase: repositoryRoot ? "repository" : "config-directory",
      ...(repository && { repository }),
      ...(originalConfig && { configFile: relative(originalConfig) }),
      specPath: relative(file), project: recordedProject, projects,
    };
  };
}
