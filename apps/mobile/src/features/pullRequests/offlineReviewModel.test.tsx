import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Option from "effect/Option";
import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { createOfflineReview } from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import type { SavedReviewsSnapshot } from "../../persistence/offlineReviews";
import { offlinePatchActions, type OfflinePatchInput } from "./offlineReviewModel";
import { readPatchFilesInOrder } from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";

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
const read = <T,>(data: T) => ({
  data,
  isLoading: false,
  isFetching: false,
  isCurrent: true,
  fromCurrentSession: true,
  refetch: async () => ({ data }),
  error: null,
  savedAt: null,
});
const live: OfflinePatchInput = {
  scope,
  role: "operator",
  connectionState: "connected",
  revisionAccepted: true,
  pullRequest: {
    detail: read(detail),
    activity: read(activity),
    freshness: { state: "current", savedAt: null, message: null },
    readsStillCurrent: () => true,
  },
  diff: {
    current: true,
    files: readPatchFilesInOrder(patch),
    status: "ready",
    patch,
    patchStillCurrent: () => true,
  },
};
const cold: OfflinePatchInput = {
  ...live,
  connectionState: "offline",
  pullRequest: {
    ...live.pullRequest,
    detail: read(null),
    activity: read(null),
    freshness: { state: "failed", savedAt: null, message: "Machine offline" },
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
    expect(offlinePatchActions(live, { enabled: false, entries: [] }).hint).toContain("Storage");
  });
  it("still reads a partial GitLab comparison online and never offers to save it", () => {
    const partial = "# GitLab omitted changes from this comparison.\n" + patch;
    const files = readPatchFilesInOrder(partial);
    expect(files).toHaveLength(1);
    const diff = { ...live.diff, files, patch: partial };
    expect(offlinePatchActions({ ...live, diff }, empty)).toMatchObject({
      canSave: null,
      hint: "Only a complete patch can be saved.",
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

const native = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  actions: new Map<string, () => void>(),
  snapshot: { enabled: true, entries: [] } as SavedReviewsSnapshot,
  read: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useState: <T,>(initial: T) => {
    const index = native.index++;
    if (!(index in native.slots)) native.slots[index] = initial;
    return [
      native.slots[index],
      (next: T) => {
        native.slots[index] = next;
      },
    ];
  },
}));
vi.mock("../../persistence/offlineReviews", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../persistence/offlineReviews")>()),
  offlineReviewStore: () => native,
  offlineReviewsSnapshot: () => native.snapshot,
}));
vi.mock("../../components/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("react-native", () => ({
  Modal: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
    children: ReactNode;
  }) => {
    if (props.onPress && !props.disabled)
      native.actions.set(
        props.accessibilityLabel ?? renderToStaticMarkup(<>{props.children}</>),
        props.onPress,
      );
    return <>{props.children}</>;
  },
  FlatList: (props: {
    data: unknown[];
    keyExtractor: (item: unknown, index: number) => string;
    renderItem: (row: { item: unknown; index: number }) => ReactNode;
  }) => (
    <ul>
      {props.data.map((item, index) => (
        <li key={props.keyExtractor(item, index)}>{props.renderItem({ item, index })}</li>
      ))}
    </ul>
  ),
}));
import { OfflinePatchActions, OfflinePatchLinks } from "./OfflinePatchActions";

function render(element: ReactNode) {
  native.index = 0;
  native.actions.clear();
  return renderToStaticMarkup(<>{element}</>);
}

describe("saved PR controls", () => {
  beforeEach(() => {
    native.slots = [];
    vi.clearAllMocks();
    native.snapshot = saved;
  });
  it("saves only on request, and rechecks the diff before committing it", async () => {
    native.snapshot = empty;
    native.save.mockResolvedValue(true);
    const valid = vi.fn(() => true);
    render(<OfflinePatchActions {...live} diff={{ ...live.diff, patchStillCurrent: valid }} />);
    expect(native.save).not.toHaveBeenCalled();
    valid.mockReturnValue(false);
    native.actions.get("Save patch offline")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.save).not.toHaveBeenCalled();
    expect(render(<OfflinePatchActions {...live} />)).toContain("The review changed");
    native.actions.get("Save patch offline")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...identity, patch, title: detail.title }),
      expect.any(Function),
    );
  });
  it("loads the selected patch only on demand, navigates its files and closes on access loss", async () => {
    native.read.mockResolvedValue(createOfflineReview(identity, detail.title, patch));
    const view = () => render(<OfflinePatchActions {...cold} />);
    expect(view()).toContain("Read saved patch");
    expect(native.read).not.toHaveBeenCalled();
    native.actions.get("Read saved patch")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.read).toHaveBeenCalledExactlyOnceWith(entry);
    expect(view()).toContain("Read only");
    const file = [...native.actions.keys()].find((key) => key.startsWith("a"));
    native.actions.get(file!)!();
    const lines = view();
    expect(lines).toContain("-removed");
    expect(lines).toContain("+added");
    expect([...native.actions.keys()]).toEqual([
      "Read saved patch",
      "Files",
      "Done",
      "Remove copy",
    ]);
    native.actions.get("Files")!();
    expect(view()).not.toContain("+added");
    native.actions.get("Done")!();
    expect(view()).not.toContain("Read only");
    native.actions.get("Read saved patch")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view()).toContain("Read only");
    expect(render(<OfflinePatchActions {...cold} role="viewer" />)).toBe("");
  });
  it("allows explicit removal even while revalidating and scopes the index by checkout", async () => {
    render(<OfflinePatchActions {...cold} connectionState="reconnecting" />);
    expect([...native.actions.keys()]).toEqual(["Remove copy"]);
    native.actions.get("Remove copy")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(entry);
    const choice = {
      key: "github.com/acme/app",
      label: "acme/app",
      provider: "github",
      environmentLabel: "Work",
      environmentId: EnvironmentId.make(scope.environmentId),
      projectId: ProjectId.make(scope.projectId),
      cwd: scope.cwd,
      checkouts: 1,
      machines: 1,
      connected: false,
      canAct: false,
    };
    const open = vi.fn();
    const index = (cwd: string) =>
      render(<OfflinePatchLinks choice={{ ...choice, cwd }} role="owner" onOpen={open} />);
    expect(index("/other")).toBe("");
    expect(index(scope.cwd)).toContain("Saved patches");
    native.actions.get("Open saved patch for pull request 3")!();
    expect(open).toHaveBeenCalledExactlyOnceWith(3);
  });
});
