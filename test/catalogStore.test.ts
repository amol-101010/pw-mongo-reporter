import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectRunMetadata } from "../src/ci";
import { renderReportUrl } from "../src/reportUrl";
import type { CatalogDocument } from "../src/schema";
import { upsertCatalog, uploadCatalogFallback, writeCatalogFallback } from "../src/writer";

const now = new Date("2026-02-03T04:05:06Z");
const doc = (n: number): CatalogDocument => ({
  schemaVersion: 1, catalogKey: "local::chromium::a.spec.ts::t" + n, testId: "id" + n, testFilePath: "a.spec.ts", testSuite: "a",
  testName: "t" + n, titlePath: ["t" + n], testLocation: { file: "a.spec.ts", line: n, column: 1 }, projectName: "chromium",
  tags: [], annotations: [], expectedStatus: "passed", retries: 0, discoveryId: "d", firstSeenAt: now, lastSeenAt: now,
});

function fakeCollection() {
  const operations: any[] = [];
  const collection = {
    bulkWrite: async (ops: any[]) => { operations.push(...ops); return { upsertedCount: ops.length }; },
  } as unknown as Collection<CatalogDocument>;
  return { operations, collection };
}

let directory = "";
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "pw-mongo-catalog-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe("catalog persistence", () => {
  it("upserts by catalogKey and sets firstSeenAt only on insert", async () => {
    const { operations, collection } = fakeCollection();
    expect(await upsertCatalog(collection, [doc(1), doc(2)])).toEqual({ inserted: 2 });
    const { updateOne } = operations[0];
    expect(updateOne.filter).toEqual({ catalogKey: "local::chromium::a.spec.ts::t1" });
    expect(updateOne.upsert).toBe(true);
    expect(updateOne.update.$setOnInsert).toEqual({ firstSeenAt: now });
    expect(updateOne.update.$set).not.toHaveProperty("firstSeenAt");
    expect(updateOne.update.$set.lastSeenAt).toEqual(now);
  });

  it("round-trips through the JSON Lines fallback file, restoring dates", async () => {
    const file = path.join(directory, "nested", "catalog.jsonl");
    await writeCatalogFallback(file, [doc(1), doc(2)]);
    expect((await readFile(file, "utf8")).trim().split("\n")).toHaveLength(2);
    const { operations, collection } = fakeCollection();
    expect(await uploadCatalogFallback(file, collection)).toBe(2);
    expect(operations[1].updateOne.update.$set.lastSeenAt).toBeInstanceOf(Date);
    expect(operations[1].updateOne.update.$setOnInsert.firstSeenAt).toBeInstanceOf(Date);
  });

  it("rejects a result document or garbage with the line number", async () => {
    const file = path.join(directory, "bad.jsonl");
    await writeCatalogFallback(file, [doc(1)]);
    await appendFile(file, JSON.stringify({ schemaVersion: 2 }) + "\n");
    await expect(uploadCatalogFallback(file, fakeCollection().collection)).rejects.toThrow(/^Invalid fallback document on line 2$/);
  });
});

describe("1.x compatible metadata", () => {
  it("reads appVersion from RUN_METADATA_APP_VERSION, then APP_VERSION, then BUILD_ID", () => {
    expect(detectRunMetadata({ RUN_METADATA_APP_VERSION: "9.9.9", APP_VERSION: "1.2.3", BUILD_ID: "77" }).appVersion).toBe("9.9.9");
    expect(detectRunMetadata({ APP_VERSION: "1.2.3", BUILD_ID: "77" }).appVersion).toBe("1.2.3");
    expect(detectRunMetadata({ BUILD_ID: "77" }).appVersion).toBe("77");
    expect(detectRunMetadata({}).appVersion).toBeUndefined();
  });

  it("treats a bare CI variable as CI, like 1.x, but not CI=false", () => {
    expect(detectRunMetadata({ CI: "true" })).toMatchObject({ ci: true });
    expect(detectRunMetadata({ CI: "true" }).provider).toBeUndefined();
    expect(detectRunMetadata({ CI: "false" }).ci).toBe(false);
    expect(detectRunMetadata({ CI: "0" }).ci).toBe(false);
  });

  it("does not take the Jenkins run id for a version", () => {
    expect(detectRunMetadata({ JENKINS_URL: "u", BUILD_ID: "123" }).appVersion).toBeUndefined();
  });

  it("expands {base} in an HTML report template when a base URL is configured", () => {
    const run = { ci: true, workflow: "e2e", runNumber: "5" };
    expect(renderReportUrl(undefined, "{base}/{env}/{workflow}/{runNumber}/", "qa", "c", run, "https://r")).toBe("https://r/qa/e2e/5/");
    expect(renderReportUrl(undefined, "{base}/{env}/", "qa", "c", run)).toBeUndefined();
  });
});
