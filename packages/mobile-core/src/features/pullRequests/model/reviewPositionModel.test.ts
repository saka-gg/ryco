import type { SourceControlChangeRequestDetail } from "@ryco/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";

import { parsePullRequestDiffRows } from "./pullRequestDiffModel.ts";
import { interleavePullRequestFileComments } from "./pullRequestFileReviewModel.ts";
import {
  reviewAnchor,
  locateReviewAnchor,
  reviewFilePositionBlock,
  reviewPositionBlock,
  reviewParamsForDetail,
  reviewTab,
} from "./reviewPositionModel.ts";

const data = {
  provider: "github",
  title: "A change",
  url: "https://github.com/acme/app/pull/12",
  headRefName: "feature",
  state: "open",
  updatedAt: Option.none(),
  body: "",
  comments: [],
  truncated: false,
  number: 12,
  headSha: "abc1234",
  baseRefName: "main",
  baseSha: "1234def",
  commits: [{ oid: "feed123", shortOid: "feed123", messageHeadline: "Fix a bug" }],
} satisfies SourceControlChangeRequestDetail;
const params = {
  ...reviewParamsForDetail(data),
  tab: "files",
  commit: "feed123",
  line: "2",
  side: "left",
};
const detail = { data, error: null, savedAt: null, isFetching: false, fromCurrentSession: true };
const request = { number: 12, params, detail, commitDiffs: true, fileRoute: true };

describe("receiving a review position", () => {
  it("shows unpinned routes normally but waits for a verified current detail before resolving a position", () => {
    expect(reviewPositionBlock(request)).toBeNull();
    const saved = { ...detail, savedAt: 10, fromCurrentSession: false, isFetching: true };
    expect(reviewPositionBlock({ ...request, params: {}, detail: saved })).toBeNull();
    expect(reviewPositionBlock({ ...request, detail: saved })).toBe("checking");
    expect(
      reviewPositionBlock({ ...request, detail: { ...saved, error: new Error("Offline") } }),
    ).toBe("unverified");
    expect(
      reviewPositionBlock({ ...request, detail: { ...detail, fromCurrentSession: false } }),
    ).toBe("unverified");
    expect(reviewPositionBlock({ ...request, detail: { ...detail, data: null } })).toBe(
      "unverified",
    );
    expect(
      reviewPositionBlock({
        ...request,
        detail: { ...detail, data: { ...data, headSha: undefined } },
      }),
    ).toBe("unverified");
    expect(reviewPositionBlock({ ...request, commitDiffs: false })).toBe("commit");
    expect(reviewPositionBlock({ ...request, params: { ...params, commit: "feed124" } })).toBe(
      "commit",
    );
  });
  it("never applies the same path or anchor on another PR, branch, head or base revision", () => {
    for (const patch of [
      { number: 13 },
      { headSha: "abc1235" },
      { baseSha: "1234def0" },
      { baseRefName: "release" },
    ]) {
      expect(
        reviewPositionBlock({ ...request, detail: { ...detail, data: { ...data, ...patch } } }),
      ).toBe("changed");
    }
    for (const tab of ["conversation", "checks", "files", "commits"]) {
      expect(reviewTab(tab)).toBe(tab);
      expect(
        reviewPositionBlock({
          ...request,
          fileRoute: false,
          params: { ...reviewParamsForDetail(data), tab },
        }),
      ).toBeNull();
    }
  });
  it("rejects malformed, unpinned or ambiguous positions", () => {
    for (const patch of [
      { line: "1e2" },
      { line: "0" },
      { line: "-1" },
      { line: "99999999999999999" },
      { side: "up" },
      { reviewHead: undefined },
      { tab: "commits" },
      { reviewBase: ["1234def", "1234def"] },
    ]) {
      expect(reviewPositionBlock({ ...request, params: { ...params, ...patch } })).toBe("invalid");
    }
    expect(reviewPositionBlock({ ...request, fileRoute: false })).toBe("invalid");
  });
  it("resolves exact old and new lines in a list containing device-local comment cards", () => {
    const rows = parsePullRequestDiffRows("@@ -1,2 +1,2 @@\n unchanged\n-old\n+new").rows;
    const items = interleavePullRequestFileComments({
      rows,
      path: "file.ts",
      headSha: "abc1234",
      threads: [],
      drafts: [
        {
          id: "draft",
          line: 1,
          body: "draft",
          side: "right",
          path: "file.ts",
          headSha: "abc1234",
          subjectType: "line",
          createdAt: 0,
        },
      ],
    });
    expect(locateReviewAnchor(rows, items, reviewAnchor(params))).toEqual({
      rowIndex: 2,
      itemIndex: 3,
    });
    expect(locateReviewAnchor(rows, items, reviewAnchor({ ...params, side: "right" }))).toEqual({
      rowIndex: 3,
      itemIndex: 4,
    });
    expect(locateReviewAnchor(rows, items, reviewAnchor({ ...params, line: "3" }))).toBeNull();
    const file = {
      block: null,
      pinned: true,
      supported: true,
      current: true,
      status: "ready" as const,
      hasFile: true,
      missingAnchor: false,
    };
    expect(reviewFilePositionBlock(file)).toBeNull();
    expect(reviewFilePositionBlock({ ...file, current: false })).toBe("unverified");
    expect(reviewFilePositionBlock({ ...file, hasFile: false })).toBe("file");
    expect(reviewFilePositionBlock({ ...file, missingAnchor: true })).toBe("line");
    expect(reviewFilePositionBlock({ ...file, status: "loading" })).toBe("checking");
    expect(reviewFilePositionBlock({ ...file, status: "oversized" })).toBe("unverified");
  });
});
