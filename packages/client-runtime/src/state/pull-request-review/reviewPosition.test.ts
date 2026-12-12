import { describe, expect, it } from "vite-plus/test";
import {
  buildNativeReviewLink,
  buildWebReviewLink,
  reviewRevisionStatus,
  type ReviewPosition,
} from "./reviewPosition.ts";

const position = {
  environmentId: "workstation:2",
  projectId: "client ui",
  number: 44,
  tab: "files",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  baseRefName: "release/1",
  commit: "d".repeat(40),
  file: "app/über #1 & a?.ts",
  line: 42,
  side: "left",
} as const satisfies ReviewPosition;
const expected = {
  reviewHead: position.headSha,
  reviewBase: position.baseSha,
  reviewTarget: position.baseRefName,
};

describe("portable review locations", () => {
  it("uses an authorized project identity and a clean, allowlisted set of location fields", () => {
    const link = buildWebReviewLink(
      { ...position, draft: "unsent", cwd: "/private" } as ReviewPosition,
      "https://hub.example.org/pair?token=private#proof",
    );
    expect(link).toBeTruthy();
    const url = new URL(link!);
    expect(url.pathname).toBe("/pull-requests");
    expect(url.hash).toBe("");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      env: position.environmentId,
      project: position.projectId,
      pr: "44",
      tab: "files",
      ...expected,
      commit: position.commit,
      file: position.file,
      line: "42",
      side: "left",
    });
  });
  it("encodes each segment of a native file route independently", () => {
    const url = new URL(buildNativeReviewLink(position)!);
    expect(url.protocol).toBe("ryco:");
    expect(url.host).toBe("projects");
    expect(url.pathname).toBe(
      "/workstation%3A2/client%20ui/pull-requests/44/files/app/%C3%BCber%20%231%20%26%20a%3F.ts",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tab: "files",
      ...expected,
      line: "42",
      side: "left",
      commit: position.commit,
    });
  });
  it("drops the last visited file when sharing a different tab", () => {
    const url = new URL(buildNativeReviewLink({ ...position, tab: "checks" })!);
    expect(url.pathname).toMatch(/pull-requests\/44$/u);
    expect(Object.fromEntries(url.searchParams)).toEqual({ tab: "checks", ...expected });
  });
  it.each([
    "http://hub.example.org",
    "https://127.1",
    "https://[::1]",
    "https://team.localhost",
    "https://user@site.org",
    "file:///dir",
    "invalid",
  ])("will not send another device to %s", (source) => {
    expect(buildWebReviewLink(position, source)).toBeNull();
  });
  it.each([
    { file: "a/../secret" },
    { file: "/a" },
    { file: "a//b" },
    { projectId: "." },
    { number: 0 },
    { headSha: "broken" },
    { line: -1 },
  ])("rejects ambiguous positions %o", (bad) => {
    expect(buildNativeReviewLink({ ...position, ...bad })).toBeNull();
    expect(buildWebReviewLink({ ...position, ...bad }, "https://example.org")).toBeNull();
  });
  it("never treats an unknown or different comparison as verified", () => {
    expect(reviewRevisionStatus({}, null)).toBe("none");
    expect(reviewRevisionStatus(expected, null)).toBe("pending");
    expect(reviewRevisionStatus(expected, position)).toBe("current");
    expect(reviewRevisionStatus(expected, { ...position, headSha: "e".repeat(40) })).toBe(
      "changed",
    );
    expect(reviewRevisionStatus(expected, { ...position, baseSha: "e".repeat(40) })).toBe(
      "changed",
    );
    expect(reviewRevisionStatus(expected, { ...position, baseRefName: "other" })).toBe("changed");
    expect(reviewRevisionStatus(expected, { headSha: position.headSha })).toBe("changed");
    expect(reviewRevisionStatus({ reviewBase: position.baseSha }, position)).toBe("changed");
  });
});
