import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import {
  offlinePatchActions,
  offlinePatchHintText,
  type OfflinePatchInput,
} from "./offlinePatchModel.ts";
import { readPatchFilesInOrder } from "./pullRequestDiffModel.ts";

const scope = { environmentId: "work", projectId: "app", cwd: "/repo", number: 3 };
const identity = {
  ...scope,
  provider: "github",
  url: "https://github.com/acme/app/pull/3",
  viewer: "alex",
  headSha: "f".repeat(40),
  baseSha: "e".repeat(40),
  baseRefName: "develop",
} as const;
const entry = { ...identity, key: "stored", authority: "paired", savedAt: 5 };
const saved = { enabled: true, entries: [entry] };
const empty = { enabled: true, entries: [] };
const detail: SourceControlChangeRequestDetail = {
  ...identity,
  headRefName: "branch",
  title: "Summary",
  state: "open",
  updatedAt: Option.none(),
  changedFiles: 1,
  body: "",
  comments: [],
  truncated: false,
};
const activity: ChangeRequestActivity = {
  number: 3,
  provider: "github",
  headSha: identity.headSha,
  viewer: {
    login: "alex",
    isAuthor: false,
    canUpdate: true,
    canMerge: true,
    canReview: true,
    canUpdateBranch: true,
    canEnableAutoMerge: true,
    canDisableAutoMerge: false,
  },
  timeline: [],
  timelineTruncated: false,
  reviewThreads: [],
  reviewThreadsTruncated: false,
  pendingReview: null,
};
const patch = "diff --git a/a b/a\n@@ -1 +1 @@\n-removed\n+added";
const read = <T>(data: T) => ({ data });
const live: OfflinePatchInput = {
  scope,
  role: "operator",
  connectionState: "connected",
  revisionAccepted: true,
  pullRequest: {
    detail: read(detail),
    activity: read(activity),
    freshness: { state: "current" },
  },
  diff: {
    current: true,
    files: readPatchFilesInOrder(patch),
    status: "ready",
    patch,
  },
};
const cold: OfflinePatchInput = {
  ...live,
  connectionState: "offline",
  pullRequest: {
    ...live.pullRequest,
    detail: read(null),
    activity: read(null),
    freshness: { state: "failed" },
  },
  diff: { ...live.diff, current: false, status: "error", files: null, patch: null },
};

describe("offline patch actions", () => {
  it("offers a save only for an acknowledged, live and complete comparison", () => {
    expect(offlinePatchActions(live, empty).canSave).toEqual(identity);
    for (const input of [
      cold,
      { ...live, revisionAccepted: false },
      { ...live, diff: { ...live.diff, current: false } },
      {
        ...live,
        pullRequest: { ...live.pullRequest, detail: read({ ...detail, changedFiles: 2 }) },
      },
      {
        ...live,
        pullRequest: { ...live.pullRequest, activity: read({ ...activity, viewer: null }) },
      },
    ])
      expect(offlinePatchActions(input, empty).canSave).toBeNull();
    expect(offlinePatchActions(live, { enabled: false, entries: [] }).hint).toBe("turnedOff");
    expect(offlinePatchHintText("turnedOff")).toContain("Storage");
  });
  it("still reads a partial GitLab comparison online and never offers to save it", () => {
    const partial = "# GitLab omitted changes from this comparison.\n" + patch;
    const files = readPatchFilesInOrder(partial);
    expect(files).toHaveLength(1);
    const diff = { ...live.diff, files, patch: partial };
    expect(offlinePatchActions({ ...live, diff }, empty)).toMatchObject({
      canSave: null,
      hint: "incomplete",
    });
  });
  it("reopens the saved copy even with both live reads missing and blocks it while reconnecting", () => {
    expect(offlinePatchActions(cold, saved)).toMatchObject({
      entry,
      readable: true,
      canSave: null,
    });
    expect(offlinePatchActions({ ...cold, connectionState: "reconnecting" }, saved).readable).toBe(
      false,
    );
    expect(offlinePatchActions({ ...cold, connectionState: "connected" }, saved).readable).toBe(
      false,
    );
    expect(offlinePatchActions(live, saved)).toMatchObject({
      entry,
      readable: true,
      canSave: null,
    });
  });
  it("cannot reuse a saved patch for a different account, role, checkout or revision", () => {
    for (const fields of [
      { role: "viewer" as const },
      { role: undefined },
      { connectionState: undefined },
      { scope: { ...scope, environmentId: "another" } },
      { scope: { ...scope, cwd: "/other" } },
    ]) {
      expect(offlinePatchActions({ ...cold, ...fields }, saved).entry).toBeNull();
    }
    for (const fields of [
      { baseRefName: "main" },
      { baseSha: "a".repeat(40) },
      { headSha: "b".repeat(40) },
      { viewer: "another" },
      { url: "https://github.com/acme/another/pull/3" },
    ]) {
      expect(
        offlinePatchActions(live, { enabled: true, entries: [{ ...entry, ...fields }] }).readable,
      ).toBe(false);
      expect(
        offlinePatchActions(
          { ...live, connectionState: "offline" },
          { enabled: true, entries: [{ ...entry, ...fields }] },
        ).readable,
      ).toBe(false);
    }
    expect(
      offlinePatchActions(
        { ...cold, pullRequest: { ...cold.pullRequest, activity: read(activity) } },
        { enabled: true, entries: [{ ...entry, viewer: "old" }] },
      ).readable,
    ).toBe(false);
  });
});
