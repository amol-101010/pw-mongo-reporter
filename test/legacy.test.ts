import { describe, expect, it } from "vitest";
import { legacyBaseUrl, legacyTraceUrl, shouldPublish } from "../src/legacy";

describe("1.x publishing default", () => {
  it("publishes only in CI unless forced", () => {
    expect(shouldPublish(undefined, { ci: false }, {})).toBe(false);
    expect(shouldPublish(undefined, { ci: true }, {})).toBe(true);
    expect(shouldPublish(undefined, { ci: false }, { CI: "true" })).toBe(true);
    expect(shouldPublish(undefined, { ci: false }, { GITHUB_RUN_ID: "1" })).toBe(true);
    expect(shouldPublish(undefined, { ci: false }, { GITHUB_RUN_NUMBER: "1" })).toBe(true);
  });

  it("lets the option, then MONGO_REPORTER_ENABLED, override CI detection", () => {
    expect(shouldPublish(true, { ci: false }, {})).toBe(true);
    expect(shouldPublish(false, { ci: true }, { MONGO_REPORTER_ENABLED: "true" })).toBe(false);
    expect(shouldPublish(undefined, { ci: false }, { MONGO_REPORTER_ENABLED: "TRUE" })).toBe(true);
    expect(shouldPublish(undefined, { ci: true }, { MONGO_REPORTER_ENABLED: "false" })).toBe(false);
  });
});

describe("1.x report base URL", () => {
  it("prefers options over env, new names over old, and trims trailing slashes", () => {
    expect(legacyBaseUrl({ reportBaseUrl: "https://a/x//", traceReportBaseUrl: "https://b" }, { REPORT_BASE_URL: "https://c" })).toBe("https://a/x");
    expect(legacyBaseUrl({ traceReportBaseUrl: "https://b" }, { REPORT_BASE_URL: "https://c" })).toBe("https://b");
    expect(legacyBaseUrl({}, { TRACE_REPORT_BASE_URL: "https://d/" })).toBe("https://d");
    expect(legacyBaseUrl({}, {})).toBeUndefined();
  });

  it("builds {base}/{workflow}/{runNumber}/{path under test-results} only in CI", () => {
    const run = { ci: true, workflow: "e2e", runNumber: "42" };
    expect(legacyTraceUrl("/w/test-results/a-b/trace.zip", "https://r", run)).toBe("https://r/e2e/42/a-b/trace.zip");
    expect(legacyTraceUrl(String.raw`C:\w\test-results\a-b\trace.zip`, "https://r", run)).toBe("https://r/e2e/42/a-b/trace.zip");
    expect(legacyTraceUrl("/w/other/trace.zip", "https://r", run)).toBeUndefined();
    expect(legacyTraceUrl("/w/test-results/t.zip", "https://r", { ...run, ci: false })).toBeUndefined();
    expect(legacyTraceUrl("/w/test-results/t.zip", "https://r", { ci: true })).toBeUndefined();
  });
});
