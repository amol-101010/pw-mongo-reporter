# @amol.dev/pw-mongo-reporter

A Playwright reporter that saves each test attempt to MongoDB, plus a `pw-mongo` command that records a catalog of every test in your suite. The report viewer reads both collections and groups attempts by `cycleName`.

Upgrading from 1.x? Read [MIGRATION.md](./MIGRATION.md). Most projects only need `npm install --save-dev @amol.dev/pw-mongo-reporter@2`.

## Install

```sh
npm install --save-dev @playwright/test @amol.dev/pw-mongo-reporter
```

Requires Node 18 or newer and Playwright 1.42 or newer (1.x). The package ships CommonJS, ESM and TypeScript declarations.

## Configure the reporter

```ts
// playwright.config.ts
import { defineConfig } from "@playwright/test";
import type { MongoReporterOptions } from "@amol.dev/pw-mongo-reporter";

const mongoOptions: MongoReporterOptions = {
  envKeys: ["BASE_URL", "ORG_ID"],
  environmentDetails: { TEAM: "checkout" },
};

export default defineConfig({
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    ["@amol.dev/pw-mongo-reporter", mongoOptions],
  ],
});
```

Set `MONGO_URL` to the connection string used by your test runner. The account needs permission to insert test results and create indexes. A missing URL disables reporting and prints a warning. A write failure saves the batch locally and allows the run to finish.

**Results are saved only in CI by default** (`CI`, `GITHUB_RUN_ID`, `GITHUB_RUN_NUMBER` or a detected CI provider), so a laptop never writes into a shared database by accident. Force it on with `enabled: true` or `MONGO_REPORTER_ENABLED=true`, or off with `enabled: false` or `MONGO_REPORTER_ENABLED=false`. The option wins over the variable.

| Option | Environment variable | Default or behavior |
| --- | --- | --- |
| `mongoUrl` | `MONGO_URL` | MongoDB connection URI |
| `dbName` | `MONGO_DB_NAME` | `playwright_tests` |
| `collectionName` | `MONGO_COLLECTION` | `test_results` |
| `cycleName` | `CYCLE_NAME` | Workflow and run number in CI, or hostname and start timestamp locally |
| `env` | `TEST_ENV`, then `ENV` | `dev` |
| `envKeys` | | Environment variables to copy when set. Default: `BASE_URL`, `ORG_ID`, `ORG_NAME`, `APP_ID`, `ORG_ID_PROFILE_APP`, `LOCALIZATION_INPUT_DATE_FORMAT`, `LOCALIZATION_TIME_FORMAT` |
| `environmentDetails` | | Static string values merged after the selected environment keys |
| `redactPattern` | | Regex for keys to mask with `***`. Its default covers secrets, tokens, passwords, keys, credentials and cookies |
| `htmlReportUrl` | `HTML_REPORT_URL` | Explicit link to a hosted HTML report |
| `htmlReportUrlTemplate` | `HTML_REPORT_URL_TEMPLATE` | Supports `{env}`, `{workflow}`, `{runNumber}`, `{runId}`, `{branch}`, `{commitSha}` and `{cycleName}` (and `{base}` with the deprecated `reportBaseUrl`) |
| `traceUrlResolver` | | Optional async callback receiving a local path and `{ test, result, cycleName, attachment }`. Return a public HTTP(S) URL for the trace, screenshot or video |
| `includeTitleTags` | | `true` also extracts tags written in the test title |
| `bufferSize` | | 50 documents per batch |
| `fallbackFile` | `MONGO_REPORTER_FALLBACK` | `mongo-report-fallback.jsonl` in the working directory |
| `enabled` | `MONGO_REPORTER_ENABLED` | CI only. See above |
| `debug` | `MONGO_REPORTER_DEBUG` | Set to `true` for batch and attachment diagnostics |
| `reportBaseUrl` (deprecated) | `REPORT_BASE_URL` | 1.x behaviour: trace URLs `{base}/{workflow}/{runNumber}/{path under test-results}` in CI. Use `traceUrlResolver` instead |
| `traceReportBaseUrl` (deprecated) | `TRACE_REPORT_BASE_URL` | Older name of `reportBaseUrl` |

GitHub Actions, GitLab CI, Jenkins, Azure Pipelines, CircleCI and Buildkite supply run metadata automatically. Local runs capture the current Git branch and commit when available. Set `RUN_METADATA_WORKFLOW`, `RUN_METADATA_RUN_NUMBER`, or the corresponding uppercase snake-case field to override a detected value. Give reruns that should appear as separate cycles distinct `CYCLE_NAME` values. Shards of one logical run can share the same cycle name.

The version of the application under test is recorded as `runMetadata.appVersion`, from `RUN_METADATA_APP_VERSION`, then `APP_VERSION`, then `BUILD_ID` (not on Jenkins, where `BUILD_ID` is the run id).

Every document of a run also carries `runMetadata.selection`: the `--grep` and `--grep-invert` patterns, the shard, the projects that had tests, and how many tests were planned. This is how the viewer tells "ran everything" from "ran only `@smoke`".

The explicit HTML report URL takes precedence. A template is saved only when all of its tokens resolve. Publish the Playwright HTML report at the resulting URL using your existing artifact hosting.

## Describing your tests

The viewer shows plain-language information that you write next to each test:

```ts
test('Cart total matches line items', {
  tag: ['@feature:checkout', '@role:buyer', '@app:storefront', '@type:sanity', '@critical'],
  annotation: [
    { type: 'description', description: 'The cart total equals the sum of its line items.' },
    { type: 'owner', description: 'team-payments' },
    { type: 'priority', description: 'P1' },
    { type: 'jira-ticket', description: 'PROD-995' },
  ],
}, async ({ page }) => { /* ... */ });
```

The prefixes `@feature:`, `@role:`, `@app:` and `@type:` populate the `dimensions` of each document. The viewer reads the annotation types `description`, `owner`, `priority` and `jira-ticket`.

## Track entities

```ts
import { test, trackEntity } from "@amol.dev/pw-mongo-reporter";

test("create booking @feature:booking @role:buyer @app:portal @type:smoke", async ({ entities }, testInfo) => {
  await entities.track({ entityType: "booking", entityId: "B-450", price: 450 });
  await trackEntity(testInfo, { entityType: "invoice", entityId: "I-19" });
});
```

The fixture and standalone helper attach JSON that appears in the run's Entities tab. The standalone helper also works with an existing Playwright `test` fixture. Both `entityType` and `entityId` are strings. Add any JSON-serializable display fields. The 1.x way, an annotation `{ type: "entity-created", description: "<json>" }`, still works.

## Test catalog

A result document only exists for a test that ran. The catalog lists every test that exists, including tests that have never run or were skipped by `--grep`, a shard or `maxFailures`. The viewer uses it to show tests that have not run yet and to tell people which tag selects what.

```sh
npx pw-mongo catalog [--config file] [--project name] [--prune] [--dry-run]
```

- It runs `playwright test --list` with grep filters neutralised, so every test of every project is found. Project-level `grep` filters in your config are ignored for this listing, so a test can be listed under a project that would not run it by default.
- Documents go to the `test_catalog` collection (`MONGO_CATALOG_COLLECTION`), in the same database as results (`MONGO_URL`, `MONGO_DB_NAME`). They are upserted by `catalogKey`, so running it again updates `lastSeenAt` and keeps `firstSeenAt`.
- Nothing is deleted by default. A test counts as removed when its `discoveryId` differs from the newest one. `--prune` deletes those documents of the same repository, but only after a complete discovery that found at least one test. With `--project`, only documents of the discovered projects are pruned.
- `--dry-run` prints counts and sample documents and writes nothing. It needs no `MONGO_URL`.
- If MongoDB is unreachable, the documents are written to `mongo-catalog-fallback.jsonl` (`MONGO_REPORTER_CATALOG_FALLBACK`) and the command exits with code 1. Import them later with `npx pw-mongo upload --catalog mongo-catalog-fallback.jsonl`.
- Any discovery error (for example a test file that does not compile) aborts without writing, so a partial list can never prune real tests.

Run it on the main branch after each merge, or nightly:

```yaml
name: Test catalog
on:
  push:
    branches: [main]
  schedule:
    - cron: "0 3 * * *"
jobs:
  catalog:
    runs-on: ubuntu-latest
    env:
      MONGO_URL: ${{ secrets.MONGO_URL }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx pw-mongo catalog --prune
```

Each document:

```ts
interface CatalogDocument {
  schemaVersion: 1;
  catalogKey: string;          // `${repository.name ?? "local"}::${projectName}::${testFilePath}::${titlePath.join(" > ")}`
  repository?: { name: string; url?: string };
  testId: string;              // Playwright spec id; shared by every project of a spec
  testFilePath: string;        // same as test_results.testFilePath
  testSuite: string;           // same as test_results.testSuite
  testName: string;            // title only, same as test_results.testName
  titlePath: string[];
  testLocation: { file: string; line: number; column: number };
  projectName: string;
  tags: string[];              // no "@"; test tags and title tags
  dimensions?: { feature?: string; role?: string; app?: string; testType?: string };
  annotations: { type: string; description?: string }[];  // static annotations only
  expectedStatus: string;      // "skipped" for test.skip / test.fixme
  retries: number;
  timeout?: number;
  branch?: string;
  commitSha?: string;
  discoveryId: string;         // one random id per catalog run
  firstSeenAt: Date;
  lastSeenAt: Date;
}
```

`testFilePath`, `testSuite`, `testName`, `tags` and `dimensions` come from the same code the reporter uses, so the viewer can join the two collections on file and name.

## GitHub Actions

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      MONGO_URL: ${{ secrets.MONGO_URL }}
      TEST_ENV: staging
      HTML_REPORT_URL_TEMPLATE: https://reports.example.com/{env}/{workflow}/{runNumber}/
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx playwright install --with-deps
      - run: npx playwright test
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: mongo-fallback
          path: mongo-report-fallback.jsonl
          if-no-files-found: ignore
```

## Recover buffered results

Download the fallback file if the run used CI. Point `MONGO_URL`, `MONGO_DB_NAME`, and `MONGO_COLLECTION` at the destination and run:

```sh
npx pw-mongo upload mongo-report-fallback.jsonl
```

The importer restores BSON dates and uses each document's stored identifier to support repeated imports. The reporter and importer create the required indexes automatically. To create them ahead of the first run (results and catalog), use `npx pw-mongo ensure-indexes`.

## Select a spec and execute it

The viewer generates commands for the selection runner:

```sh
npx pw-mongo run --config playwright.config.ts --spec tests/booking/create.spec.ts --project chromium --grep '@feature:booking' --grep-invert '@wip' --list
```

Review the discovered tests, then remove `--list` to execute. Spec paths are literal relative paths from the working directory stated in the viewer. The runner escapes them into a complete-path regular expression before invoking Playwright.

The runner creates a temporary config beside the original config, imports the original settings, and applies the chosen `grep` and `grepInvert` to primary projects. This handles project-level filters that take precedence over ordinary CLI filters. Explicit selections replace those primary-project filters. Dependencies, teardown, test matching, fixtures, reporters and other settings are retained. Setup and teardown projects can execute additional tests outside the chosen spec. Their original configured filters are retained. The temporary config is removed after normal completion or a handled failure.

When no exclusions are chosen the runner sets a match-nothing exclusion. When no includes are chosen it sets a match-all inclusion. Use literal project names. Project names containing `*` are rejected to avoid selecting additional projects through wildcard matching.

Results include optional `executionContext` with a credential-free repository identity, config path, spec path, project test directory, browser name, dependency and teardown names, and serialized grep, test-match and test-ignore patterns. These paths are relative to the Git repository root, or to the config directory outside Git. The context records configuration used by that run. Subsequent source changes still require verification with `--list`.

Older result documents remain usable and are labeled when config or dependency details are unavailable.
