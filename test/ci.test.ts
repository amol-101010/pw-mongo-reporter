import { expect, it, vi } from "vitest";
import { detectRunMetadata } from "../src/ci";
import type { RunMetadata } from "../src/schema";

vi.mock("node:child_process", () => ({
  execFileSync: (_cmd: string, args: string[]) => args.includes("--abbrev-ref") ? "feature\n" : "abcdef\n",
}));

const fields = { ci: true, workflow: "qa", runNumber: "42", runId: "123", branch: "feature", commitSha: "abcdef", pullRequestNumber: "7" };
const cases: [string, NodeJS.ProcessEnv, Partial<RunMetadata>][] = [
  ["github", { GITHUB_ACTIONS: "true", GITHUB_WORKFLOW: "qa", GITHUB_RUN_NUMBER: "42", GITHUB_RUN_ID: "123",
    GITHUB_HEAD_REF: "feature", GITHUB_REF_NAME: "main", GITHUB_SHA: "abcdef", GITHUB_REF: "refs/pull/7/merge",
    GITHUB_ACTOR: "lee", GITHUB_SERVER_URL: "https://ci.local", GITHUB_REPOSITORY: "org/repo" },
    { ...fields, triggeredBy: "lee", runUrl: "https://ci.local/org/repo/actions/runs/123" }],
  ["gitlab", { GITLAB_CI: "1", CI_PROJECT_NAME: "qa", CI_PIPELINE_IID: "42", CI_PIPELINE_ID: "123",
    CI_COMMIT_REF_NAME: "feature", CI_COMMIT_SHA: "abcdef", CI_MERGE_REQUEST_IID: "7", CI_PIPELINE_URL: "url" },
    { ...fields, runUrl: "url" }],
  ["jenkins", { JENKINS_URL: "url", JOB_NAME: "qa", BUILD_NUMBER: "42", BUILD_ID: "123",
    GIT_BRANCH: "feature", GIT_COMMIT: "abcdef", CHANGE_ID: "7", BUILD_URL: "url" }, { ...fields, runUrl: "url" }],
  ["azure", { TF_BUILD: "true", BUILD_DEFINITIONNAME: "qa", BUILD_BUILDNUMBER: "42", BUILD_BUILDID: "123",
    BUILD_SOURCEBRANCHNAME: "feature", BUILD_SOURCEVERSION: "abcdef", SYSTEM_PULLREQUEST_PULLREQUESTNUMBER: "7" }, fields],
  ["circleci", { CIRCLECI: "true", CIRCLE_JOB: "qa", CIRCLE_BUILD_NUM: "42", CIRCLE_WORKFLOW_ID: "123",
    CIRCLE_BRANCH: "feature", CIRCLE_SHA1: "abcdef", CIRCLE_PULL_REQUEST: "http://ci.local/pull/7", CIRCLE_BUILD_URL: "url" },
    { ...fields, runUrl: "url" }],
  ["buildkite", { BUILDKITE: "true", BUILDKITE_PIPELINE_NAME: "qa", BUILDKITE_BUILD_NUMBER: "42", BUILDKITE_BUILD_ID: "123",
    BUILDKITE_BRANCH: "feature", BUILDKITE_COMMIT: "abcdef", BUILDKITE_PULL_REQUEST: "7", BUILDKITE_BUILD_URL: "url" },
    { ...fields, runUrl: "url" }],
  ["local", {}, { ci: false, workflow: "Local CLI Run", branch: "feature", commitSha: "abcdef" }],
];

it.each(cases)("maps %s metadata", (provider, env, expected) => {
  expect(detectRunMetadata(env)).toEqual({ provider, ...expected });
});

it("applies explicit metadata overrides and omits empty detected fields", () => {
  expect(detectRunMetadata({ BUILDKITE: "true", BUILDKITE_PULL_REQUEST: "false", BUILDKITE_BRANCH: "",
    RUN_METADATA_WORKFLOW: "nightly", RUN_METADATA_RUN_NUMBER: "9" })).toEqual({
    ci: true, provider: "buildkite", workflow: "nightly", runNumber: "9",
  });
  expect(detectRunMetadata({ GITHUB_ACTIONS: "true", GITLAB_CI: "true" }).provider).toBe("github");
});
