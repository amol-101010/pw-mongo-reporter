import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BSON, MongoClient, ObjectId, type Collection } from "mongodb";
import { afterEach, expect, it, vi } from "vitest";
import { MongoWriter, uploadFallback } from "../src/writer";
import type { TestResultDocument } from "../src/schema";

const start = new Date("2025-01-15T00:00:00Z");
const attempt: TestResultDocument = {
  schemaVersion: 2, cycleName: "local-1", testExecutionStartTime: start,
  runMetadata: { ci: false }, environmentDetails: { ENV: "dev" },
  testId: "example", testName: "example", testSuite: "example", titlePath: ["example"],
  testFilePath: "example.spec.ts", testLocation: { file: "example.spec.ts", line: 1, column: 1 },
  projectName: "chromium", tags: [], annotations: [], status: "passed", expectedStatus: "passed",
  attemptNumber: 1, retries: 1, workerIndex: 0, executionTime: 20, timestamp: start,
  failureType: "unknown", errors: [], entitiesCreated: [],
};

afterEach(() => vi.restoreAllMocks());

it("spools every queued attempt after a connection failure and imports BSON dates and stable IDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pw-mongo-writer-"));
  try {
    const fallbackFile = join(directory, "fallback.jsonl");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const connect = vi.spyOn(MongoClient.prototype, "connect").mockRejectedValue(new Error("unreachable"));
    const writer = new MongoWriter({ mongoUrl: "mongodb://localhost:27017", dbName: "qa",
      collectionName: "results", bufferSize: 2, fallbackFile, debug: false });
    for (const attemptNumber of [1, 2, 3]) writer.enqueue({ ...attempt, attemptNumber });
    expect(await writer.close()).toBe(0);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const lines = (await readFile(fallbackFile, "utf8")).trim().split("\n");
    const docs = lines.map(line => BSON.EJSON.parse(line));
    expect(docs.map(doc => doc.attemptNumber)).toEqual([1, 2, 3]);
    expect(docs[0]._id).toBeInstanceOf(ObjectId);
    expect(docs[0].testExecutionStartTime).toEqual(start);
    expect(new Date(JSON.parse(lines[0]).timestamp.$date)).toEqual(start);

    const bulkWrite = vi.fn().mockResolvedValue({ upsertedCount: 3 });
    const collection = { bulkWrite } as unknown as Collection<TestResultDocument>;
    expect(await uploadFallback(fallbackFile, collection)).toBe(3);
    expect(bulkWrite).toHaveBeenCalledWith(docs.map(doc => ({
      updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true },
    })), { ordered: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
