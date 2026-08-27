import type {
  Reporter,
  TestCase,
  TestError,
  TestResult,
} from "@playwright/test/reporter";
import { Collection, Db, MongoClient } from "mongodb";

import type {
  AssertionDetails,
  EnvironmentDetails,
  ErrorDetails,
  FailureType,
  MongoReporterOptions,
  ReporterErrorSummary,
  ReporterStatus,
  RunMetadata,
  TestDocument,
  TestEntity,
} from "./types";

const SCHEMA_VERSION = 2;
const DEFAULT_DB_NAME = "playwright_tests";
const DEFAULT_COLLECTION = "test_results";
const DEFAULT_TRACE_BASE_URL =
  "http://sr-test-results.s3-website-us-west-1.amazonaws.com";

// Playwright colorizes error messages with ANSI escape codes. They are noise in
// stored/queried text and break error grouping, so strip them everywhere.
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /[[0-9;]*m/g;

function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, "");
}

export default class MongoDBReporter implements Reporter {
  private readonly options: MongoReporterOptions;

  private client: MongoClient | null = null;
  private db: Db | null = null;
  private collection: Collection<TestDocument> | null = null;
  private connectionPromise: Promise<void> | null = null;
  private testExecutionStartTime: Date = new Date();
  private cycleName = "";
  private htmlReportUrl: string | undefined;
  private isConnected = false;
  private didLogMissingCollectionWarning = false;
  private isMongoPublishEnabled = false;

  constructor(options: MongoReporterOptions = {}) {
    this.options = options;
  }

  async onBegin(): Promise<void> {
    this.testExecutionStartTime = new Date();
    this.isMongoPublishEnabled =
      this.options.enabled ?? this.isCIExecution();

    if (!this.isMongoPublishEnabled) {
      console.log("ℹ️  Local run detected, MongoDB publishing is disabled");
      return;
    }

    // Cycle name priority: option/env override > CI workflow+run > local timestamp
    const explicitCycleName = this.options.cycleName || process.env.CYCLE_NAME;
    if (explicitCycleName) {
      this.cycleName = explicitCycleName;
    } else if (this.isCIExecution()) {
      const formattedDate = this.formatCycleDate(this.testExecutionStartTime);
      const projectName = this.getExecutingProjectName();
      const runNumber =
        process.env.GITHUB_RUN_NUMBER || Date.now().toString();
      this.cycleName = `CI-${formattedDate}-${projectName}-${runNumber}`;
    } else {
      this.cycleName = `Local-${this.testExecutionStartTime.toISOString()}`;
    }

    this.htmlReportUrl = this.resolveHtmlReportUrl();

    console.log(`🔄 Test Cycle: ${this.cycleName}`);
    console.log(
      `⏰ Execution Started: ${this.testExecutionStartTime.toISOString()}`,
    );
    if (this.htmlReportUrl) {
      console.log(`📄 HTML Report: ${this.htmlReportUrl}`);
    }

    this.connectionPromise = this.connect();
    await this.connectionPromise;
  }

  async onTestEnd(test: TestCase, result: TestResult): Promise<void> {
    if (!this.isMongoPublishEnabled) {
      return;
    }

    if (!this.collection) {
      if (!this.didLogMissingCollectionWarning) {
        console.warn(
          "⚠️ MongoDB collection not initialized, skipping test result storage for this run",
        );
        this.didLogMissingCollectionWarning = true;
      }
      return;
    }

    try {
      const entities = this.extractEntities(test);
      const tags = this.extractTags(test);
      const testSuite = this.extractTestSuite(test.location.file);

      const errors = this.extractAllErrors(result);
      const primaryError = result.error || result.errors?.[0];
      const primaryMessage = primaryError?.message
        ? stripAnsi(primaryError.message)
        : undefined;
      const errorDetails = this.extractErrorDetails(primaryError);
      const normalizedErrorMessage = primaryMessage
        ? this.normalizeErrorMessage(primaryMessage)
        : undefined;
      const topStackFrame = this.extractTopStackFrame(primaryError?.stack);
      const failureType = this.classifyFailureType(primaryMessage || "");

      const traceInfo = this.extractTraceInfo(result);
      const location = test.location || { file: "unknown", line: 0, column: 0 };

      const testDocument: TestDocument = {
        schemaVersion: SCHEMA_VERSION,
        cycleName: this.cycleName || "Unknown",
        testExecutionStartTime: this.testExecutionStartTime || new Date(),
        runMetadata: this.extractRunMetadata(),
        environmentDetails: this.extractEnvironmentDetails(),
        workerIndex: result.workerIndex >= 0 ? result.workerIndex : 0,
        projectName: this.extractProjectName(test),
        testSuite: testSuite || "unknown/unknown",
        testId: test.id || "unknown",
        testFilePath: location.file || "unknown",
        testLocation: {
          file: location.file || "unknown",
          line: location.line || 0,
          column: location.column || 0,
        },
        testName: test.title || "Unnamed Test",
        expectedStatus: test.expectedStatus || "passed",
        attemptNumber: (result.retry >= 0 ? result.retry : 0) + 1,
        tags: tags.length > 0 ? tags : ["untagged"],
        status: result.status as ReporterStatus,
        failureType,
        normalizedErrorMessage,
        topStackFrame,
        executionTime: result.duration >= 0 ? result.duration : 0,
        entitiesCreated: entities.length > 0 ? entities : [],
        error: primaryMessage,
        errors,
        ...(this.htmlReportUrl ? { htmlReportUrl: this.htmlReportUrl } : {}),
        ...errorDetails,
        ...traceInfo,
        timestamp: new Date(),
        retries: result.retry >= 0 ? result.retry : 0,
        annotations: test.annotations.map((a) => ({
          type: a.type || "unknown",
          description: a.description || "",
        })),
      };

      await this.collection.insertOne(testDocument);

      console.log(`✅ Saved test result: ${test.title} (${result.status})`);
    } catch (error) {
      console.error(`❌ Failed to save test result for ${test.title}:`, error);
    }
  }

  async onEnd(): Promise<void> {
    if (!this.isConnected || !this.client) {
      return;
    }

    try {
      await this.client.close();
      console.log("📊 MongoDB Reporter disconnected");
    } catch (error) {
      // "Topology is closed" is harmless during shutdown.
      if (
        error instanceof Error &&
        !error.message.includes("Topology is closed")
      ) {
        console.error("❌ Error closing MongoDB connection:", error);
      }
    } finally {
      this.client = null;
      this.db = null;
      this.collection = null;
      this.isConnected = false;
    }
  }

  // Playwright calls this to decide whether to print its own output.
  printsToStdio(): boolean {
    return false;
  }

  private isCIExecution(): boolean {
    return (
      !!process.env.CI ||
      !!process.env.GITHUB_RUN_ID ||
      !!process.env.GITHUB_RUN_NUMBER
    );
  }

  private formatCycleDate(date: Date): string {
    const day = String(date.getUTCDate()).padStart(2, "0");
    const month = date
      .toLocaleString("en-US", { month: "short", timeZone: "UTC" })
      .toLowerCase();
    const year = date.getUTCFullYear();
    return `${day}-${month}-${year}`;
  }

  private getExecutingProjectName(): string {
    const projectFromEnv = process.env.PROJECT || process.env.PLAYWRIGHT_PROJECT;
    if (projectFromEnv) {
      return this.sanitizeCyclePart(projectFromEnv);
    }

    const projectArg = process.argv.find((arg) => arg.startsWith("--project="));
    if (projectArg) {
      return this.sanitizeCyclePart(
        projectArg.split("=")[1] || "unknown-project",
      );
    }

    return "all-projects";
  }

  private sanitizeCyclePart(value: string): string {
    return value.trim().replace(/\s+/g, "-");
  }

  private async connect(): Promise<void> {
    if (!this.isMongoPublishEnabled) {
      return;
    }

    try {
      const mongoUrl = this.options.mongoUrl || process.env.MONGO_URL;

      if (!mongoUrl) {
        console.log("⚠️  MONGO_URL not set, MongoDB Reporter disabled");
        return;
      }

      const dbName =
        this.options.dbName || process.env.MONGO_DB_NAME || DEFAULT_DB_NAME;
      const collectionName =
        this.options.collectionName ||
        process.env.MONGO_COLLECTION ||
        DEFAULT_COLLECTION;

      this.client = new MongoClient(mongoUrl);
      await this.client.connect();
      this.db = this.client.db(dbName);
      this.collection = this.db.collection<TestDocument>(collectionName);
      await this.ensureIndexes();
      this.isConnected = true;

      console.log(
        `📊 MongoDB Reporter connected to ${dbName}/${collectionName}`,
      );
    } catch (error) {
      console.error("❌ MongoDB Reporter connection failed:", error);
      console.log(
        "⚠️  Tests will continue but MongoDB reporting will be disabled",
      );
      // Don't throw - allow tests to continue.
    }
  }

  private async ensureIndexes(): Promise<void> {
    if (!this.collection) {
      return;
    }

    await Promise.all([
      this.collection.createIndex({ cycleName: 1, status: 1, timestamp: -1 }),
      this.collection.createIndex({ status: 1, timestamp: -1 }),
      this.collection.createIndex({
        testFilePath: 1,
        testName: 1,
        timestamp: -1,
      }),
      this.collection.createIndex({
        normalizedErrorMessage: 1,
        topStackFrame: 1,
      }),
      this.collection.createIndex({
        "runMetadata.workflow": 1,
        "runMetadata.runNumber": 1,
      }),
    ]);
  }

  private extractTags(test: TestCase): string[] {
    const tags: string[] = [];

    if (Array.isArray(test.tags)) {
      tags.push(...test.tags);
    }

    test.annotations.forEach((a) => {
      if (a.type === "tag" && a.description) {
        tags.push(a.description);
      }
    });

    const titleTags = test.title.match(/@[\w-]+/g);
    if (titleTags) {
      tags.push(...titleTags);
    }

    return [...new Set(tags)];
  }

  private extractTestSuite(filePath: string): string {
    if (!filePath) return "unknown/unknown";

    const parts = filePath.split(/[/\\]/);
    const fileName = (parts[parts.length - 1] || "unknown").replace(
      /\.(spec|test)\.[cm]?[tj]sx?$/,
      "",
    );
    const folder = parts[parts.length - 2] || "unknown";
    return `${folder}/${fileName}`;
  }

  private extractEnvironmentDetails(): EnvironmentDetails {
    const envDetails: Record<string, string | undefined> = {
      ENV: process.env.ENV || "unknown",
      BASE_URL: process.env.BASE_URL || "unknown",
    };

    const optionalVars = [
      "ORG_ID",
      "ORG_NAME",
      "APP_ID",
      "ORG_ID_PROFILE_APP",
      "LOCALIZATION_INPUT_DATE_FORMAT",
      "LOCALIZATION_TIME_FORMAT",
    ];

    optionalVars.forEach((varName) => {
      if (process.env[varName]) {
        envDetails[varName] = process.env[varName];
      }
    });

    return envDetails as EnvironmentDetails;
  }

  private extractRunMetadata(): RunMetadata {
    return {
      ci: !!process.env.CI,
      workflow: process.env.GITHUB_WORKFLOW,
      runNumber: process.env.GITHUB_RUN_NUMBER,
      runId: process.env.GITHUB_RUN_ID,
      branch: process.env.GITHUB_REF_NAME || process.env.GITHUB_HEAD_REF,
      commitSha: process.env.GITHUB_SHA,
      pullRequestNumber: process.env.GITHUB_PR_NUMBER,
    };
  }

  private extractProjectName(test: TestCase): string {
    return test.parent.project()?.name || "unknown-project";
  }

  private extractEntities(test: TestCase): TestEntity[] {
    const entities: TestEntity[] = [];

    test.annotations
      .filter((a) => a.type === "entity-created" && !!a.description)
      .forEach((annotation) => {
        try {
          const parsed = JSON.parse(annotation.description as string);
          entities.push(parsed);
        } catch (error) {
          console.warn(
            `⚠️ Failed to parse entity annotation for ${test.title}:`,
            error,
          );
        }
      });

    return entities;
  }

  private extractAllErrors(result: TestResult): ReporterErrorSummary[] {
    const sourceErrors =
      result.errors && result.errors.length > 0
        ? result.errors
        : result.error
          ? [result.error]
          : [];

    return sourceErrors.map((error) => ({
      message: stripAnsi(error.message || ""),
      stack: error.stack ? stripAnsi(error.stack) : undefined,
      type: this.extractErrorType(error),
      value: "value" in error ? (error as TestError).value : undefined,
    }));
  }

  private extractErrorDetails(error?: TestError): {
    exceptionDetails?: ErrorDetails;
    assertDetails?: AssertionDetails;
  } {
    if (!error) {
      return {};
    }

    const errorDetails: {
      exceptionDetails?: ErrorDetails;
      assertDetails?: AssertionDetails;
    } = {};

    const cleanMessage = stripAnsi(error.message || "");

    errorDetails.exceptionDetails = {
      message: cleanMessage,
      stack: error.stack ? stripAnsi(error.stack) : undefined,
      type: this.extractErrorType(error),
    };

    const assertMatch = this.parseAssertionError(cleanMessage);
    if (assertMatch) {
      errorDetails.assertDetails = assertMatch;
    }

    if ("expected" in error || "actual" in error) {
      errorDetails.assertDetails = {
        expected: (error as TestError & { expected?: unknown }).expected,
        actual: (error as TestError & { actual?: unknown }).actual,
        operator: (error as TestError & { operator?: string }).operator,
        message: cleanMessage,
      };
    }

    return errorDetails;
  }

  private normalizeErrorMessage(message: string): string {
    return stripAnsi(message)
      .replace(
        /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
        "<uuid>",
      )
      .replace(
        /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g,
        "<iso-date>",
      )
      .replace(/\b\d{10,}\b/g, "<long-number>")
      .replace(/\b[A-Z]{2,}-\d{3,}\b/g, "<ticket>")
      .trim();
  }

  private extractTopStackFrame(stack?: string): string | undefined {
    if (!stack) {
      return undefined;
    }

    return stripAnsi(stack)
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("at "));
  }

  private classifyFailureType(message: string): FailureType {
    const lowerMessage = message.toLowerCase();

    if (
      lowerMessage.includes("expect(") ||
      lowerMessage.includes("assertion") ||
      lowerMessage.includes("toequal") ||
      lowerMessage.includes("tobe")
    ) {
      return "assertion";
    }

    if (lowerMessage.includes("timeout") || lowerMessage.includes("timed out")) {
      return "timeout";
    }

    if (
      lowerMessage.includes("locator") ||
      lowerMessage.includes("strict mode violation") ||
      lowerMessage.includes("element is not attached")
    ) {
      return "locator";
    }

    if (
      lowerMessage.includes("navigation") ||
      lowerMessage.includes("net::err") ||
      lowerMessage.includes("page.goto")
    ) {
      return "navigation";
    }

    if (
      lowerMessage.includes("unauthorized") ||
      lowerMessage.includes("forbidden") ||
      lowerMessage.includes("auth") ||
      lowerMessage.includes("token")
    ) {
      return "auth";
    }

    if (
      lowerMessage.includes("econn") ||
      lowerMessage.includes("socket") ||
      lowerMessage.includes("dns") ||
      lowerMessage.includes("network")
    ) {
      return "network";
    }

    return "unknown";
  }

  private parseAssertionError(message: string): AssertionDetails | null {
    // Playwright's standard matcher output: separate "Expected:" / "Received:"
    // lines (in that order). Match them independently so the values are never
    // transposed.
    const expectedLabel = /^\s*Expected(?: [\w ]+)?:\s*(.+)$/m.exec(message);
    const receivedLabel = /^\s*Received(?: [\w ]+)?:\s*(.+)$/m.exec(message);
    if (expectedLabel || receivedLabel) {
      const matcher = /expect\([^)]*\)(?:\.[a-z]+)*\.(\w+)\(/i.exec(message);
      return {
        expected: expectedLabel?.[1]?.trim(),
        actual: receivedLabel?.[1]?.trim(),
        operator: matcher?.[1] || "toBe",
        message,
      };
    }

    // Older "Expected X to be Y" phrasing: X is the received value, Y expected.
    const toBe = /Expected\s+(.+?)\s+to be\s+(.+)/i.exec(message);
    if (toBe) {
      return {
        actual: toBe[1]?.trim(),
        expected: toBe[2]?.trim(),
        operator: "toBe",
        message,
      };
    }

    const expectPattern = /expect\((.+?)\)\.(.+?)\((.+?)\)/i.exec(message);
    if (expectPattern) {
      return {
        actual: expectPattern[1]?.trim(),
        operator: expectPattern[2]?.trim(),
        expected: expectPattern[3]?.trim(),
        message,
      };
    }

    if (message.includes("Assertion") || message.includes("AssertionError")) {
      return {
        message,
        operator: "assert",
      };
    }

    return null;
  }

  private extractTraceInfo(result: TestResult): {
    traceFileUrl?: string;
    traceFilePath?: string;
  } {
    const traceAttachment = result.attachments?.find(
      (a) => a.name === "trace" && a.path,
    );

    if (!traceAttachment?.path) {
      return {};
    }

    const traceFilePath = traceAttachment.path;

    let traceFileUrl: string | undefined;
    if (
      process.env.CI &&
      process.env.GITHUB_WORKFLOW &&
      process.env.GITHUB_RUN_NUMBER
    ) {
      try {
        // S3 layout: {baseUrl}/{workflow}/{run_number}/{relativePath}
        const baseUrl = this.resolveReportBaseUrl();
        const workflow = process.env.GITHUB_WORKFLOW || "unknown-workflow";
        const runNumber = process.env.GITHUB_RUN_NUMBER || "unknown-run";

        const relativePath =
          traceFilePath.split("test-results/")[1] ||
          traceFilePath.split("/test-results/")[1];

        if (relativePath) {
          traceFileUrl = `${baseUrl}/${workflow}/${runNumber}/${relativePath}`;
        }
      } catch (error) {
        console.warn("⚠️ Failed to generate trace URL:", error);
      }
    }

    return {
      traceFileUrl,
      traceFilePath,
    };
  }

  private resolveReportBaseUrl(): string {
    return (
      this.options.reportBaseUrl ||
      this.options.traceReportBaseUrl ||
      process.env.REPORT_BASE_URL ||
      process.env.TRACE_REPORT_BASE_URL ||
      DEFAULT_TRACE_BASE_URL
    ).replace(/\/+$/, "");
  }

  /**
   * Resolve the run's HTML report URL, in priority order:
   *   1. explicit `htmlReportUrl` option / `HTML_REPORT_URL`
   *   2. `htmlReportUrlTemplate` option / `HTML_REPORT_URL_TEMPLATE`, expanded
   * Returns undefined when nothing is configured (the viewer then falls back to
   * its own template).
   */
  private resolveHtmlReportUrl(): string | undefined {
    const explicit = this.options.htmlReportUrl || process.env.HTML_REPORT_URL;
    if (explicit) {
      return explicit.trim();
    }

    const template =
      this.options.htmlReportUrlTemplate ||
      process.env.HTML_REPORT_URL_TEMPLATE;
    if (!template) {
      return undefined;
    }

    const meta = this.extractRunMetadata();
    const values: Record<string, string> = {
      base: this.resolveReportBaseUrl(),
      env: process.env.ENV || "dev",
      workflow: meta.workflow || "unknown-workflow",
      runNumber: meta.runNumber || "unknown-run",
      runId: meta.runId || "",
      branch: meta.branch || "",
      commitSha: meta.commitSha || "",
      cycleName: this.cycleName || "",
    };

    const expanded = template.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? values[key] : match,
    );

    // Bail out if required data was missing and left placeholders behind.
    if (/\{(\w+)\}/.test(expanded)) {
      console.warn(
        `⚠️ HTML report URL template still has unresolved placeholders: ${expanded}`,
      );
      return undefined;
    }

    return expanded;
  }

  private extractErrorType(error: TestError): string {
    const errorValue = error.value as
      | { name?: string; constructor?: { name?: string } }
      | undefined;

    if (typeof errorValue?.name === "string" && errorValue.name.trim()) {
      return errorValue.name;
    }

    if (
      typeof errorValue?.constructor?.name === "string" &&
      errorValue.constructor.name.trim()
    ) {
      return errorValue.constructor.name;
    }

    return "Error";
  }
}
