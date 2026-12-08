import { createReadStream } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { BSON, MongoClient, ObjectId, type Collection, type IndexDescription } from "mongodb";
import type { CatalogDocument, TestResultDocument } from "./schema";

interface WriterOptions {
  mongoUrl: string;
  dbName: string;
  collectionName: string;
  bufferSize: number;
  fallbackFile: string;
  debug: boolean;
}

type StoredAttempt = TestResultDocument & { _id: ObjectId };

const indexes: IndexDescription[] = [
  { key: { cycleName: 1, "testLocation.file": 1, "testLocation.line": 1, attemptNumber: 1 } },
  { key: { testExecutionStartTime: -1 } },
  { key: { "environmentDetails.ENV": 1, testExecutionStartTime: -1 } },
  { key: { testName: 1, testExecutionStartTime: -1 } },
  { key: { testId: 1, testExecutionStartTime: -1 } },
  { key: { status: 1, normalizedErrorMessage: 1 } },
];

export function createClient(url: string) {
  return new MongoClient(url, {
    appName: "pw-mongo-reporter",
    connectTimeoutMS: 10000,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 30000,
    ignoreUndefined: true,
  });
}

export async function ensureIndexes(collection: Collection<TestResultDocument>) {
  await collection.createIndexes(indexes);
}

const catalogIndexes: IndexDescription[] = [
  { key: { catalogKey: 1 }, unique: true },
  { key: { discoveryId: 1 } },
  { key: { "dimensions.feature": 1 } },
  { key: { lastSeenAt: -1 } },
];

export async function ensureCatalogIndexes(collection: Collection<CatalogDocument>) {
  await collection.createIndexes(catalogIndexes);
}

/** Upsert by `catalogKey`. `firstSeenAt` is only set when the document is created. */
export async function upsertCatalog(collection: Collection<CatalogDocument>, docs: CatalogDocument[]): Promise<{ inserted: number }> {
  let inserted = 0;
  for (let start = 0; start < docs.length; start += 500) {
    const result = await collection.bulkWrite(docs.slice(start, start + 500).map(({ firstSeenAt, ...doc }) => ({
      updateOne: { filter: { catalogKey: doc.catalogKey }, update: { $set: doc, $setOnInsert: { firstSeenAt } }, upsert: true },
    })), { ordered: false });
    inserted += result.upsertedCount;
  }
  return { inserted };
}

/** Write catalog documents as JSON Lines so `pw-mongo upload --catalog` can import them later. */
export async function writeCatalogFallback(file: string, docs: CatalogDocument[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, docs.map(doc => BSON.EJSON.stringify(doc)).join("\n") + "\n", "utf8");
}

export async function uploadCatalogFallback(file: string, collection: Collection<CatalogDocument>): Promise<number> {
  const source = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  let batch: CatalogDocument[] = [];
  let inserted = 0;
  let lineNumber = 0;
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      try {
        const doc = BSON.EJSON.parse(line) as CatalogDocument;
        if (doc.schemaVersion !== 1 || !doc.catalogKey || !(doc.lastSeenAt instanceof Date) || !(doc.firstSeenAt instanceof Date)) throw new Error();
        batch.push(doc);
      } catch {
        throw new Error(`Invalid fallback document on line ${lineNumber}`);
      }
      if (batch.length >= 500) { inserted += (await upsertCatalog(collection, batch)).inserted; batch = []; }
    }
    if (batch.length) inserted += (await upsertCatalog(collection, batch)).inserted;
    return inserted;
  } finally {
    lines.close();
    source.destroy();
  }
}

export class MongoWriter {
  private buffer: StoredAttempt[] = [];
  private pending = Promise.resolve();
  private client?: MongoClient;
  private connection?: Promise<Collection<TestResultDocument>>;
  private warned = false;
  private written = 0;

  constructor(private readonly options: WriterOptions) {}

  enqueue(doc: TestResultDocument): void {
    // A stable ID lets replay recover safely after a partially acknowledged batch.
    this.buffer.push({ ...doc, _id: new ObjectId() });
    if (this.buffer.length >= this.options.bufferSize) this.flush();
  }

  private async connect() {
    this.client = createClient(this.options.mongoUrl);
    await this.client.connect();
    const collection = this.client.db(this.options.dbName).collection<TestResultDocument>(this.options.collectionName);
    await ensureIndexes(collection);
    return collection;
  }

  private flush(): void {
    if (!this.buffer.length) return;
    const batch = this.buffer;
    this.buffer = [];
    this.pending = this.pending.then(async () => {
      try {
        this.connection ??= this.connect();
        const collection = await this.connection;
        const result = await collection.insertMany(batch, { ordered: false });
        this.written += result.insertedCount;
        if (this.options.debug) console.info(`[mongo-reporter] wrote a batch of ${result.insertedCount}`);
      } catch {
        try {
          await mkdir(dirname(this.options.fallbackFile), { recursive: true });
          const lines = batch.map(doc => BSON.EJSON.stringify(doc)).join("\n");
          await appendFile(this.options.fallbackFile, lines + "\n", "utf8");
          if (!this.warned) {
            console.warn(`[mongo-reporter] MongoDB write failed. Saving results to ${this.options.fallbackFile}`);
            this.warned = true;
          }
        } catch {
          console.error(`[mongo-reporter] Could not save ${batch.length} results to ${this.options.fallbackFile}`);
        }
      }
    });
  }

  async close(): Promise<number> {
    this.flush();
    await this.pending;
    try {
      await this.client?.close();
    } catch {
      if (this.options.debug) console.warn("[mongo-reporter] Could not close the MongoDB connection");
    }
    return this.written;
  }
}

/** Stable IDs make both partial writes and repeated imports safe to replay. */
export async function uploadFallback(file: string, collection: Collection<TestResultDocument>): Promise<number> {
  const source = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  const batch: StoredAttempt[] = [];
  let inserted = 0;
  let lineNumber = 0;
  async function flush() {
    if (!batch.length) return;
    const result = await collection.bulkWrite(batch.map(doc => ({
      updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true },
    })), { ordered: false });
    inserted += result.upsertedCount;
    batch.length = 0;
  }
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      let doc: StoredAttempt;
      try {
        doc = BSON.EJSON.parse(line) as StoredAttempt;
        if (!(doc._id instanceof ObjectId) || doc.schemaVersion !== 2 || !doc.testId ||
            !(doc.testExecutionStartTime instanceof Date) || !(doc.timestamp instanceof Date)) {
          throw new Error();
        }
      } catch {
        throw new Error(`Invalid fallback document on line ${lineNumber}`);
      }
      batch.push(doc);
      if (batch.length >= 100) await flush();
    }
    await flush();
    return inserted;
  } finally {
    lines.close();
    source.destroy();
  }
}
