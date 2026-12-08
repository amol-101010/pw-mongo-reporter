import { describe, expect, it } from "vitest";
import { safeRepositoryUrl } from "../src/execution";

describe("execution repository metadata", () => {
  it("strips credentials, query parameters and fragments from repository URLs", () => {
    expect(safeRepositoryUrl("https://user:secret@example.com/team/repo.git?token=abc#key")).toBe("https://example.com/team/repo.git");
  });
  it("normalizes Git SSH remotes and ignores local or unexpected schemes", () => {
    expect(safeRepositoryUrl("git@example.com:team/repo.git")).toBe("ssh://example.com/team/repo.git");
    expect(safeRepositoryUrl("file:///tmp/repo")).toBeUndefined();
    expect(safeRepositoryUrl("arbitrary secret value")).toBeUndefined();
  });
});
