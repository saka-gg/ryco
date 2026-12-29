import type { SourceControlChangeRequestDetail } from "@ryco/contracts";
import { LARGE_FILE_CHANGED_LINES } from "@ryco/client-runtime/state/pull-request-review";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";
import {
  buildNativeReviewGuide,
  currentGuideRevision,
  guideAnchorParams,
  nativeGuideMatches,
} from "./pullRequestGuideModel";
import {
  firstVisibleDiffChange,
  parsePullRequestDiffRows,
  splitPullRequestPatch,
  PULL_REQUEST_DIFF_EXCERPT_ROWS,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";
import { reviewAnchor } from "@ryco/mobile-core/features/pullRequests/model/reviewPositionModel";

const data = {
  provider: "github",
  number: 3,
  title: "Release",
  state: "open",
  url: "https://github.com/acme/app/pull/3",
  updatedAt: Option.none(),
  headRefName: "feature",
  baseRefName: "main",
  headSha: "abc1234",
  baseSha: "aaa1111",
  body: "",
  comments: [],
  truncated: false,
  commits: [{ oid: "feed123", shortOid: "feed123", messageHeadline: "Change behavior" }],
} satisfies SourceControlChangeRequestDetail;
const detail = {
  data,
  error: null,
  savedAt: null,
  isCurrent: true,
  isFetching: false,
  fromCurrentSession: true,
};
const diff = { status: "ready", current: true, error: null } as const;
const request = { number: data.number, detail, diff, commit: undefined, commitDiffs: true };
const revision = { head: "abc1234", base: "aaa1111", target: "main", commit: null };
const patch = [
  "diff --git a/src/session.ts b/src/session.ts",
  "--- a/src/session.ts",
  "+++ b/src/session.ts",
  "@@ -15,3 +28,3 @@ function login",
  " same",
  " context",
  "-prior line",
  "+next line",
  "diff --git a/test/login.ts b/test/login.ts",
  "--- /dev/null",
  "+++ b/test/login.ts",
  "@@ -0,0 +1 @@",
  "+first test",
  "diff --git a/icon.png b/icon.png",
  "Binary files a/icon.png and b/icon.png differ",
  "diff --git a/old.ts b/new.ts",
  "similarity index 100%",
  "rename from old.ts",
  "rename to new.ts",
].join("\n");

describe("native review guide", () => {
  it("binds links to the current PR head and only offers a permitted commit in its detail", () => {
    expect(currentGuideRevision(request)).toEqual(revision);
    expect(currentGuideRevision({ ...request, commit: "feed123" })).toEqual({
      ...revision,
      commit: "feed123",
    });
    for (const change of [
      { number: 4 },
      { commit: "deadbee" },
      { commit: "feed123", commitDiffs: false },
      { diff: { ...diff, current: false } },
      { diff: { ...diff, error: "Unavailable" } },
      { detail: { ...detail, isCurrent: false } },
      { detail: { ...detail, savedAt: 150 } },
      { detail: { ...detail, fromCurrentSession: false } },
      { detail: { ...detail, isFetching: true } },
      { detail: { ...detail, data: { ...data, headSha: "" } } },
    ])
      expect(currentGuideRevision({ ...request, ...change })).toBeNull();
  });
  it("opens real old and new sides while binary files and pure renames stay file-only", () => {
    const files = splitPullRequestPatch(patch);
    const guide = buildNativeReviewGuide(revision, files);
    const left = guide.sections.get("sensitive")![0]!;
    const right = guide.sections.get("tests")![0]!;
    expect(left).toMatchObject({ path: "src/session.ts", line: 17, side: "left" });
    expect(reviewAnchor(guideAnchorParams(left))).toEqual({ line: 17, side: "left" });
    expect(right).toMatchObject({ path: "test/login.ts", line: 1, side: "right" });
    expect(reviewAnchor(guideAnchorParams(right))).toEqual({ line: 1, side: "right" });
    const metadata = guide.sections.get("mechanical")!;
    expect(metadata.map((file) => file.path).toSorted()).toEqual(["icon.png", "new.ts"]);
    expect(metadata.map(guideAnchorParams)).toEqual([{}, {}]);
    for (const file of files) {
      expect(firstVisibleDiffChange(file)).toEqual(
        parsePullRequestDiffRows(file.patch).rows.find(
          (row) => row.kind === "addition" || row.kind === "deletion",
        ) ?? null,
      );
    }
    expect(nativeGuideMatches(guide, revision, files)).toBe(true);
    expect(
      nativeGuideMatches(
        guide,
        revision,
        splitPullRequestPatch(patch.replace("prior line", "other line")),
      ),
    ).toBe(false);
    expect(nativeGuideMatches(guide, { ...revision, target: "release" }, files)).toBe(false);
    expect(nativeGuideMatches(guide, { ...revision, commit: "feed123" }, files)).toBe(false);
    expect(JSON.stringify([...guide.sections])).not.toContain("prior line");
  });
  it("never promises a line beyond the large file excerpt", () => {
    const header = "diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n";
    const tail = "+new\n".repeat(LARGE_FILE_CHANGED_LINES + 1);
    const file = (context: number) =>
      splitPullRequestPatch(header + " same\n".repeat(context) + tail)[0]!;
    expect(firstVisibleDiffChange(file(PULL_REQUEST_DIFF_EXCERPT_ROWS - 1))).toBeNull();
    expect(firstVisibleDiffChange(file(PULL_REQUEST_DIFF_EXCERPT_ROWS - 2))).toMatchObject({
      kind: "addition",
      newLine: PULL_REQUEST_DIFF_EXCERPT_ROWS - 1,
    });
  });
});
