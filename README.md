# pw-mongo-reporter

A [Playwright](https://playwright.dev) reporter that writes rich, queryable test
results into MongoDB — one document per test attempt. It is the data producer for
the [MongoDB Report Viewer](../../pw/monogReportViewer) dashboard (schema
version 2).

## Install

```bash
npm install --save-dev pw-mongo-reporter
```

`@playwright/test` is a peer dependency and must already be installed.

## Usage

Add it to `playwright.config.ts`:

```ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  reporter: [
    ["list"],
    ["pw-mongo-reporter"],
  ],
});
```

With no options and no `MONGO_URL`, the reporter is a no-op — tests run
normally and nothing is written.

## Providing the MongoDB URL

There are two supported ways to give the reporter a connection string. Pick one.

### Option A — pass it directly in the Playwright config

Use this when the URL lives in your own config/secret loader, or you want
different databases per project.

```ts
// playwright.config.ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  reporter: [
    ["list"],
    ["pw-mongo-reporter", {
      mongoUrl: "mongodb+srv://ci-writer:s3cr3t@cluster0.abcde.mongodb.net",
      dbName: "playwright_tests",
      collectionName: "test_results",
      enabled: true, // publish even outside CI; omit to keep it CI-only
    }],
  ],
});
```

Options always win over the matching environment variable. Avoid committing a
real credential — read it from wherever your app already keeps secrets, e.g.:

```ts
["pw-mongo-reporter", { mongoUrl: myConfig.get("MONGO_URL") }],
```

### Option B — pass it as a GitHub Actions secret (recommended for CI)

1. **Add the secret:** GitHub repo → **Settings → Secrets and variables →
   Actions → New repository secret** → name it `MONGO_URL`, paste the
   connection string.

2. **Expose it as an env var in the workflow step** that runs Playwright:

   ```yaml
   # .github/workflows/e2e.yml
   name: E2E
   on: [push, pull_request]

   jobs:
     test:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: 20
             cache: npm
         - run: npm ci
         - run: npx playwright install --with-deps

         - name: Run Playwright tests
           run: npx playwright test
           env:
             MONGO_URL: ${{ secrets.MONGO_URL }}
             # optional overrides
             MONGO_DB_NAME: playwright_tests
             MONGO_COLLECTION: test_results
             CYCLE_NAME: CI-${{ github.workflow }}-${{ github.run_number }}
   ```

3. **Consume it in the config** — either leave the reporter with no options (it
   reads `MONGO_URL` from `process.env` itself):

   ```ts
   reporter: [["list"], ["pw-mongo-reporter"]],
   ```

   or wire the env var through explicitly:

   ```ts
   reporter: [
     ["list"],
     ["pw-mongo-reporter", { mongoUrl: process.env.MONGO_URL }],
   ],
   ```

Because the reporter auto-detects CI (via `CI` / `GITHUB_RUN_ID` /
`GITHUB_RUN_NUMBER`), it publishes on GitHub Actions with no `enabled` flag, and
stays a no-op on developer machines where the secret is absent.

## Configuration

| Option               | Env var                 | Default            | Notes |
| -------------------- | ----------------------- | ------------------ | ----- |
| `mongoUrl`            | `MONGO_URL`             | —                  | Required to publish. If missing, the reporter is a no-op. |
| `dbName`              | `MONGO_DB_NAME`         | `playwright_tests` | |
| `collectionName`     | `MONGO_COLLECTION`      | `test_results`     | |
| `cycleName`          | `CYCLE_NAME`            | auto-generated     | Groups a run's documents together. |
| `enabled`            | —                       | auto (CI-only)     | When unset, publishing happens only in CI. Set `true`/`false` to force. |
| `reportBaseUrl`      | `REPORT_BASE_URL`       | S3 site URL        | Base for public trace URLs, and the `{base}` slot of `htmlReportUrlTemplate`. |
| `traceReportBaseUrl` | `TRACE_REPORT_BASE_URL` | —                 | Deprecated alias for `reportBaseUrl` (still honoured). |
| `htmlReportUrl`      | `HTML_REPORT_URL`       | —                  | Explicit URL of this run's HTML report. Highest priority. |
| `htmlReportUrlTemplate` | `HTML_REPORT_URL_TEMPLATE` | —            | Template expanded per run — see below. |

### HTML report link

The [report viewer](../../pw/monogReportViewer) shows an "HTML Report" link on
every run. Give it a URL from here and it uses that verbatim; otherwise the
viewer falls back to its own Settings-tab / build-time template.

```ts
// A) you already know the exact URL the CI job uploaded to
["pw-mongo-reporter", { htmlReportUrl: process.env.HTML_REPORT_URL }]

// B) let the reporter build it per run
["pw-mongo-reporter", {
  htmlReportUrlTemplate: "{base}/{env}/{workflow}/{runNumber}/",
  reportBaseUrl: "https://my-bucket.s3-website-us-west-1.amazonaws.com",
}]
```

```yaml
# or entirely via env in the workflow
env:
  HTML_REPORT_URL: https://my-bucket.s3.amazonaws.com/${{ github.workflow }}/${{ github.run_number }}/
```

Template placeholders: `{base}` `{env}` `{workflow}` `{runNumber}` `{runId}`
`{branch}` `{commitSha}` `{cycleName}`. If any referenced placeholder has no
value at runtime the URL is dropped (nothing is stored) rather than written
half-formed.

### CI detection

By default the reporter only publishes when it detects CI, via any of `CI`,
`GITHUB_RUN_ID`, or `GITHUB_RUN_NUMBER`. Pass `{ enabled: true }` to publish from
a local run.

### Run metadata

These GitHub Actions variables are captured automatically when present:
`GITHUB_WORKFLOW`, `GITHUB_RUN_NUMBER`, `GITHUB_RUN_ID`, `GITHUB_REF_NAME` /
`GITHUB_HEAD_REF`, `GITHUB_SHA`, `GITHUB_PR_NUMBER`.

### Environment snapshot

`ENV` and `BASE_URL` are always stored. These are stored when set: `ORG_ID`,
`ORG_NAME`, `APP_ID`, `ORG_ID_PROFILE_APP`, `LOCALIZATION_INPUT_DATE_FORMAT`,
`LOCALIZATION_TIME_FORMAT`.

## Test annotations

The reporter reads a few annotation types off each test:

```ts
// Record an entity your test created (JSON string, one per annotation)
test.info().annotations.push({
  type: "entity-created",
  description: JSON.stringify({ entityType: "booking", entityId: "bk_123" }),
});

// Extra tags (also picked up from test.tags and @tags in the title)
test.info().annotations.push({ type: "tag", description: "@regression" });
```

## What gets stored

One document per test attempt, including: status, failure classification
(`assertion` / `timeout` / `locator` / `navigation` / `auth` / `network` /
`unknown`), normalized error message, top stack frame, structured assertion
details, trace file path/URL, HTML report URL, tags, created entities, timing,
retry number and run/environment metadata. See `TestDocument` in the type
definitions for the full shape.

## Failure modes

The reporter never fails a test run. A missing `MONGO_URL`, a connection error,
or an insert error is logged and skipped; tests continue.

## Development

```bash
npm install
npm run build      # emits dist/ (CJS + .d.ts)
npm run typecheck
```
