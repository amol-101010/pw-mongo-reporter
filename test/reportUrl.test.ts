import { expect, it } from "vitest";
import { collectEnvironment } from "../src/env";
import { renderReportUrl } from "../src/reportUrl";

const metadata = { ci: true, runNumber: "901", workflow: "acceptance" };

it("renders only complete report templates and prioritizes the explicit URL", () => {
  expect(renderReportUrl(undefined, "https://reports/{env}/{workflow}/{runNumber}", "qa", "release", metadata))
    .toBe("https://reports/qa/acceptance/901");
  expect(renderReportUrl("https://explicit/", "{runId}", "qa", "release", metadata)).toBe("https://explicit/");
  expect(renderReportUrl(undefined, "{cycleName}/{runId}", "qa", "release", metadata)).toBeUndefined();
  expect(renderReportUrl(undefined, "{unknown}", "qa", "release", metadata)).toBeUndefined();
});

it("copies only selected keys and masks secrets after static overrides", () => {
  expect(collectEnvironment({ envKeys: ["BASE_URL", "API_TOKEN", "MONGO_URL"], environmentDetails: { ENV: "stage", password: "x" } },
    { TEST_ENV: "dev", BASE_URL: "https://example.test", API_TOKEN: "abc", MONGO_URL: "mongodb://example", OTHER: "x" }))
    .toEqual({ ENV: "stage", BASE_URL: "https://example.test", API_TOKEN: "***", MONGO_URL: "***", password: "***" });
  expect(collectEnvironment({ env: "prod", redactPattern: /FLAG/g, environmentDetails: { FLAG_A: "a", FLAG_B: "b" } }, {}))
    .toEqual({ ENV: "prod", FLAG_A: "***", FLAG_B: "***" });
});
