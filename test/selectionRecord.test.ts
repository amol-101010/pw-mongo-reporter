import { describe, expect, it } from "vitest";
import { cliValues, recordSelection } from "../src/selectionRecord";

type Parts = Parameters<typeof recordSelection>;
const project = (title: string, tests: number) => ({ type: "project", title, allTests: () => new Array(tests).fill(0) });
const suite = {
  suites: [project("chromium", 3), project("webkit", 2), project("empty", 0)],
  allTests: () => new Array(5).fill(0),
} as unknown as Parts[1];
const baseConfig = { grep: /.*/, grepInvert: null, shard: null } as unknown as Parts[0];

describe("recordSelection", () => {
  it("records projects that have tests and the planned test count", () => {
    expect(recordSelection(baseConfig, suite, [])).toEqual({ grep: [], grepInvert: [], projects: ["chromium", "webkit"], plannedTests: 5 });
  });

  it("reads CLI grep patterns Playwright does not copy into config.grep", () => {
    const argv = ["node", "cli.js", "test", "--grep", "@smoke", "-g", "/@checkout/i", "--grep-invert=@wip", "--project=chromium"];
    const selection = recordSelection(baseConfig, suite, argv);
    expect(selection.grep).toEqual([
      { kind: "regex", source: "@smoke", flags: "gi" },
      { kind: "regex", source: "@checkout", flags: "i" },
    ]);
    expect(selection.grepInvert).toEqual([{ kind: "regex", source: "@wip", flags: "gi" }]);
  });

  it("adds non-default config patterns once and skips the neutral ones written by pw-mongo run", () => {
    const config = { grep: [/@smoke/, /.*/], grepInvert: /(?!)/, shard: null } as unknown as Parts[0];
    expect(recordSelection(config, suite, ["--grep", "@smoke"]).grep).toEqual([{ kind: "regex", source: "@smoke", flags: "gi" }]);
    const configured = { grep: /@nightly/, grepInvert: /@slow/g, shard: null } as unknown as Parts[0];
    const selection = recordSelection(configured, suite, []);
    expect(selection.grep).toEqual([{ kind: "regex", source: "@nightly", flags: "" }]);
    expect(selection.grepInvert).toEqual([{ kind: "regex", source: "@slow", flags: "g" }]);
  });

  it("records the shard and nothing else about the environment", () => {
    const config = { ...baseConfig, shard: { current: 2, total: 4 } } as Parts[0];
    const selection = recordSelection(config, suite, ["--reporter=list", "--output", "/abs/out"]);
    expect(selection.shard).toEqual({ current: 2, total: 4 });
    expect(JSON.stringify(selection)).not.toContain("/abs/out");
  });

  it("falls back to config.argv", () => {
    const config = { ...baseConfig, argv: ["node", "cli", "test", "--grep", "@a"] } as Parts[0];
    expect(recordSelection(config, suite).grep[0].source).toBe("@a");
  });
});

describe("cliValues", () => {
  it("handles space and equals forms and ignores flags without a value", () => {
    expect(cliValues(["--grep", "a", "--grep=b", "-g", "c", "--grep"], ["--grep", "-g"])).toEqual(["a", "b", "c"]);
  });
});
