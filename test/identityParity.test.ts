import path from "node:path";
import type { TestCase, TestResult } from "@playwright/test/reporter";
import { describe, expect, it } from "vitest";
import { buildCatalogDocuments } from "../src/catalog";
import { attemptDocument } from "../src/reporter";
import type { RunMetadata } from "../src/schema";

/** The viewer joins test_results and test_catalog on these fields, so both writers must agree on them. */
const rootDir = path.resolve("work", "tests");
const testDir = rootDir;
const file = path.join(rootDir, "billing", "invoices.spec.ts");
const title = "Refund shows in history @critical";
const project = { name: "chromium", testDir };

function fakeTestCase(): TestCase {
  const root = { type: "root", title: "", parent: undefined };
  const projectSuite = { type: "project", title: "chromium", parent: root, project: () => project };
  const fileSuite = { type: "file", title: "billing/invoices.spec.ts", parent: projectSuite, project: () => project };
  const describeSuite = { type: "describe", title: "Refunds", parent: fileSuite, project: () => project };
  return {
    id: "t1", title, tags: ["@feature:billing", "@role:buyer", "@type:sanity", "@critical"], location: { file, line: 12, column: 3 },
    annotations: [{ type: "owner", description: "team-payments" }], expectedStatus: "passed", retries: 2, parent: describeSuite,
  } as unknown as TestCase;
}

const result = {
  status: "passed", errors: [], retry: 0, workerIndex: 0, duration: 10, startTime: new Date(), annotations: [], attachments: [],
} as unknown as TestResult;

describe("results and catalog agree on identity", () => {
  it("produces the same file, suite, name, tags, dimensions and annotations", () => {
    const run = { testExecutionStartTime: new Date(), cycleName: "c", runMetadata: { ci: true } as RunMetadata, environmentDetails: { ENV: "dev" } };
    const resultDoc = attemptDocument(fakeTestCase(), result, run, rootDir, true);
    const [catalogDoc] = buildCatalogDocuments({
      config: { rootDir, projects: [{ name: "chromium", testDir, retries: 2 }] },
      suites: [{
        title: "billing/invoices.spec.ts", file: "billing/invoices.spec.ts",
        suites: [{
          title: "Refunds",
          specs: [{
            title, id: "t1", file: "billing/invoices.spec.ts", line: 12, column: 3,
            tags: ["feature:billing", "role:buyer", "type:sanity", "critical"],
            tests: [{ projectName: "chromium", expectedStatus: "passed", annotations: [{ type: "owner", description: "team-payments" }] }],
          }],
        }],
      }],
    }, { discoveryId: "d", now: new Date() });

    expect(catalogDoc.testFilePath).toBe("billing/invoices.spec.ts");
    for (const field of ["testFilePath", "testSuite", "testName", "titlePath", "tags", "dimensions", "annotations", "projectName", "testLocation", "retries", "expectedStatus"] as const) {
      expect(catalogDoc[field], field).toEqual(resultDoc[field]);
    }
    expect(resultDoc.titlePath).toEqual(["Refunds", title]);
  });
});
