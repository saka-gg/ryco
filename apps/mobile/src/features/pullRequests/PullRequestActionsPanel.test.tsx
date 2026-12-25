import {
  selectReviewDraft,
  type TransferReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import { ProjectId } from "@ryco/contracts/base-schemas";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { PullRequestActionsControl } from "./usePullRequestActions";

// A refresh can take an action away while its sheet is open (the pull request
// was merged elsewhere). The sheet then closes rather than going blank with no
// way out, and does not pop back if the action returns. Rendered as a plain
// function over a hook runtime whose state persists across renders (no React
// renderer exists in this suite).

const hoisted = vi.hoisted(() => ({
  runtime: { slots: [] as unknown[], index: 0 },
  alert: vi.fn<typeof import("react-native").Alert.alert>(),
  discardLocal: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { runtime } = hoisted;
  return {
    ...actual,
    useLayoutEffect: () => undefined,
    useState: <T,>(initial: T | (() => T)) => {
      const slot = runtime.index++;
      if (!(slot in runtime.slots)) {
        runtime.slots[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const set = (next: T) => {
        runtime.slots[slot] = next;
      };
      return [runtime.slots[slot] as T, set] as const;
    },
  };
});
vi.mock("react-native", () => ({
  Alert: { alert: hoisted.alert },
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Switch: "Switch",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("../../components/AppText", () => ({ AppText: "AppText" }));
vi.mock("../../components/ErrorBanner", () => ({ ErrorBanner: "ErrorBanner" }));
vi.mock("../../lib/useThemeColor", () => ({ useThemeColor: () => "#ffffff" }));
vi.mock("./PullRequestParts", () => ({ FilterChip: "FilterChip" }));
vi.mock("zustand", async (importOriginal) => ({
  ...(await importOriginal<typeof import("zustand")>()),
  useStore: <T,>(store: { getState(): T }) => store.getState(),
}));
vi.mock("./pullRequestReviewDrafts", async () => {
  const { createReviewDraftStore } = await import("@ryco/client-runtime/state/pull-request-review");
  const store = createReviewDraftStore();
  const select = <T,>(selector: (state: ReturnType<typeof store.getState>) => T) =>
    selector(store.getState());
  return { usePullRequestReviewDrafts: Object.assign(select, store) };
});
vi.mock("./usePullRequestActions", () => ({
  usePullRequestReviewDraft: () => ({
    access: "ready",
    discardLocal: hoisted.discardLocal,
    comments: 0,
    outdatedNote: null,
    summary: "",
    event: "approve",
  }),
}));

import { PullRequestActionsPanel, ReviewSheet } from "./PullRequestActionsPanel";
import { ReviewDraftTransferPanel } from "./ReviewDraftTransferPanel";
import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";

type Props = Record<string, unknown> & { readonly children?: unknown };

function find(node: unknown, match: (props: Props, type: unknown) => boolean): Props | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
    return undefined;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as ReactElement<Props>;
  if (match(element.props, element.type)) return element.props;
  return find(element.props.children, match);
}

const REVIEW = { options: [], authorNote: null };
const MERGE = {
  methods: null,
  method: "squash" as const,
  label: "Squash and merge",
  confirmLabel: "Confirm squash and merge",
  deleteBranchDefault: null,
};

function control(overrides: Partial<PullRequestActionsControl> = {}): PullRequestActionsControl {
  return {
    blockedReason: null,
    review: REVIEW,
    merge: MERGE,
    updateBranch: null,
    pending: null,
    error: null,
    notice: null,
    draftKey: "draft",
    draftTarget: null,
    readsStillCurrent: () => true,
    headSha: "h1",
    revisionChange: null,
    acceptRevision: () => undefined,
    reviewEventFor: () => "comment",
    setMethod: () => undefined,
    deleteBranch: null,
    setDeleteBranch: () => undefined,
    submitReview: () => undefined,
    runMerge: () => undefined,
    runUpdateBranch: () => undefined,
    edits: { edit: false, reviewers: false, labels: false, comment: false },
    runUpdate: () => undefined,
    addComment: () => undefined,
    replyToThread: () => undefined,
    setThreadResolved: () => undefined,
    rerunFailedChecks: () => undefined,
    ...overrides,
  };
}

function render(value: PullRequestActionsControl) {
  hoisted.runtime.index = 0;
  const tree = PullRequestActionsPanel({ control: value });
  const modal = find(tree, (_props, type) => type === "Modal");
  return {
    visible: modal?.visible === true,
    press: (label: string) => {
      const button = find(tree, (props) => props.label === label);
      if (!button) throw new Error(`No "${label}" button`);
      (button.onPress as () => void)();
    },
  };
}

describe("PullRequestActionsPanel sheets", () => {
  beforeEach(() => {
    hoisted.runtime.slots = [];
    hoisted.alert.mockClear();
    hoisted.discardLocal.mockClear();
    usePullRequestReviewDrafts.getState().clearAll();
  });

  it("requests confirmation before discarding a local draft without the transfer panel", () => {
    const sheet = ReviewSheet({ control: control(), onClose: vi.fn() });
    const button = find(
      sheet,
      (props, type) =>
        type === "Pressable" && !!find(props.children, (text) => text.children === "Discard local"),
    );
    if (typeof button?.onPress !== "function") throw new Error("Missing local discard button");
    button.onPress();
    const choices = hoisted.alert.mock.calls[0]?.[2];
    expect(choices?.[0]?.style).toBe("cancel");
    expect(hoisted.discardLocal).not.toHaveBeenCalled();
    expect(choices?.[1]?.style).toBe("destructive");
    choices?.[1]?.onPress?.();
    expect(hoisted.discardLocal).toHaveBeenCalledTimes(1);
  });

  it("brings a review onto the phone only after checking and confirming replacement", async () => {
    const request = vi.fn<TransferReviewDraft>();
    const transfer = {
      request,
      target: {
        projectId: ProjectId.make("app"),
        cwd: "/repo",
        viewer: "octo",
        number: 12,
        provider: "github" as const,
        url: "https://example.invalid/team/app/pull/12",
        headSha: "abc1234",
        baseRefName: "main",
        baseSha: "bcd2345",
      },
    };
    const local = () => selectReviewDraft(usePullRequestReviewDrafts.getState(), "draft");
    const screen = () => {
      hoisted.runtime.index = 0;
      return ReviewDraftTransferPanel({ draftKey: "draft", transfer });
    };
    const button = (label: string) =>
      find(
        screen(),
        (props, type) =>
          type === "Pressable" && !!find(props.children, (text) => text.children === label),
      );
    const press = (label: string) => {
      const onPress = button(label)?.onPress;
      if (typeof onPress !== "function") throw new Error(`Missing ${label}`);
      onPress();
    };
    const copy = { version: "version-1", savedAt: 123, comments: 0, current: true };
    request.mockResolvedValueOnce({ status: "ok", copy }).mockResolvedValueOnce({
      status: "ok",
      copy,
      draft: { summary: "On the desktop", event: "approve", comments: [] },
    });
    usePullRequestReviewDrafts.getState().setSummary("draft", "On the phone", transfer.target);
    expect(button("Load here")).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    press("Transfer draft");
    await vi.waitFor(() => expect(button("Load here")).toBeDefined());
    press("Load here");
    press("Cancel");
    expect(local().summary).toBe("On the phone");
    expect(request).toHaveBeenCalledTimes(1);
    press("Load here");
    press("Confirm");
    await vi.waitFor(() =>
      expect(local()).toMatchObject({ summary: "On the desktop", event: "approve" }),
    );
    expect(request).toHaveBeenLastCalledWith({
      target: transfer.target,
      action: { kind: "load", expectedVersion: copy.version },
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("opens the sheet the reader asked for", () => {
    render(control()).press("Review");
    expect(render(control()).visible).toBe(true);
  });

  it("closes a sheet whose action went away, and keeps it closed if the action returns", () => {
    render(control()).press("Review");
    expect(render(control({ review: null })).visible).toBe(false);
    expect(render(control()).visible).toBe(false);

    render(control()).press("Squash and merge");
    expect(render(control({ merge: null })).visible).toBe(false);
    expect(render(control()).visible).toBe(false);
  });
});
