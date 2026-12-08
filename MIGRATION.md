# Upgrading from 1.x to 2.0

```sh
npm install --save-dev @amol.dev/pw-mongo-reporter@2 @playwright/test@latest
```

The package name, the reporter string in `playwright.config.ts` (`"@amol.dev/pw-mongo-reporter"`), and the environment variables you already use (`MONGO_URL`, `MONGO_DB_NAME`, `MONGO_COLLECTION`, `CYCLE_NAME`, `ENV`, `BASE_URL`, `HTML_REPORT_URL`, `HTML_REPORT_URL_TEMPLATE`) are unchanged. `import MongoDBReporter from "@amol.dev/pw-mongo-reporter"` and the 1.x type names still work.

2.0 is a major version because the **stored documents changed** and a few defaults moved. Read "What changes in your data" before you point a dashboard at a collection that holds both generations.

## Requirements

| | 1.x | 2.0 |
|---|---|---|
| `@playwright/test` | `>=1.30.0` | `>=1.42.0 <2` (needs `test.tags`) |
| Node | `>=18` | `>=18` |
| Module formats | CommonJS | CommonJS, ESM, TypeScript declarations |
| Deep imports (`.../dist/reporter`) | possible | not allowed; use the package root |

## What stays the same

- **Results are saved only in CI by default** (`CI`, `GITHUB_RUN_ID`, `GITHUB_RUN_NUMBER`, or a detected provider). `enabled: true` forces it on. New: `MONGO_REPORTER_ENABLED=true|false` does the same without editing the config, and the option wins over the variable. A local run stays silent apart from one info line.
- `schemaVersion` is still `2`. **You cannot tell the generations apart by it.** 2.0 documents always have `titlePath`; 1.x documents never do.
- One document per test attempt, in the same collection (`test_results`).

## What changes in your data

| Field | 1.x | 2.0 |
|---|---|---|
| `testFilePath` | Absolute path from `test.location.file` | Path relative to the Playwright `rootDir`, always with `/` |
| `testLocation.file` | Absolute path | Same relative path as `testFilePath` |
| `testSuite` | `lastFolder/fileName`, for example `auth/login` | Path relative to the project `testDir` without `.spec.ts`, for example `auth/login` or `a/b/login` |
| `tags` | Keep the leading `@` (`"@smoke"`); title tags only match `@word`; `["untagged"]` when a test has no tags | No `@` (`"smoke"`); title tags also match `@name:value`; `[]` when there are none |
| `retries` | The retry index of this attempt (`result.retry`) | The number of retries **allowed** for the test; use `attemptNumber` for the attempt |
| `timestamp` | When the result was saved | When the attempt started (`result.startTime`) |
| `annotations[].description` | `""` when missing; test annotations only | Omitted when missing; includes annotations added while the test ran; duplicates removed |
| `projectName` | `"unknown-project"` when unknown | `""` when unknown |
| `testId` | `"unknown"` when missing | Playwright's id, always present |
| `errors[].value` | Raw error value | Not stored |
| `failureType` | Old keyword rules | New classifier, same set of values (`assertion`, `timeout`, `locator`, `navigation`, `auth`, `network`, `unknown`). Old and new documents can classify the same message differently |
| `normalizedErrorMessage` | Replaces uuid, iso date, long number, ticket | New rules (also numbers, hex, durations, URL query strings, first two lines, 500 characters). **The same error gets a different signature**, so error buckets restart |
| `environmentDetails.ENV` | `ENV`, else `"unknown"` | `env` option, `TEST_ENV`, `ENV`, else `"dev"` |
| `environmentDetails.BASE_URL` | `"unknown"` when unset | Omitted when unset |
| `environmentDetails` extras | `ORG_ID`, `ORG_NAME`, `APP_ID`, `ORG_ID_PROFILE_APP`, `LOCALIZATION_*` when set | Same by default (`envKeys` default), plus `envKeys` and `environmentDetails` options. Keys matching secrets are masked as `***` |
| `runMetadata.ci` | `true` only if `CI` is set | `true` for any detected provider (GitHub, GitLab, Jenkins, Azure, CircleCI, Buildkite), any `CI` variable other than `false` or `0`, or `RUN_METADATA_CI` |
| `runMetadata.branch` | `GITHUB_REF_NAME`, else `GITHUB_HEAD_REF` | `GITHUB_HEAD_REF` (the pull request branch), else `GITHUB_REF_NAME` |
| `runMetadata.pullRequestNumber` | From `GITHUB_PR_NUMBER` | From `GITHUB_REF` (`refs/pull/N/merge`) and the other providers |
| Cycle name in CI | `CI-<dd-mon-yyyy>-<project>-<GITHUB_RUN_NUMBER>` | `<workflow>-<runNumber>`; locally `local-<host>-<ISO time>` (was `Local-<ISO time>`) |

**Added** in 2.0 (all optional for readers): `titlePath`, `dimensions` (`feature`, `role`, `app`, `testType` from `@feature:` `@role:` `@app:` `@type:` tags), `executionContext`, `screenshotUrls`, `videoUrl`, `runMetadata.provider`, `triggeredBy`, `runUrl`, `appVersion` and `selection`, `exceptionDetails`/`assertDetails` for every failed attempt, and a second collection, `test_catalog`.

**Practical effects**

- Anything that joins 1.x and 2.0 documents on `testFilePath` or `tags` must normalise the old values: strip the directory prefix up to the test root, and strip the leading `@`.
- Counts of "tests with no tags" that looked for `"untagged"` must also look for an empty `tags` array.
- Per-run history for a test is continuous only if both generations use the same `testName`; that did not change.
- 1.x indexes stay in your database (they are never dropped). 2.0 creates its own on first write. Run `npx pw-mongo ensure-indexes` once to create them (and the catalog indexes) ahead of time.

## Options

| 1.x | 2.0 |
|---|---|
| `enabled` | unchanged, plus `MONGO_REPORTER_ENABLED` |
| `mongoUrl`, `dbName`, `collectionName`, `cycleName` | unchanged |
| `htmlReportUrl`, `htmlReportUrlTemplate` | unchanged. A template that does not fully resolve now silently saves no URL instead of warning. `{env}` follows the new `ENV` rules above |
| `reportBaseUrl`, `traceReportBaseUrl` (`REPORT_BASE_URL`, `TRACE_REPORT_BASE_URL`) | **Deprecated, still honoured** with a one-time warning: trace URLs `{base}/{workflow}/{runNumber}/{path under test-results}` in CI, and `{base}` in the HTML report template. **The built-in default bucket of 1.x is gone**: with no base URL set, no `traceFileUrl` is written. Set `reportBaseUrl` to keep the old URLs, or move to `traceUrlResolver` |
| not available | `traceUrlResolver`, `env`, `envKeys`, `environmentDetails`, `redactPattern`, `includeTitleTags`, `bufferSize`, `fallbackFile`, `debug` |

```ts
// Replace reportBaseUrl with a resolver that can also handle screenshots and videos
["@amol.dev/pw-mongo-reporter", {
  traceUrlResolver: (localPath, { cycleName }) =>
    "https://reports.example.com/" + cycleName + "/" + localPath.split("test-results/")[1],
}]
```

## Behaviour

- Results are written in batches of 50 (`insertMany`) instead of one `insertOne` per test. If MongoDB is unreachable the batch is appended to `mongo-report-fallback.jsonl` and the run finishes normally. Import it with `npx pw-mongo upload mongo-report-fallback.jsonl`. If the Playwright process is killed, up to one batch can be lost.
- The reporter prints `[mongo-reporter] ...` lines instead of one emoji line per test, and never throws into the test run.
- Entities: the fixture `entities.track(...)` and `trackEntity(testInfo, ...)` are new; the 1.x annotation `{ type: "entity-created", description: "<json>" }` still works.
- Tags in `{ type: "tag" }` annotations are still read.

## New in 2.0

- `npx pw-mongo catalog` records every test in `test_catalog`, including tests that have never run. See the README.
- `runMetadata.selection` records what each run selected (`--grep`, `--grep-invert`, shard, projects, planned tests).
- `runMetadata.appVersion` from `RUN_METADATA_APP_VERSION`, `APP_VERSION` or `BUILD_ID`.
- `npx pw-mongo run` runs a chosen spec/tag selection; `npx pw-mongo upload [--catalog]` and `ensure-indexes`.

## Type names

The 1.x names are kept as deprecated aliases: `TestDocument` (now `TestResultDocument`), `TestEntity` (`CreatedEntity`), `ErrorDetails` (`ErrorDetail`), `AssertionDetails` (`AssertDetails`), `ReporterStatus` (`TestStatus`) and `ReporterErrorSummary` (`ErrorDetail`). `RunMetadata`, `EnvironmentDetails`, `FailureType` and `MongoReporterOptions` keep their names, but their shapes grew (see above), so a `TestDocument` built by hand needs the new required fields (`titlePath`, `runMetadata.ci`, `environmentDetails.ENV`, `expectedStatus`, `errors`, ...).
