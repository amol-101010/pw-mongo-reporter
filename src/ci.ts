import { execFileSync } from "node:child_process";
import type { RunMetadata } from "./schema";

function git(args: string[]): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", ...args], {
      timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    }).trim() || undefined;
  } catch { return undefined; }
}

function providerMetadata(e: NodeJS.ProcessEnv): RunMetadata {
  if (e.GITHUB_ACTIONS) return {
    ci: true, provider: "github", workflow: e.GITHUB_WORKFLOW, runNumber: e.GITHUB_RUN_NUMBER,
    runId: e.GITHUB_RUN_ID, branch: e.GITHUB_HEAD_REF || e.GITHUB_REF_NAME, commitSha: e.GITHUB_SHA,
    pullRequestNumber: e.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1], triggeredBy: e.GITHUB_ACTOR,
    runUrl: e.GITHUB_REPOSITORY && e.GITHUB_RUN_ID
      ? (e.GITHUB_SERVER_URL || "https://github.com") + "/" + e.GITHUB_REPOSITORY + "/actions/runs/" + e.GITHUB_RUN_ID
      : undefined,
  };
  if (e.GITLAB_CI) return {
    ci: true, provider: "gitlab", workflow: e.CI_PROJECT_NAME, runNumber: e.CI_PIPELINE_IID,
    runId: e.CI_PIPELINE_ID, branch: e.CI_COMMIT_REF_NAME, commitSha: e.CI_COMMIT_SHA,
    pullRequestNumber: e.CI_MERGE_REQUEST_IID, triggeredBy: e.GITLAB_USER_LOGIN, runUrl: e.CI_PIPELINE_URL,
  };
  if (e.JENKINS_URL) return {
    ci: true, provider: "jenkins", workflow: e.JOB_NAME, runNumber: e.BUILD_NUMBER,
    runId: e.BUILD_ID, branch: e.BRANCH_NAME || e.GIT_BRANCH, commitSha: e.GIT_COMMIT,
    pullRequestNumber: e.CHANGE_ID, triggeredBy: e.BUILD_USER_ID, runUrl: e.BUILD_URL,
  };
  if (e.TF_BUILD) return {
    ci: true, provider: "azure", workflow: e.BUILD_DEFINITIONNAME, runNumber: e.BUILD_BUILDNUMBER,
    runId: e.BUILD_BUILDID, branch: e.BUILD_SOURCEBRANCHNAME, commitSha: e.BUILD_SOURCEVERSION,
    pullRequestNumber: e.SYSTEM_PULLREQUEST_PULLREQUESTNUMBER, triggeredBy: e.BUILD_REQUESTEDFOR,
  };
  if (e.CIRCLECI) return {
    ci: true, provider: "circleci", workflow: e.CIRCLE_JOB, runNumber: e.CIRCLE_BUILD_NUM,
    runId: e.CIRCLE_WORKFLOW_ID, branch: e.CIRCLE_BRANCH, commitSha: e.CIRCLE_SHA1,
    pullRequestNumber: e.CIRCLE_PULL_REQUEST?.match(/\/(\d+)\/?$/)?.[1], triggeredBy: e.CIRCLE_USERNAME,
    runUrl: e.CIRCLE_BUILD_URL,
  };
  if (e.BUILDKITE) return {
    ci: true, provider: "buildkite", workflow: e.BUILDKITE_PIPELINE_NAME, runNumber: e.BUILDKITE_BUILD_NUMBER,
    runId: e.BUILDKITE_BUILD_ID, branch: e.BUILDKITE_BRANCH, commitSha: e.BUILDKITE_COMMIT,
    pullRequestNumber: e.BUILDKITE_PULL_REQUEST === "false" ? undefined : e.BUILDKITE_PULL_REQUEST,
    triggeredBy: e.BUILDKITE_BUILD_CREATOR, runUrl: e.BUILDKITE_BUILD_URL,
  };
  // Any other pipeline that sets CI (1.x treated it as CI too): no provider, run id or workflow to report.
  if (e.CI && !/^(?:false|0)$/i.test(e.CI)) return { ci: true, branch: git(["--abbrev-ref", "HEAD"]), commitSha: git(["HEAD"]) };
  return { ci: false, provider: "local", workflow: "Local CLI Run", branch: git(["--abbrev-ref", "HEAD"]), commitSha: git(["HEAD"]) };
}

export function detectRunMetadata(env: NodeJS.ProcessEnv = process.env): RunMetadata {
  const metadata = providerMetadata(env);
  // Not tied to a CI provider: any pipeline can export the version or build under test.
  // Jenkins already uses BUILD_ID for the run id, so it is not a version there.
  metadata.appVersion = env.APP_VERSION || (env.JENKINS_URL ? undefined : env.BUILD_ID);
  const fields = ["workflow", "runNumber", "runId", "branch", "commitSha", "pullRequestNumber", "triggeredBy", "runUrl", "appVersion"] as const;
  for (const field of fields) {
    const suffix = field.replace(/([A-Z])/g, "_$1").toUpperCase();
    const value = env["RUN_METADATA_" + suffix]?.trim() || metadata[field]?.trim();
    if (value) metadata[field] = value;
    else delete metadata[field];
  }
  const provider = env.RUN_METADATA_PROVIDER?.toLowerCase();
  if (provider === "github" || provider === "gitlab" || provider === "jenkins" || provider === "azure" ||
      provider === "circleci" || provider === "buildkite" || provider === "local") metadata.provider = provider;
  if (env.RUN_METADATA_CI) metadata.ci = env.RUN_METADATA_CI.toLowerCase() === "true";
  return metadata;
}
