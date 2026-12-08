export type TestStatus = "passed" | "failed" | "timedOut" | "skipped" | "interrupted";
/** Statuses counted as a failure everywhere in the viewer. */
export const FAILED_STATUSES: TestStatus[] = ["failed", "timedOut", "interrupted"];

export type FailureType =
  | "assertion" | "timeout" | "locator" | "auth" | "network" | "navigation" | "unknown";

export interface RunMetadata {
  ci: boolean;
  provider?: "github" | "gitlab" | "jenkins" | "azure" | "circleci" | "buildkite" | "local";
  workflow?: string;          // workflow / pipeline name
  runNumber?: string;         // human run number (string, never number)
  runId?: string;             // provider's unique run id
  branch?: string;
  commitSha?: string;
  pullRequestNumber?: string;
  triggeredBy?: string;
  runUrl?: string;            // link to the CI job
  appVersion?: string;        // version / build of the application under test (RUN_METADATA_APP_VERSION, APP_VERSION, BUILD_ID)
  selection?: RunSelection;   // what this run was asked to execute (same on every document of the run)
}

/** What a run selected, recorded at `onBegin`. Contains no secrets and no absolute paths. */
export interface RunSelection {
  grep: RecordedPattern[];        // CLI --grep plus a non-default config grep
  grepInvert: RecordedPattern[];  // CLI --grep-invert plus a non-default config grepInvert
  shard?: { current: number; total: number };
  projects: string[];             // projects that have tests in this run's suite
  plannedTests: number;           // suite.allTests().length at onBegin (after grep, project and shard filters)
}

export interface EnvironmentDetails {
  ENV: string;                // "dev" | "staging" | "prod" | … — the primary env filter
  BASE_URL?: string;
  [key: string]: string | undefined;   // ORG_ID, APP_ID, feature flags, locale, etc.
}

export interface TestLocation { file: string; line: number; column: number; }

export interface ErrorDetail { message: string; stack?: string; type?: string; }

export interface AssertDetails {
  expected: unknown;
  actual: unknown;
  operator: string;           // "toBe" | "toEqual" | "toHaveText" | …
  message?: string;
}

export interface Annotation { type: string; description?: string; }

export interface CreatedEntity {
  entityType: string;         // e.g. "flight_booking"
  entityId: string;
  [key: string]: unknown;     // any extra display fields
}

export interface RecordedPattern {
  source: string;
  flags?: string;
  kind: "regex" | "glob";
}

export interface ExecutionProject {
  name: string;
  testDir: string;
  dependencies: string[];
  teardown?: string;
  browserName?: string;
  grep: RecordedPattern[];
  grepInvert: RecordedPattern[];
  testMatch: RecordedPattern[];
  testIgnore: RecordedPattern[];
}

export interface ExecutionContext {
  /** Paths are relative to the repository root, or the config directory outside Git. */
  pathBase: "repository" | "config-directory";
  repository?: { name: string; url?: string };
  configFile?: string;
  specPath: string;
  project: ExecutionProject;
  projects: ExecutionProject[];
}

/** One test as discovered by `pw-mongo catalog`, stored in the `test_catalog` collection. */
export interface CatalogDocument {
  schemaVersion: 1;
  catalogKey: string;          // `${repository.name ?? "local"}::${projectName}::${testFilePath}::${titlePath.join(" > ")}`
  repository?: { name: string; url?: string };
  /** Playwright spec id. It is shared by every project that runs the spec, so it is NOT the per-project `testId` of results. */
  testId: string;
  testFilePath: string;        // identical to test_results.testFilePath for the same test
  testSuite: string;           // identical to test_results.testSuite
  testName: string;            // title only, identical to test_results.testName
  titlePath: string[];
  testLocation: TestLocation;
  projectName: string;
  tags: string[];              // same rules as results: no "@", from test tags and "@tag" tokens in the title
  dimensions?: { feature?: string; role?: string; app?: string; testType?: string };
  annotations: Annotation[];   // static annotations only
  expectedStatus: TestStatus;
  retries: number;
  timeout?: number;
  branch?: string;
  commitSha?: string;
  discoveryId: string;         // one random id per catalog run
  firstSeenAt: Date;           // set once, on insert
  lastSeenAt: Date;            // set on every discovery
}

export interface TestResultDocument {
  schemaVersion: 2;
  isMock?: boolean;           // only set by the viewer's seeding endpoint

  // ── run (identical on every doc of one run) ──
  cycleName: string;          // the run's unique name; groups docs into a "cycle"
  testExecutionStartTime: Date; // run start time (same for all docs in a cycle) — BSON Date
  runMetadata: RunMetadata;
  environmentDetails: EnvironmentDetails;
  htmlReportUrl?: string;     // explicit link to this run's Playwright HTML report

  // ── test identity ──
  testId: string;             // Playwright TestCase.id (stable across runs for same file+title+project)
  testName: string;           // title (without the describe chain)
  titlePath: string[];        // full describe chain + title
  testSuite: string;          // file path relative to testDir, without extension: "auth/login"
  testFilePath: string;       // path relative to repo root: "tests/auth/login.spec.ts"
  testLocation: TestLocation;
  executionContext?: ExecutionContext;
  projectName: string;        // Playwright project, e.g. "chromium"
  tags: string[];             // test.tags + @tags in title, without the leading "@"
  dimensions?: {              // parsed from "@feature:x" "@role:y" "@app:z" "@type:smoke" tags
    feature?: string; role?: string; app?: string; testType?: string;
  };
  annotations: Annotation[];  // Playwright annotations (skip, fixme, slow, issue, jira-ticket, …)

  // ── attempt outcome ──
  status: TestStatus;
  expectedStatus: TestStatus;
  attemptNumber: number;      // 1-based (Playwright `result.retry + 1`)
  retries: number;            // retries ALLOWED for this test (config), not retries used
  workerIndex: number;
  executionTime: number;      // ms
  timestamp: Date;            // when this attempt started

  // ── failure details (absent when passed/skipped) ──
  failureType: FailureType;   // "unknown" when not failed
  error?: string;             // first error message, ANSI stripped
  errors: ErrorDetail[];
  exceptionDetails?: ErrorDetail;     // first error, with stack
  normalizedErrorMessage?: string;    // stable signature used for bucketing (see §3.4)
  topStackFrame?: string;             // "at tests/auth/login.spec.ts:34:12"
  assertDetails?: AssertDetails;

  // ── artifacts ──
  traceFilePath?: string;
  traceFileUrl?: string;      // e.g. https://trace.playwright.dev/?trace=<public zip url>
  screenshotUrls?: string[];
  videoUrl?: string;

  // ── side effects ──
  entitiesCreated: CreatedEntity[];
}
