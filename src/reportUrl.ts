import type { RunMetadata } from "./schema";

export function renderReportUrl(
  explicit: string | undefined,
  template: string | undefined,
  env: string,
  cycleName: string,
  { workflow, runNumber, runId, branch, commitSha }: RunMetadata,
  base?: string,
): string | undefined {
  if (explicit?.trim()) return explicit;
  if (!template?.trim()) return undefined;
  const values: Record<string, string | undefined> = { env, cycleName, workflow, runNumber, runId, branch, commitSha, base };
  let missing = false;
  const url = template.replace(/\{([^{}]+)\}/g, (_, token: string) => {
    const value = Object.hasOwn(values, token) && values[token];
    if (value) return value;
    missing = true;
    return "";
  });
  return missing || /[{}]/.test(url) ? undefined : url;
}
