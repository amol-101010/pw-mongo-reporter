import { describe, expect, it } from "vitest";
import { parseSelectionArgs, selectionConfigSource } from "../src/selection";

const options = {
  config: "/repo/playwright.config.ts", spec: "tests/one.spec.ts", project: "chromium",
  grep: "@feature:booking", grepInvert: "@wip", list: true,
};
function overlay(original: unknown, selection = options) {
  const source = selectionConfigSource(selection)
    .replace(/^import original from .*;\n/, "")
    .replace("export default", "return");
  return new Function("original", source)(original);
}

describe("execution selection config", () => {
  it("overrides primary project filters and preserves setup filters, teardown and fixtures", () => {
    const setupGrep = /setup/;
    const storageState = "account.json";
    const result = overlay({
      grep: /inherited/, grepInvert: /disabled/,
      projects: [
        { name: "setup", dependencies: [], teardown: "cleanup", grep: setupGrep },
        { name: "cleanup", dependencies: [] },
        { name: "chromium", dependencies: ["setup"], grep: /other/, grepInvert: /booking/, use: { storageState } },
      ],
    });
    expect(result.projects[2].grep.test("@feature:booking")).toBe(true);
    expect(result.projects[2].grepInvert.test("@wip")).toBe(true);
    expect(result.projects[2].use.storageState).toBe(storageState);
    expect(result.projects[2].dependencies).toEqual(["setup"]);
    expect(result.projects[0].grep).toBe(setupGrep);
    expect(result.projects[0].teardown).toBe("cleanup");
    expect(result.projects[1].grep.source).toBe("inherited");
    expect(result.projects[1].grepInvert.source).toBe("disabled");
  });
  it("preserves dependency projects when all primary projects are selected", () => {
    const result = overlay({ projects: [
      { name: "setup", grep: /prepare/ }, { name: "browser", dependencies: ["setup"] },
    ] }, { ...options, project: "" });
    expect(result.projects[0].grep.source).toBe("prepare");
    expect(result.projects[1].grep.source).toBe("@feature:booking");
    expect(overlay({ testDir: "tests" }).testDir).toBe("tests");
  });
  it("rejects wildcard project names and invalid regex before running Playwright", () => {
    expect(() => parseSelectionArgs(["--config", "pw.ts", "--project", "chrom*"])).toThrow(/literal project/);
    expect(() => parseSelectionArgs(["--config", "pw.ts", "--grep", "["])).toThrow(/regular expression/);
    expect(() => parseSelectionArgs(["--config", "pw.ts", "--unexpected"])).toThrow(/Usage/);
  });
});
