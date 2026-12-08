import path from "node:path";
import { fileURLToPath } from "node:url";
import { FAILED_STATUSES } from "./schema";
import type { AssertDetails, FailureType, TestLocation, TestStatus } from "./schema";

export function stripAnsi(value: string): string {
  return value.replace(/(?:\\u001b|\u001b)\[[0-9;]*[A-Za-z]/gi, "").replace(/\[\d+m/g, "");
}

const failurePatterns: ReadonlyArray<[FailureType, RegExp]> = [
  ["timeout", /Timeout \d+ms exceeded|Test timeout of/i],
  ["auth", /\b(401|403)\b|Unauthorized|Forbidden|OAuth|invalid token|session expired/i],
  ["network", /net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|socket hang up|\b5\d\d\b.*(status|response)/i],
  ["navigation", /page\.goto|NS_ERROR|navigation (failed|interrupted)/i],
  ["locator", /strict mode violation|locator\.|waiting for (locator|selector)|element is not (visible|attached|enabled)|resolved to \d+ elements/i],
  ["assertion", /expect\(|toBe|toEqual|toHave|toContain|toMatch|AssertionError/],
];

export function classifyFailure(status: TestStatus, message: string): FailureType {
  if (!FAILED_STATUSES.includes(status)) return "unknown";
  if (status === "timedOut") return "timeout";
  return failurePatterns.find(([, pattern]) => pattern.test(message))?.[0] ?? "unknown";
}

export function normalizeErrorMessage(message: string): string {
  return stripAnsi(message)
    .replace(/class=(["'])[^"']*\1/gi, 'class="<classes>"')
    .replace(/css-[\w-]+/g, "css-<hash>")
    .replace(/\b\d+(ms|s)\b/gi, (_, unit: string) => "<number>" + unit.toLowerCase())
    .replace(/\b\d+ (milliseconds|seconds)\b/gi, (_, unit: string) => "<number> " + unit.toLowerCase())
    .replace(/\b\d+\s*\*\s*waiting\b/gi, "<number> * waiting")
    .replace(/\b\d{2,4}-\d{2}-\d{2,4}\b/g, "<date>")
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, "<uuid>")
    .replace(/\b[\da-f]{8,}\b/gi, "<hex>")
    .replace(/(\bhttps?:\/\/[^\s?'"]+)\?[^\s'"]*/gi, "$1?<query>")
    .replace(/\b\d+\b/g, "<number>")
    .split(/\r?\n/, 2).join(" ")
    .replace(/\s+/g, " ").trim().slice(0, 500).trimEnd();
}

export function topStackFrame(stack: string | undefined, rootDir: string, fallback?: TestLocation): string | undefined {
  const paths = /^[a-z]:[\\/]|^\\\\/i.test(rootDir) ? path.win32 : path.posix;
  for (const line of (stack ?? "").split("\n")) {
    const match = /^\s*at (?:async )?(?:.*? \()?((?:file:\/\/|[a-z]:[\\/]|\/|\\\\).+):(\d+):(\d+)\)?\s*$/i.exec(line);
    if (!match) continue;
    let file = match[1];
    if (file.startsWith("file://")) {
      try {
        file = fileURLToPath(file);
        if (paths === path.win32) file = file.replace(/^\/(?=[a-z]:)/i, "");
      } catch { continue; }
    }
    const relative = paths.relative(rootDir, file).split(paths.sep).join("/");
    if (paths.isAbsolute(relative) || /^(?:\.\.(?:\/|$))/.test(relative) || relative.split("/").includes("node_modules")) continue;
    return "at " + relative + ":" + match[2] + ":" + match[3];
  }
  return fallback && "at " + fallback.file + ":" + fallback.line + ":" + fallback.column;
}

function parseValue(value: string): unknown {
  const raw = value.trim();
  try { return JSON.parse(raw); } catch { return raw; }
}

export function parseAssertDetails(message: string): AssertDetails | undefined {
  const clean = stripAnsi(message);
  const matcher = /expect\((?:received|locator|page)\)\.(\w+)\(expected\)/.exec(clean);
  const expected = /^Expected(?: string)?:[ \t]*(.*)$/im.exec(clean);
  const received = /^Received(?: string)?:[ \t]*(.*)$/im.exec(clean);
  if (!matcher || !expected || !received) return undefined;
  return { operator: matcher[1], expected: parseValue(expected[1]), actual: parseValue(received[1]), message: clean };
}
