import type { RunMetadata } from "./schema";

/**
 * Behaviour carried over from 1.x so that upgrading to 2.x does not silently change what existing users get.
 * Everything here is deprecated and kept only for compatibility; see MIGRATION.md.
 */

export interface LegacyUrlOptions {
  /** @deprecated Use `traceUrlResolver` and `htmlReportUrl` / `htmlReportUrlTemplate`. */
  reportBaseUrl?: string;
  /** @deprecated Use `traceUrlResolver`. */
  traceReportBaseUrl?: string;
}

/** The base URL configured the 1.x way, without trailing slashes. 1.x's built-in default bucket is intentionally gone. */
export function legacyBaseUrl(options: LegacyUrlOptions, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const base = options.reportBaseUrl || options.traceReportBaseUrl || env.REPORT_BASE_URL || env.TRACE_REPORT_BASE_URL;
  return base?.trim().replace(/\/+$/, "") || undefined;
}

/**
 * 1.x trace URLs, only in CI with a workflow and run number: `{base}/{workflow}/{runNumber}/{path under test-results/}`.
 */
export function legacyTraceUrl(localPath: string, base: string, run: Pick<RunMetadata, "ci" | "workflow" | "runNumber">): string | undefined {
  if (!run.ci || !run.workflow || !run.runNumber) return undefined;
  const relative = localPath.replace(/\\/g, "/").split("test-results/")[1];
  return relative ? `${base}/${run.workflow}/${run.runNumber}/${relative}` : undefined;
}

/**
 * Publishing default of 1.x: write only when CI is detected, unless forced either way.
 * Order: `enabled` option, then `MONGO_REPORTER_ENABLED=true|false`, then CI detection.
 */
export function shouldPublish(enabled: boolean | undefined, run: Pick<RunMetadata, "ci">, env: NodeJS.ProcessEnv = process.env): boolean {
  if (enabled !== undefined) return enabled;
  const flag = env.MONGO_REPORTER_ENABLED?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return run.ci || !!env.CI || !!env.GITHUB_RUN_ID || !!env.GITHUB_RUN_NUMBER;
}
