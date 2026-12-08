#!/usr/bin/env node
import { runCatalog } from "./catalog";
import { runSelection } from "./selection";
import { createClient, ensureCatalogIndexes, ensureIndexes, uploadCatalogFallback, uploadFallback } from "./writer";
import type { CatalogDocument, TestResultDocument } from "./schema";

const USAGE = "Usage: pw-mongo run [options] | pw-mongo catalog [options] | pw-mongo upload [--catalog] <fallback.jsonl> | pw-mongo ensure-indexes";

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "run") {
    process.exitCode = await runSelection(rest);
    return;
  }
  if (command === "catalog") {
    process.exitCode = await runCatalog(rest);
    return;
  }
  const catalog = command === "upload" && rest[0] === "--catalog";
  const [file, ...extra] = catalog ? rest.slice(1) : rest;
  if (extra.length || !((command === "upload" && file) || (command === "ensure-indexes" && !file))) throw new Error(USAGE);
  const url = process.env.MONGO_URL;
  if (!url) throw new Error("Set MONGO_URL to your MongoDB connection URI.");
  const client = createClient(url);
  try {
    await client.connect();
    const db = client.db(process.env.MONGO_DB_NAME || "playwright_tests");
    const results = db.collection<TestResultDocument>(process.env.MONGO_COLLECTION || "test_results");
    const catalogCollection = db.collection<CatalogDocument>(process.env.MONGO_CATALOG_COLLECTION || "test_catalog");
    if (command === "upload" && catalog) {
      await ensureCatalogIndexes(catalogCollection);
      console.info(`[mongo-reporter] imported ${await uploadCatalogFallback(file, catalogCollection)} new catalog documents`);
    } else if (command === "upload") {
      await ensureIndexes(results);
      console.info(`[mongo-reporter] imported ${await uploadFallback(file, results)} new documents`);
    } else {
      await ensureIndexes(results);
      await ensureCatalogIndexes(catalogCollection);
      console.info("[mongo-reporter] indexes ready");
    }
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  // Driver errors may include connection details. Only surface known input diagnostics.
  const message = error instanceof Error && /^(Usage:|Set MONGO_URL|Invalid fallback document on line \d+$|Selection |Invalid selection|Catalog )/.test(error.message)
    ? error.message
    : "Import or database operation failed. Check the file, connection and database permissions.";
  console.error(`[mongo-reporter] ${message}`);
  process.exitCode = 1;
});
