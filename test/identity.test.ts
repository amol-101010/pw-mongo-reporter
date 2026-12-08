import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDimensions, plainAnnotations, relativePath, suiteName, titleTags } from "../src/identity";

describe("identity helpers", () => {
  it("strips @ from tags and reads title tags, including name:value tags", () => {
    expect(titleTags(["@smoke", "feature:x"], "Pay @critical @role:buyer", true)).toEqual(["smoke", "feature:x", "critical", "role:buyer"]);
    expect(titleTags(["@smoke"], "Pay @critical", false)).toEqual(["smoke"]);
    expect(titleTags(["@a", "a"], "x @a", true)).toEqual(["a"]);
  });

  it("does not treat an email address as a tag", () => {
    expect(titleTags([], "sends mail to bob@example.com", true)).toEqual([]);
  });

  it("builds dimensions, first value wins, and omits the object when empty", () => {
    expect(parseDimensions(["feature:checkout", "feature:billing", "role:buyer", "app:store", "type:smoke", "critical"])).toEqual({
      feature: "checkout", role: "buyer", app: "store", testType: "smoke",
    });
    expect(parseDimensions(["critical", "feature:"])).toBeUndefined();
  });

  it("returns POSIX paths and strips spec extensions for the suite name", () => {
    const dir = path.resolve("repo", "tests");
    const file = path.join(dir, "auth", "login.spec.ts");
    expect(relativePath(dir, file)).toBe("auth/login.spec.ts");
    expect(suiteName(dir, file)).toBe("auth/login");
    expect(suiteName(dir, path.join(dir, "a.test.mjs"))).toBe("a");
    expect(suiteName(dir, path.join(dir, "plain.ts"))).toBe("plain");
  });

  it("drops annotation locations and duplicates", () => {
    const withLocation = [
      { type: "skip", location: { file: "x", line: 1, column: 1 } },
      { type: "owner", description: "team" },
      { type: "owner", description: "team" },
    ];
    expect(plainAnnotations(withLocation)).toEqual([{ type: "skip" }, { type: "owner", description: "team" }]);
  });
});
