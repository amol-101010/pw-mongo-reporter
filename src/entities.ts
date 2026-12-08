import { readFile } from "node:fs/promises";
import { test as base, type TestInfo } from "@playwright/test";
import type { TestResult } from "@playwright/test/reporter";
import type { CreatedEntity } from "./schema";

export async function trackEntity(testInfo: TestInfo, entity: CreatedEntity): Promise<void> {
  await testInfo.attach("mongo-entity", { body: JSON.stringify(entity), contentType: "application/json" });
}

export interface EntityTracker {
  track(entity: CreatedEntity): Promise<void>;
}

export const test = base.extend<{ entities: EntityTracker }>({
  entities: async ({}, use, testInfo) => {
    await use({ track: entity => trackEntity(testInfo, entity) });
  },
});

export async function readEntities(attachments: TestResult["attachments"], debug: boolean): Promise<CreatedEntity[]> {
  const entities: CreatedEntity[] = [];
  for (const attachment of attachments) {
    if (attachment.name !== "mongo-entity") continue;
    try {
      const data = attachment.body ?? (attachment.path ? await readFile(attachment.path) : undefined);
      const entity = JSON.parse(data?.toString("utf8") ?? "");
      if (typeof entity?.entityType !== "string" || typeof entity.entityId !== "string") throw new Error();
      entities.push(entity);
    } catch {
      if (debug) console.warn("[mongo-reporter] skipped an invalid mongo-entity attachment");
    }
  }
  return entities;
}

/** 1.x recorded entities as `{ type: "entity-created", description: "<json>" }` annotations. Still read for compatibility. */
export function readLegacyEntities(annotations: ReadonlyArray<{ type: string; description?: string }>): CreatedEntity[] {
  const entities: CreatedEntity[] = [];
  for (const annotation of annotations) {
    if (annotation.type !== "entity-created" || !annotation.description) continue;
    try {
      const entity = JSON.parse(annotation.description);
      if (typeof entity?.entityType === "string" && typeof entity.entityId === "string") entities.push(entity);
    } catch { /* not valid JSON: skip */ }
  }
  return entities;
}
