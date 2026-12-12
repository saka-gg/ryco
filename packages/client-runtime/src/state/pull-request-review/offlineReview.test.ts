import { describe, expect, it } from "vite-plus/test";
import {
  createOfflineReview,
  decodeOfflineReview,
  decodeOfflineReviewIdentity,
  offlineReviewIdentity,
  offlineReviewKey,
  sameOfflineReview,
  OFFLINE_REVIEW_MAX_AGE_MS,
  OFFLINE_REVIEW_MAX_BYTES,
} from "./offlineReview.ts";
import { editReviewShelf, supersededOfflineReview } from "./offlineReviewShelf.ts";

const scope = { environmentId: "env:1", projectId: "project", cwd: "/acme/app", number: 44 };
const detail = {
  number: 44,
  provider: "github",
  url: "https://github.com/acme/app/pull/44",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  baseRefName: "main",
} as const;
const activity = {
  number: 44,
  provider: "github",
  viewer: { login: "alex" },
  headSha: detail.headSha,
} as const;
const identity = { ...scope, ...detail, viewer: activity.viewer.login };
const patch = "diff --git a/a b/a\n@@ -1 +1 @@\n-⛰️\n+山";

describe("saved review shelf", () => {
  const first = createOfflineReview(identity, "First", patch, 1)!;
  const second = createOfflineReview(
    { ...identity, number: 45, url: "https://github.com/acme/app/pull/45" },
    "Second",
    patch,
    2,
  )!;
  const alternate = createOfflineReview(
    { ...identity, cwd: "/acme/worktree" },
    "Worktree",
    patch,
    1,
  )!;

  it("replaces only the matching PR after a push and keeps the remaining checkout history", () => {
    const pushed = createOfflineReview(
      { ...identity, headSha: "c".repeat(40) },
      "First",
      patch,
      3,
    )!;
    expect(supersededOfflineReview(first, pushed)).toBe(true);
    expect(supersededOfflineReview(second, pushed)).toBe(false);
    const result = editReviewShelf(
      [first, second, alternate],
      scope.environmentId,
      { action: "save", review: pushed },
      3,
    );
    expect(result).toEqual([pushed, second, alternate]);
    expect(
      editReviewShelf(result, scope.environmentId, { action: "remove", review: first }, 3),
    ).toBeNull();
  });

  it("purges old reviewers within one checkout and rejects a late save from the previous viewer", () => {
    for (const change of [{ viewer: "other" }, { viewerId: "changed" }, { provider: "gitlab" }]) {
      const current = createOfflineReview({ ...identity, ...change }, "Current", patch, 3)!;
      expect(supersededOfflineReview(second, current)).toBe(true);
      expect(supersededOfflineReview(alternate, current)).toBe(false);
      expect(supersededOfflineReview({ ...second, environmentId: "another" }, current)).toBe(false);
      const result = editReviewShelf(
        [first, second, alternate],
        scope.environmentId,
        { action: "save", review: current },
        3,
      );
      expect(result).toEqual([current, alternate]);
      expect(
        editReviewShelf(result, scope.environmentId, { action: "save", review: second }, 3),
      ).toBeNull();
      expect(
        editReviewShelf(
          [first, second, alternate],
          scope.environmentId,
          { action: "remove", review: first },
          3,
        ),
      ).toEqual([second, alternate]);
    }
  });
});

describe("portable offline review format", () => {
  it.each(["azure-devops", "bitbucket"] as const)(
    "requires a stable %s account when display names may match",
    (provider) => {
      const current = { ...activity, provider };
      const pr = { ...detail, provider };
      expect(offlineReviewIdentity(scope, pr, current)).toBeNull();
      expect(decodeOfflineReviewIdentity({ ...identity, provider })).toBeNull();
      const account = (id: string) =>
        offlineReviewIdentity(scope, pr, { ...current, viewer: { ...activity.viewer, id } })!;
      const copy = createOfflineReview(account("a"), "Patch", patch, 2345)!;
      expect(decodeOfflineReview(copy, scope, 2456)?.viewerId).toBe("a");
      expect(sameOfflineReview(copy, account("b"))).toBe(false);
      expect(supersededOfflineReview(copy, { ...account("b"), number: 45 })).toBe(true);
    },
  );
  it("only keeps the exact authenticated comparison and its display text", () => {
    const scoped = { ...scope, userToken: "secret" };
    const remoteDetail = { ...detail, customField: "hidden" };
    const reviewed = { ...activity, pendingReview: { body: "unpublished" } };
    expect(offlineReviewIdentity(scoped, remoteDetail, reviewed)).toEqual(identity);
    const extra = { ...identity, canMerge: true, draft: "unsent", credential: "no" };
    const saved = createOfflineReview(extra, "Résumé", patch, 2345);
    expect(saved).toEqual({ version: 1, title: "Résumé", savedAt: 2345, patch, ...identity });
    expect(decodeOfflineReviewIdentity(saved)).toEqual(identity);
    expect(decodeOfflineReview({ ...saved, permission: true }, scope, 2456)).toEqual(saved);
  });
  it("requires the same authenticated viewer, repository, PR and two full object IDs", () => {
    expect(offlineReviewIdentity(scope, null, activity)).toBeNull();
    expect(offlineReviewIdentity(scope, detail, null)).toBeNull();
    for (const fields of [
      { number: 45 },
      { viewer: null },
      { viewer: { login: " " } },
      { headSha: null },
      { headSha: "f".repeat(40) },
      { provider: "forgejo" as const },
    ])
      expect(offlineReviewIdentity(scope, detail, { ...activity, ...fields })).toBeNull();
    for (const fields of [
      { number: 45 },
      { baseSha: "bcdef012" },
      { baseRefName: "\nmain" },
      { headSha: "bad" },
      { url: "https://credential@host/app/44" },
      { url: detail.url + "?token=private" },
      { url: detail.url + "#proof" },
      { url: "http://host/44" },
      { url: "file:///tmp/test" },
    ])
      expect(offlineReviewIdentity(scope, { ...detail, ...fields }, activity)).toBeNull();
    const sha = "a".repeat(64);
    expect(
      offlineReviewIdentity(scope, { ...detail, headSha: sha }, { ...activity, headSha: sha })
        ?.headSha,
    ).toBe(sha);
  });
  it("rejects checkout aliases, retargets, host switches and unexpected account changes", () => {
    const saved = createOfflineReview(identity, "One", patch, 400);
    expect(sameOfflineReview(identity, identity)).toBe(true);
    for (const fields of [
      { projectId: "another" },
      { environmentId: "env" },
      { cwd: "/other" },
      { number: 55 },
    ]) {
      const wrong = { ...identity, ...fields };
      expect(offlineReviewKey(wrong)).not.toBe(offlineReviewKey(identity));
      expect(decodeOfflineReview(saved, wrong, 401)).toBeNull();
      expect(sameOfflineReview(identity, wrong)).toBe(false);
    }
    for (const fields of [
      { provider: "gitlab" },
      { viewer: "other" },
      { url: "https://github.com/new/app/pull/44" },
      { headSha: "c".repeat(40) },
      { baseSha: "f".repeat(40) },
      { baseRefName: "next" },
    ]) {
      expect(sameOfflineReview(identity, { ...identity, ...fields })).toBe(false);
    }
  });
  it("expires at the boundary, rejects a backwards clock, corruption and unknown formats", () => {
    const record = createOfflineReview(identity, "One", patch, 50);
    expect(decodeOfflineReview(record, scope, 50 + OFFLINE_REVIEW_MAX_AGE_MS - 1)).toEqual(record);
    expect(decodeOfflineReview(record, scope, 50 + OFFLINE_REVIEW_MAX_AGE_MS)).toBeNull();
    expect(decodeOfflineReview(record, scope, 49)).toBeNull();
    for (const input of [
      null,
      [],
      false,
      { ...record, version: 2 },
      { ...record, patch: {} },
      { ...record, patch: "no diff" },
      { ...record, patch: patch + "\u0000" },
      { ...record, title: "" },
      { ...record, savedAt: "42" },
      { ...record, baseSha: {} },
      { ...record, headSha: null },
      { ...record, viewer: null },
      { ...record, url: "bad" },
    ]) {
      expect(decodeOfflineReview(input, scope, 60)).toBeNull();
    }
  });
  it("caps the full serialized answer in UTF-8 bytes, including escaped characters", () => {
    const record = createOfflineReview(identity, "One", patch, 50);
    const size = new TextEncoder().encode(JSON.stringify(record)).length;
    const atLimit = patch + "x".repeat(OFFLINE_REVIEW_MAX_BYTES - size);
    expect(createOfflineReview(identity, "One", atLimit, 50)?.patch.length).toBe(atLimit.length);
    for (const larger of [
      atLimit + "x",
      atLimit.slice(0, -1) + "雪",
      atLimit.slice(0, -1) + "\n",
    ]) {
      expect(createOfflineReview(identity, "One", larger, 50)).toBeNull();
      expect(decodeOfflineReview({ ...record, patch: larger }, scope, 51)).toBeNull();
    }
  });
});
