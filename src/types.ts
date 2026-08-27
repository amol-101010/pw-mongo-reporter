export interface ErrorDetails {
  message: string;
  stack?: string;
  type?: string;
}

export interface AssertionDetails {
  expected?: unknown;
  actual?: unknown;
  operator?: string;
  message?: string;
}

export interface ReporterErrorSummary {
  message: string;
  stack?: string;
  type?: string;
  value?: unknown;
}

export type ReporterStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "timedOut"
  | "interrupted";

export type FailureType =
  | "assertion"
  | "timeout"
  | "locator"
  | "navigation"
  | "auth"
  | "network"
  | "unknown";

export interface TestEntity {
  entityType: string;
  entityId: string;
  [key: string]: unknown;
}

export interface RunMetadata {
  ci: boolean;
  workflow?: string;
  runNumber?: string;
  runId?: string;
  branch?: string;
  commitSha?: string;
  pullRequestNumber?: string;
}

export interface EnvironmentDetails {
  ENV: string;
  BASE_URL: string;
  ORG_ID?: string;
  ORG_NAME?: string;
  [key: string]: string | undefined;
}

export interface TestDocument {
  schemaVersion: number;
  cycleName: string;
  testExecutionStartTime: Date;
  runMetadata: RunMetadata;
  environmentDetails: EnvironmentDetails;
  workerIndex: number;
  projectName: string;
  testSuite: string;
  testId: string;
  testFilePath: string;
  testLocation: {
    file: string;
    line: number;
    column: number;
  };
  testName: string;
  expectedStatus: ReporterStatus;
  attemptNumber: number;
  tags: string[];
  status: ReporterStatus;
  failureType: FailureType;
  normalizedErrorMessage?: string;
  topStackFrame?: string;
  executionTime: number;
  entitiesCreated: TestEntity[];
  error?: string;
  errors: ReporterErrorSummary[];
  exceptionDetails?: ErrorDetails;
  assertDetails?: AssertionDetails;
  traceFileUrl?: string;
  traceFilePath?: string;
  timestamp: Date;
  retries: number;
  annotations: Array<{ type: string; description?: string }>;
}

/**
 * Options accepted by the reporter in the Playwright config, e.g.
 * `reporter: [['pw-mongo-reporter', { dbName: 'my_db' }]]`.
 * Every option falls back to an environment variable when omitted.
 */
export interface MongoReporterOptions {
  /** Mongo connection string. Env fallback: `MONGO_URL`. */
  mongoUrl?: string;
  /** Database name. Env fallback: `MONGO_DB_NAME`. Default: `playwright_tests`. */
  dbName?: string;
  /** Collection name. Env fallback: `MONGO_COLLECTION`. Default: `test_results`. */
  collectionName?: string;
  /** Explicit cycle name. Env fallback: `CYCLE_NAME`. Auto-generated otherwise. */
  cycleName?: string;
  /**
   * Force publishing on/off. When unset, the reporter publishes only when it
   * detects a CI environment (`CI`, `GITHUB_RUN_ID` or `GITHUB_RUN_NUMBER`).
   */
  enabled?: boolean;
  /** Base URL used to build a public trace URL in CI. Env fallback: `TRACE_REPORT_BASE_URL`. */
  traceReportBaseUrl?: string;
}
