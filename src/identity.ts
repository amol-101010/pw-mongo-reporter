import path from "node:path";
import type { TestResultDocument } from "./schema";

/**
 * Test identity helpers shared by the reporter (test_results) and the catalog (test_catalog).
 * Both collections must derive `testFilePath`, `testSuite`, `testName`, `tags` and `dimensions`
 * from the same code, otherwise the viewer cannot join them.
 */

export type Dimensions = NonNullable<TestResultDocument["dimensions"]>;

/** Tags without the leading "@". Title tags (`@name` or `@name:value`) are added when requested. */
export function titleTags(tags: string[], title: string, includeTitleTags: boolean): string[] {
  const result = new Set(tags.map(tag => tag.replace(/^@/, "")).filter(Boolean));
  if (includeTitleTags) {
    for (const match of title.matchAll(/(?:^|\s)@([\w-]+(?::[\w./-]+)?)/g)) result.add(match[1]);
  }
  return Array.from(result);
}

/** `feature:x`, `role:y`, `app:z` and `type:smoke` tags become dimensions. The first value wins. */
export function parseDimensions(tags: string[]): Dimensions | undefined {
  const dimensions: Dimensions = {};
  for (const tag of tags) {
    const [name, ...rest] = tag.split(":");
    const value = rest.join(":");
    if (!value) continue;
    if (name === "feature" || name === "role" || name === "app") dimensions[name] ??= value;
    if (name === "type") dimensions.testType ??= value;
  }
  return Object.keys(dimensions).length ? dimensions : undefined;
}

/** POSIX-style path of `file` relative to `dir`. */
export function relativePath(dir: string, file: string): string {
  return path.relative(dir, file).split(path.sep).join("/");
}

/** File path relative to the project's test directory, without the `.spec` / `.test` and script extension. */
export function suiteName(testDir: string, file: string): string {
  return relativePath(testDir, file).replace(/(?:\.(?:spec|test))?\.[cm]?[jt]sx?$/i, "");
}

/** Keep only `type` and `description`; drop Playwright's `location`. */
export function plainAnnotations(
  annotations: ReadonlyArray<{ type: string; description?: string }>,
): Array<{ type: string; description?: string }> {
  const mapped = annotations.map(({ type, description }) => ({ type, ...(description !== undefined && { description }) }));
  return mapped.filter((a, index) => mapped.findIndex(b => a.type === b.type && a.description === b.description) === index);
}
