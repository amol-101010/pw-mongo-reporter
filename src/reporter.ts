import { executionRecorder } from "./execution";
import { hostname } from "node:os";
import type { FullConfig, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter";
import { detectRunMetadata } from "./ci";
import { readEntities, readLegacyEntities } from "./entities";
import { collectEnvironment, type EnvironmentOptions } from "./env";
import { classifyFailure, normalizeErrorMessage, parseAssertDetails, stripAnsi, topStackFrame } from "./errors";
import { parseDimensions, plainAnnotations, relativePath, suiteName, titleTags } from "./identity";
import { legacyBaseUrl, legacyTraceUrl, shouldPublish, type LegacyUrlOptions } from "./legacy";
import { renderReportUrl } from "./reportUrl";
import { recordSelection } from "./selectionRecord";
import { FAILED_STATUSES, type ErrorDetail, type TestResultDocument } from "./schema";
import { MongoWriter } from "./writer";

export interface ArtifactContext {
  test: TestCase;
  result: TestResult;
  cycleName: string;
  attachment: TestResult["attachments"][number];
}

export interface MongoReporterOptions extends EnvironmentOptions, LegacyUrlOptions {
  mongoUrl?: string;
  dbName?: string;
  collectionName?: string;
  cycleName?: string;
  htmlReportUrl?: string;
  htmlReportUrlTemplate?: string;
  /** Resolve an attachment path to its public URL. Inspect ctx.attachment.name for trace, screenshot or video. */
  traceUrlResolver?: (localPath: string, ctx: ArtifactContext) => string | undefined | Promise<string | undefined>;
  includeTitleTags?: boolean;
  bufferSize?: number;
  fallbackFile?: string;
  /**
   * Force reporting on or off. When unset, the reporter writes only in CI (as 1.x did), unless
   * `MONGO_REPORTER_ENABLED` is `true` or `false`.
   */
  enabled?: boolean;
  debug?: boolean;
}

type RunFields = Pick<TestResultDocument, "cycleName" | "testExecutionStartTime" | "runMetadata" | "environmentDetails" | "htmlReportUrl">;

function describePath(test: TestCase): string[] {
  const titles = [test.title];
  for (let suite: Suite | undefined = test.parent; suite; suite = suite.parent) {
    if (suite.type === "describe" && suite.title) titles.unshift(suite.title);
  }
  return titles;
}

function errorDetail(error: TestError): ErrorDetail {
  const message = stripAnsi(error.message ?? error.value ?? "");
  const stack = error.stack && stripAnsi(error.stack);
  const type = /^(?:Error: )?([A-Za-z]*Error)\b/.exec(message || stack || "")?.[1];
  return { message, ...(stack && { stack }), ...(type && { type }) };
}

/** Exported for tests only. */
export function attemptDocument(test: TestCase, result: TestResult, run: RunFields, rootDir: string, includeTitleTags: boolean): TestResultDocument {
  const project = test.parent.project();
  const testFilePath = relativePath(rootDir, test.location.file);
  const testLocation = { file: testFilePath, line: test.location.line, column: test.location.column };
  const annotations = plainAnnotations([...test.annotations, ...(result.annotations ?? [])]);
  // 1.x also read `{ type: "tag" }` annotations.
  const annotationTags = annotations.flatMap(a => (a.type === "tag" && a.description ? [a.description] : []));
  const tags = titleTags([...(test.tags ?? []), ...annotationTags], test.title, includeTitleTags);
  const failed = FAILED_STATUSES.includes(result.status);
  const errors = failed ? result.errors.map(errorDetail) : [];
  const first = errors[0];
  const assertDetails = first && parseAssertDetails(first.message);
  const dimensions = parseDimensions(tags);
  return {
    ...run, schemaVersion: 2, testId: test.id, testName: test.title, titlePath: describePath(test),
    testSuite: suiteName(project?.testDir ?? rootDir, test.location.file),
    testFilePath, testLocation, projectName: project?.name ?? "", tags, ...(dimensions && { dimensions }),
    annotations,
    status: result.status, expectedStatus: test.expectedStatus, attemptNumber: result.retry + 1, retries: test.retries,
    workerIndex: result.workerIndex, executionTime: result.duration, timestamp: result.startTime,
    failureType: classifyFailure(result.status, first?.message ?? ""), errors,
    ...(first && { error: first.message, exceptionDetails: first, normalizedErrorMessage: normalizeErrorMessage(first.message) }),
    ...(failed && { topStackFrame: topStackFrame(first?.stack, rootDir, testLocation) }),
    ...(assertDetails && { assertDetails }), entitiesCreated: [],
  };
}

async function collectArtifacts(
  doc: TestResultDocument, test: TestCase, result: TestResult, options: MongoReporterOptions, legacyBase?: string,
): Promise<void> {
  doc.entitiesCreated = [...readLegacyEntities(test.annotations), ...await readEntities(result.attachments, options.debug ?? false)];
  for (const attachment of result.attachments) {
    if (!attachment.path || !["trace", "screenshot", "video"].includes(attachment.name)) continue;
    if (attachment.name === "trace") doc.traceFilePath ??= attachment.path;
    // `reportBaseUrl` (1.x) only ever produced trace URLs and only when no resolver is given.
    const legacy = !options.traceUrlResolver && legacyBase && attachment.name === "trace";
    if (!options.traceUrlResolver && !legacy) continue;
    try {
      const url = legacy
        ? legacyTraceUrl(attachment.path, legacyBase, doc.runMetadata)
        : await options.traceUrlResolver?.(attachment.path, { test, result, attachment, cycleName: doc.cycleName });
      if (!url || !/^https?:\/\//i.test(url)) continue;
      if (attachment.name === "trace") doc.traceFileUrl ??= url;
      if (attachment.name === "screenshot") (doc.screenshotUrls ??= []).push(url);
      if (attachment.name === "video") doc.videoUrl ??= url;
    } catch {
      if (options.debug) console.warn("[mongo-reporter] could not resolve an artifact URL");
    }
  }
}

export default class MongoReporter implements Reporter {
  private writer?: MongoWriter;
  private run?: RunFields;
  private rootDir = "";
  private recordExecution?: ReturnType<typeof executionRecorder>;
  private destination = "";
  private legacyBase?: string;
  private readonly pending = new Set<Promise<void>>();
  private readonly options: MongoReporterOptions;

  constructor(options: MongoReporterOptions = {}) {
    this.options = { ...options, debug: options.debug ?? process.env.MONGO_REPORTER_DEBUG === "true" };
  }

  printsToStdio(): boolean { return false; }

  onBegin(config: FullConfig, suite?: Suite): void {
    const options = this.options;
    const runMetadata = detectRunMetadata();
    if (!shouldPublish(options.enabled, runMetadata)) {
      console.info("[mongo-reporter] not a CI run, so results are not saved. Set enabled: true or MONGO_REPORTER_ENABLED=true to save them.");
      return;
    }
    const mongoUrl = options.mongoUrl || process.env.MONGO_URL;
    if (!mongoUrl) {
      console.warn("[mongo-reporter] MONGO_URL is missing; reporting disabled");
      return;
    }
    const testExecutionStartTime = new Date();
    try { if (suite) runMetadata.selection = recordSelection(config, suite); }
    catch { if (options.debug) console.warn("[mongo-reporter] could not record the run selection"); }
    const isoStart = testExecutionStartTime.toISOString();
    const cycleName = options.cycleName || process.env.CYCLE_NAME || (runMetadata.ci
      ? (runMetadata.workflow || runMetadata.provider || "CI") + "-" + (runMetadata.runNumber || runMetadata.runId || isoStart)
      : "local-" + hostname() + "-" + isoStart);
    const environmentDetails = collectEnvironment(options);
    this.legacyBase = legacyBaseUrl(options);
    if (this.legacyBase) {
      console.warn("[mongo-reporter] reportBaseUrl / REPORT_BASE_URL (and the traceReportBaseUrl names) are deprecated. Use traceUrlResolver and htmlReportUrl instead. See MIGRATION.md.");
    }
    const htmlReportUrl = renderReportUrl(options.htmlReportUrl || process.env.HTML_REPORT_URL,
      options.htmlReportUrlTemplate || process.env.HTML_REPORT_URL_TEMPLATE, environmentDetails.ENV, cycleName, runMetadata, this.legacyBase);
    this.run = { testExecutionStartTime, cycleName, runMetadata, environmentDetails, ...(htmlReportUrl && { htmlReportUrl }) };
    this.rootDir = config.rootDir;
    this.recordExecution = executionRecorder(config);
    const dbName = options.dbName || process.env.MONGO_DB_NAME || "playwright_tests";
    const collectionName = options.collectionName || process.env.MONGO_COLLECTION || "test_results";
    this.destination = dbName + "." + collectionName;
    this.writer = new MongoWriter({
      mongoUrl, dbName, collectionName, debug: options.debug ?? false, bufferSize: options.bufferSize ?? 50,
      fallbackFile: options.fallbackFile || process.env.MONGO_REPORTER_FALLBACK || "mongo-report-fallback.jsonl",
    });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const { run, writer } = this;
    if (!run || !writer) return;
    // Playwright does not await onTestEnd. Keep outstanding attachment reads alive until onEnd.
    const record = async () => {
      const doc = attemptDocument(test, result, run, this.rootDir, this.options.includeTitleTags ?? true);
      doc.executionContext = this.recordExecution?.(test.parent.project(), test.location.file);
      await collectArtifacts(doc, test, result, this.options, this.legacyBase);
      writer.enqueue(doc);
    };
    const task = record().catch(() => { console.warn("[mongo-reporter] could not record a test attempt"); });
    this.pending.add(task);
    void task.then(() => this.pending.delete(task));
  }

  onError(error: TestError): void {
    if (!this.writer) return;
    console.warn("[mongo-reporter] " + stripAnsi(error.message || "Playwright reported a run error")
      .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted]"));
  }

  async onEnd(): Promise<void> {
    if (!this.writer || !this.run) return;
    await Promise.all(this.pending);
    try {
      const count = await this.writer.close();
      console.log('[mongo-reporter] wrote ' + count + ' docs to ' + this.destination + ' (cycle "' + this.run.cycleName + '")');
    } catch {
      console.warn("[mongo-reporter] could not finish writing results");
    }
  }
}

/** Name used by 1.x. Both names refer to the same class. */
export { MongoReporter as MongoDBReporter };
