import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import {
  oldestSavedAt,
  pullRequestFreshness,
  reviewedRevision,
  reviewedRevisionChange,
} from "./pullRequestFreshness.ts";

const detail: SourceControlChangeRequestDetail = {
  provider: "github",
  number: 7,
  title: "Feature",
  url: "https://github.com/acme/app/pull/7",
  headSha: "abc",
  baseRefName: "main",
  headRefName: "branch",
  state: "open",
  updatedAt: Option.none(),
  body: "",
  comments: [],
  truncated: false,
};
const activity: ChangeRequestActivity = {
  provider: "github",
  number: 7,
  headSha: "abc",
  viewer: {
    login: "alex",
    isAuthor: false,
    canUpdate: true,
    canMerge: true,
    canReview: true,
    canUpdateBranch: true,
    canEnableAutoMerge: false,
    canDisableAutoMerge: false,
  },
  timeline: [],
  timelineTruncated: false,
  reviewThreads: [],
  reviewThreadsTruncated: false,
  pendingReview: null,
};
const read = { isCurrent: true, isFetching: false, savedAt: null, error: null };
const input = {
  provider: "github",
  number: 7,
  detail: { ...read, data: detail },
  activity: { ...read, data: activity },
} as const;
describe("review freshness", () => {
  it("keeps each saved time until both live detail and viewer arrive", () => {
    expect(oldestSavedAt({ savedAt: null }, { savedAt: 50 }, { savedAt: 35 })).toBe(35);
    for (const field of ["detail", "activity"] as const) {
      const cached = { ...input, [field]: { ...input[field], savedAt: 30 } };
      expect(pullRequestFreshness(cached)).toMatchObject({ state: "checking", savedAt: 30 });
      expect(
        pullRequestFreshness({ ...input, [field]: { ...input[field], isFetching: true } }).state,
      ).toBe("checking");
      expect(
        pullRequestFreshness({ ...input, [field]: { ...input[field], isCurrent: false } }).state,
      ).toBe("checking");
      expect(
        pullRequestFreshness({
          ...cached,
          [field]: { ...cached[field], error: new Error("blocked") },
        }),
      ).toMatchObject({ state: "failed", savedAt: 30 });
    }
    expect(pullRequestFreshness(input)).toEqual({ state: "current", savedAt: null, message: null });
  });
  it("requires a matching provider, PR number, viewer and commit", () => {
    for (const patch of [{ viewer: null }, { headSha: null }]) {
      expect(
        pullRequestFreshness({ ...input, activity: { ...read, data: { ...activity, ...patch } } })
          .state,
      ).toBe("unverified");
    }
    for (const patch of [{ provider: "gitlab" }, { number: 9 }, { headSha: "new" }] as const) {
      expect(
        pullRequestFreshness({ ...input, activity: { ...read, data: { ...activity, ...patch } } })
          .state,
      ).toBe("mismatch");
    }
  });
  it("asks the reader to acknowledge retargeting, force pushes, account and repository switches", () => {
    const seen = reviewedRevision(detail, activity);
    expect(reviewedRevisionChange(seen, reviewedRevision(detail, activity))).toBeNull();
    for (const next of [
      reviewedRevision({ ...detail, baseRefName: "release" }, activity),
      reviewedRevision({ ...detail, baseSha: "0123bbb" }, activity),
      reviewedRevision({ ...detail, headSha: "new" }, activity),
      reviewedRevision({ ...detail, url: "https://github.com/acme/other/pull/7" }, activity),
      reviewedRevision(detail, {
        ...activity,
        viewer: activity.viewer && { ...activity.viewer, login: "bob" },
      }),
      reviewedRevision(detail, {
        ...activity,
        viewer: activity.viewer && { ...activity.viewer, id: "another-account" },
      }),
    ])
      expect(reviewedRevisionChange(seen, next)).not.toBeNull();
  });
});
