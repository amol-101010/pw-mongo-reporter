# Changelog

## 2.0.0

A drop-in major upgrade of `@amol.dev/pw-mongo-reporter` 1.x. See [MIGRATION.md](./MIGRATION.md) for the field-by-field list.

### Breaking

- Requires `@playwright/test` 1.42 or newer (1.x).
- Stored documents changed: `testFilePath` and `testLocation.file` are relative to the Playwright `rootDir`; `testSuite` is relative to the project `testDir`; `tags` have no leading `@`, keep `name:value` tags and are `[]` instead of `["untagged"]`; `retries` is the number of retries allowed; `timestamp` is the attempt start time; `errors[].value` is gone.
- Cycle names are `<workflow>-<runNumber>` in CI and `local-<host>-<ISO time>` locally.
- `ENV` defaults to `dev` (was `unknown`) and `TEST_ENV` takes precedence; `BASE_URL` is omitted when unset.
- The built-in default trace bucket is removed. Without `reportBaseUrl` / `traceUrlResolver` no `traceFileUrl` is written.
- Package `exports` map: deep imports into `dist/` are no longer possible.
- Results are batched (`insertMany`) with a JSON Lines fallback instead of one `insertOne` per test.

### Added

- `pw-mongo catalog`: lists every test (including never-run tests) into the `test_catalog` collection, with `--project`, `--prune` and `--dry-run`.
- `runMetadata.selection` (grep, grep-invert, shard, projects, planned tests) and `runMetadata.appVersion`.
- `titlePath`, `dimensions`, `executionContext`, `screenshotUrls`, `videoUrl` and richer run metadata for GitHub, GitLab, Jenkins, Azure, CircleCI and Buildkite.
- `pw-mongo run`, `pw-mongo upload [--catalog]`, `pw-mongo ensure-indexes`.
- ESM build and TypeScript declarations for both module formats.
- Options `traceUrlResolver`, `env`, `envKeys`, `environmentDetails`, `redactPattern`, `includeTitleTags`, `bufferSize`, `fallbackFile`, `debug`; `MONGO_REPORTER_ENABLED`.
- Entity tracking fixture `entities` and `trackEntity()`.

### Kept for compatibility (deprecated)

- Publishing only in CI by default.
- `reportBaseUrl` / `traceReportBaseUrl` options and `REPORT_BASE_URL` / `TRACE_REPORT_BASE_URL` variables, with a one-time warning.
- Named export `MongoDBReporter` and the type aliases `TestDocument`, `TestEntity`, `ErrorDetails`, `AssertionDetails`, `ReporterStatus`, `ReporterErrorSummary`.
- `entity-created` and `tag` annotations.

## 1.0.1

Previous release (single-file reporter that wrote one document per test with `insertOne`).
