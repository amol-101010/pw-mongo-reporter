import { describe, expect, it } from "vitest";
import { classifyFailure, normalizeErrorMessage, parseAssertDetails, stripAnsi, topStackFrame } from "../src/errors";
import type { FailureType, TestStatus } from "../src/schema";

describe("error classification", () => {
  const cases: [TestStatus, string, FailureType][] = [
    ["timedOut", "Unauthorized", "timeout"], ["failed", "Timeout 5000ms exceeded waiting for locator", "timeout"],
    ["failed", "401 response from fetch", "auth"], ["failed", "page.goto: net::ERR_CONNECTION_RESET", "network"],
    ["failed", "503 response", "network"], ["failed", "page.goto: navigation interrupted", "navigation"],
    ["failed", "expect(locator.first()).toBeVisible() strict mode violation", "locator"],
    ["interrupted", "AssertionError: unexpected", "assertion"], ["failed", "other", "unknown"],
    ["passed", "Timeout 100ms exceeded", "unknown"], ["skipped", "Forbidden", "unknown"],
  ];
  it.each(cases)("%s %s → %s", (status, message, category) => {
    expect(classifyFailure(status, message)).toBe(category);
  });
});

it("normalizes dynamic identifiers and keeps only the first two lines", () => {
  const input = '\x1b[31mTest\\u001b[39m 42: <div class="dynamic-1"> css-KJ_20 300ms 4s 5 seconds 20 milliseconds\n' +
    '2024-11-01 a1234567-89ab-cdef-0123-456789abcdef abcd1234 https://test.local/page?id=abcdef12&v=2\n' +
    'Call log: still waiting';
  const normalized = normalizeErrorMessage(input);
  expect(normalized).toBe('Test <number>: <div class="<classes>"> css-<hash> <number>ms <number>s <number> seconds ' +
    '<number> milliseconds <date> <uuid> <hex> https://test.local/page?<query>');
  expect(normalizeErrorMessage(normalized)).toBe(normalized);
  const capped = normalizeErrorMessage("x".repeat(499) + " next");
  expect(capped.length).toBeLessThanOrEqual(500);
  expect(normalizeErrorMessage(capped)).toBe(capped);
  expect(stripAnsi("\\u001b[22m\x1b[1;33mERR\x1b[0m")).toBe("ERR");
});

it("returns the first project stack frame and uses the declaration when none matches", () => {
  const frame = topStackFrame("Error\n    at fn (/app/node_modules/lib/x.js:1:8)\n" +
    "    at run (/app-other/tests/spec.ts:1:2)\n    at async testFn (/app/tests/login.spec.ts:34:12)", "/app");
  expect(frame).toBe("at tests/login.spec.ts:34:12");
  expect(topStackFrame("    at fn (C:\\code\\tests\\a.spec.ts:5:8)", "C:\\code")).toBe("at tests/a.spec.ts:5:8");
  expect(topStackFrame(undefined, "/app", { file: "a.ts", line: 1, column: 5 })).toBe("at a.ts:1:5");
});

it("reads typed expected/actual values and string matcher output", () => {
  expect(parseAssertDetails("expect(received).toBe(expected)\nExpected: 245.50\nReceived: false"))
    .toMatchObject({ operator: "toBe", expected: 245.5, actual: false });
  expect(parseAssertDetails('expect(locator).toHaveText(expected)\nExpected string: "Booked"\nReceived string: Pending'))
    .toMatchObject({ operator: "toHaveText", expected: "Booked", actual: "Pending" });
  expect(parseAssertDetails("Error: login failed")).toBeUndefined();
});
