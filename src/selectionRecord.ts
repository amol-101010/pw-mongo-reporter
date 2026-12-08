import type { FullConfig, Suite } from "@playwright/test/reporter";
import { patterns } from "./execution";
import type { RecordedPattern, RunSelection } from "./schema";

/** Patterns written by `pw-mongo run` when nothing was chosen. They select everything and exclude nothing. */
const NEUTRAL_GREP = ".*";
const NEUTRAL_INVERT = "(?!)";

/** Playwright compiles CLI patterns with its own `forceRegExp`: `/re/flags`, or a plain string as a case-insensitive regex. */
function cliPattern(value: string): RecordedPattern {
  const wrapped = /^\/(.*)\/([gi]*)$/.exec(value);
  return wrapped ? { kind: "regex", source: wrapped[1], flags: wrapped[2] } : { kind: "regex", source: value, flags: "gi" };
}

/** Values of `--name value`, `--name=value` (and `-g` for grep) from a CLI argument list. */
export function cliValues(argv: string[], names: string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    for (const name of names) {
      if (argv[i] === name && argv[i + 1] !== undefined) values.push(argv[i + 1]);
      else if (argv[i].startsWith(name + "=")) values.push(argv[i].slice(name.length + 1));
    }
  }
  return values;
}

function merge(fromCli: RecordedPattern[], fromConfig: RecordedPattern[], neutral: string): RecordedPattern[] {
  const configured = fromConfig.filter(pattern => pattern.source !== neutral && !fromCli.some(cli => cli.source === pattern.source));
  return [...fromCli, ...configured];
}

type SelectionConfig = Pick<FullConfig, "grep" | "grepInvert" | "shard"> & { argv?: string[] };

/**
 * What the run was asked to execute. Playwright applies CLI `--grep` / `--grep-invert` before `onBegin`
 * and does not copy them into `config.grep`, so they are read from the recorded `argv`.
 * Pure, with no secrets and no absolute paths.
 */
export function recordSelection(config: SelectionConfig, suite: Pick<Suite, "suites" | "allTests">, argv: string[] = config.argv ?? process.argv): RunSelection {
  const grep = merge(cliValues(argv, ["--grep", "-g"]).map(cliPattern), patterns(config.grep as RegExp | RegExp[] | null), NEUTRAL_GREP);
  const grepInvert = merge(cliValues(argv, ["--grep-invert"]).map(cliPattern), patterns(config.grepInvert as RegExp | RegExp[] | null), NEUTRAL_INVERT);
  const projects = suite.suites.filter(child => child.type === "project" && child.allTests().length > 0).map(child => child.title);
  return {
    grep, grepInvert,
    ...(config.shard && { shard: { current: config.shard.current, total: config.shard.total } }),
    projects, plannedTests: suite.allTests().length,
  };
}
