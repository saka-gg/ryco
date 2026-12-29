import { Children, isValidElement } from "react";
import { reviewDraftKey } from "@ryco/client-runtime/state/pull-request-review";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The file screen shows one file's diff; it reads the pull request's detail
// (for the head and the host link), its diff, and its activity (the review
// threads shown under their lines). Rendered
// as a plain function over a tiny hook runtime (no React renderer exists in
// this suite): state persists across renders and effects run after each one,
// so the node's git status can name the host before the second render.

const hoisted = vi.hoisted(() => {
  const runtime = {
    slots: [] as unknown[],
    index: 0,
    effects: [] as Array<() => void | (() => void)>,
  };
  return {
    runtime,
    current: true,
    viewer: null as string | null,
    refreshes: [] as string[],
    dispatch: vi.fn(),
    viewed: [] as Array<{ readonly active: boolean; readonly current: boolean }>,
    reads: [] as Array<{ readonly query: string; readonly input: Record<string, unknown> }>,
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { runtime } = hoisted;
  return {
    ...actual,
    useRef: <T,>(initial: T) => {
      const slot = runtime.index++;
      return (runtime.slots[slot] ??= { current: initial });
    },
    useState: <T,>(initial: T | (() => T)) => {
      const slot = runtime.index++;
      if (!(slot in runtime.slots)) {
        runtime.slots[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const set = (next: T | ((current: T) => T)) => {
        runtime.slots[slot] =
          typeof next === "function" ? (next as (current: T) => T)(runtime.slots[slot] as T) : next;
      };
      return [runtime.slots[slot] as T, set] as const;
    },
    useEffect: (effect: () => void | (() => void)) => {
      runtime.effects.push(effect);
    },
    useMemo: <T,>(factory: () => T) => factory(),
  };
});
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  useColorScheme: () => "dark",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  View: "View",
}));
vi.mock("@legendapp/list/react-native", () => ({ LegendList: "LegendList" }));
vi.mock("expo-haptics", () => ({
  selectionAsync: async () => undefined,
  impactAsync: async () => undefined,
  notificationAsync: async () => undefined,
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Success: "success" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../home/useHomeEnvironments", () => ({
  useHomeEnvironments: () => [{ environmentId: "env-1", role: "owner", mutationReady: true }],
}));
vi.mock("../../components/AppSymbol", () => ({ SymbolView: "SymbolView" }));
vi.mock("../../components/GlassSurface", () => ({ GlassSurface: "GlassSurface" }));
vi.mock("./PullRequestLineComments", () => ({
  DraftCommentCard: "DraftCommentCard",
  LineCommentSheet: "LineCommentSheet",
  ThreadCard: "ThreadCard",
}));
vi.mock("./pullRequestReviewDrafts", async () => {
  const { createReviewDraftStore } = await import("@ryco/client-runtime/state/pull-request-review");
  const store = createReviewDraftStore();
  const select = (selector: (state: unknown) => unknown) => selector(store.getState());
  return { usePullRequestReviewDrafts: Object.assign(select, store) };
});
vi.mock("./usePullRequestLiveChecks", () => ({ usePullRequestLiveChecks: () => undefined }));
vi.mock("./useCopyWebReviewLink", () => ({ useCopyWebReviewLink: () => null }));
vi.mock("./usePullRequestFilesViewed", () => ({
  usePullRequestFilesViewed: (input: { active: boolean; current: boolean }) => {
    hoisted.viewed.push(input);
    return {
      data: null,
      error: null,
      pendingPaths: new Set(),
      isLoading: false,
      refresh: async () => undefined,
      canMark: true,
      setViewed: async () => undefined,
    };
  },
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: (screen: string, params: unknown) => ({ screen, params }) },
  useNavigation: () => ({
    setOptions: () => undefined,
    setParams: () => undefined,
    dispatch: hoisted.dispatch,
  }),
}));
vi.mock("../../components/AppText", () => ({ AppText: "AppText" }));
vi.mock("../../components/EmptyState", () => ({ EmptyState: "EmptyState" }));
vi.mock("../../components/LoadingStrip", () => ({ LoadingStrip: "LoadingStrip" }));
vi.mock("@ryco/mobile-core/features/settings/model/appearancePreferences", () => ({
  resolveMobileCodeSurface: () => ({
    fontSize: 12,
    lineNumberFontSize: 10,
    rowHeight: 18,
    codePadding: 8,
  }),
}));
vi.mock("../../lib/openWebLink", () => ({ openWebLink: () => undefined }));
vi.mock("../../lib/useThemeColor", () => ({ useThemeColor: () => "#ffffff" }));
vi.mock("../review/shikiReviewHighlighter", () => ({
  highlightSourceFile: async () => [],
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ appearance: { codeFontSize: "default" } }),
}));
vi.mock("../../connection/useEnvironmentApi", () => ({
  useEnvironmentApi: () => ({
    vcs: {
      onStatus: (_input: unknown, listener: (status: unknown) => void) => {
        listener({
          sourceControlProvider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
        });
        return () => undefined;
      },
    },
  }),
}));
vi.mock("@ryco/mobile-core/connection/hostedConnectionScopes", () => ({
  mobileHostedConnectionScopes: { retain: () => () => undefined },
}));
vi.mock("../../state/threadsRuntime", () => ({
  selectProjectByRef: () => ({ cwd: "/repo" }),
  useStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock("../../rpc/pullRequestAtoms", () => ({
  pullRequestReadsStillCurrent: () => hoisted.current,
  pullRequestPatchStillCurrent: () => hoisted.current,
  pullRequestActivityQuery: "activity",
  pullRequestDetailQuery: "detail",
  pullRequestDiffQuery: "diff",
  pullRequestListQuery: "list",
}));
vi.mock("../../rpc/sourceControlAtoms", () => ({ sourceControlProviderMirror: "provider" }));
vi.mock("../../rpc/useMobileQuery", () => ({
  useSavedMirror: (_mirror: unknown, _input: unknown, live: unknown) => ({
    data: live,
    savedAt: null,
  }),
  useMobileQuery: (query: string, input: Record<string, unknown>) => {
    hoisted.reads.push({ query, input });
    return {
      data:
        query === "detail"
          ? {
              number: 7,
              headSha: "abc1234",
              baseRefName: "main",
              baseSha: "aaa1111",
              provider: "github",
              state: "open",
              url: "https://github.com/acme/app/pull/7",
              commits: [{ oid: "feed123", shortOid: "feed123", messageHeadline: "A commit" }],
            }
          : query === "activity" && hoisted.viewer
            ? {
                provider: "github",
                number: 7,
                headSha: "abc1234",
                viewer: { login: hoisted.viewer, canReview: true, isAuthor: false },
                reviewThreads: [],
                timeline: [],
                pendingReview: null,
              }
            : query === "diff" && input.enabled
              ? "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n"
              : null,
      isLoading: false,
      isFetching: false,
      isCurrent: hoisted.current,
      fromCurrentSession: hoisted.current,
      error: null,
      savedAt: null,
      refetch: async () => {
        hoisted.refreshes.push(query);
        return { data: null };
      },
    };
  },
}));

import { PullRequestFileRouteScreen } from "./PullRequestFileRouteScreen";
import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";
import { ReviewPositionNotice } from "./ReviewPositionNotice";
import type { ReviewRouteParams } from "@ryco/mobile-core/features/pullRequests/model/reviewPositionModel";

function render(params: ReviewRouteParams = {}) {
  const { runtime } = hoisted;
  runtime.index = 0;
  runtime.effects = [];
  const screen = PullRequestFileRouteScreen({
    route: {
      params: {
        environmentId: "env-1",
        projectId: "project-1",
        number: "7",
        path: "src/a.ts",
        ...params,
      },
    },
  });
  for (const effect of runtime.effects) effect();
  return screen;
}

function findNative<T>(node: unknown, name: string): T {
  function visit(value: unknown): T | undefined {
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = visit(child);
        if (found) return found;
      }
    } else if (isValidElement<{ children?: unknown; onLayout?: unknown }>(value)) {
      if (value.type === name || (name === "layout" && value.props.onLayout))
        return value.props as T;
      return visit(value.props.children);
    }
    return undefined;
  }
  const result = visit(node);
  if (!result) throw new Error(`Missing ${name}`);
  return result;
}

describe("PullRequestFileRouteScreen reads", () => {
  beforeEach(() => {
    hoisted.runtime.slots = [];
    hoisted.reads.length = 0;
    hoisted.refreshes.length = 0;
    hoisted.dispatch.mockClear();
    hoisted.viewed.length = 0;
    hoisted.current = true;
    hoisted.viewer = null;
    usePullRequestReviewDrafts.getState().clearAll();
  });

  it("binds line comments on creation and closes an open editor when the reviewer changes", () => {
    hoisted.viewer = "alex";
    render();
    findNative<{ onLayout: (event: unknown) => void }>(render(), "layout").onLayout({
      nativeEvent: { layout: { height: 600 } },
    });
    const list = () =>
      findNative<{
        data: { kind: string }[];
        renderItem: (row: { item: unknown }) => {
          props: { onPress?: (input?: unknown) => void; comment?: unknown };
        };
      }>(render(), "LegendList");
    const editor = () =>
      findNative<{
        target: unknown;
        onSave: (target: unknown, body: string) => void;
      }>(render(), "LineCommentSheet");
    const rows = list();
    const line = rows.data
      .map((item) => rows.renderItem({ item }))
      .find((row) => row.props.onPress);
    line!.props.onPress!();
    const open = editor();
    expect(open.target).toMatchObject({ kind: "new" });
    open.onSave(open.target, "Private comment");
    const key = reviewDraftKey({ environmentId: "env-1", cwd: "/repo", number: 7 });
    const stored = () => usePullRequestReviewDrafts.getState().draftsByKey[key];
    expect(stored()?.slot).toContain("alex");
    const refreshed = list();
    const card = refreshed.renderItem({
      item: refreshed.data.find((item) => item.kind === "draft"),
    });
    card.props.onPress!(card.props.comment);
    expect(editor().target).toMatchObject({ kind: "edit", comment: { body: "Private comment" } });
    hoisted.viewer = "blair";
    expect(editor().target).toBeNull();
    expect(list().data.some((item) => item.kind === "draft")).toBe(false);
    expect(stored()?.comments[0]?.body).toBe("Private comment");
  });

  it("reads the detail, the diff and the activity once the host is known", () => {
    render();
    hoisted.reads.length = 0;
    // The git status named GitHub, which serves activity reads.
    render();
    const enabled = hoisted.reads.filter((read) => read.input.enabled !== false);
    expect(enabled.map((read) => read.query).toSorted()).toEqual(["activity", "detail", "diff"]);
    expect(hoisted.refreshes).toEqual([]);
  });

  it("rechecks a warm detail and the account on entering a pinned review", () => {
    render();
    render({ reviewHead: "abc1234", reviewBase: "aaa1111", reviewTarget: "main" });
    expect(hoisted.refreshes.toSorted()).toEqual(["activity", "detail"]);
  });

  it("drops the entire stale position only when the user explicitly chooses the current PR", () => {
    const notice = ReviewPositionNotice({
      block: "changed",
      environmentId: "env-1",
      projectId: "project-1",
      number: 7,
      tab: "files",
      savedAt: null,
      retry: vi.fn(),
    });
    const action = Children.toArray(notice.props.children).find(
      (child) =>
        isValidElement<{ actionLabel?: string }>(child) &&
        child.props.actionLabel === "Use current pull request",
    );
    if (!isValidElement<{ onAction: () => void }>(action)) throw new Error("Missing fallback");
    expect(hoisted.dispatch).not.toHaveBeenCalled();
    action.props.onAction();
    expect(hoisted.dispatch).toHaveBeenCalledExactlyOnceWith({
      screen: "ProjectPullRequest",
      params: { environmentId: "env-1", projectId: "project-1", number: "7", tab: "files" },
    });
  });

  it("does not fetch a stale linked patch or activate viewed writes on a mismatch", async () => {
    const params = {
      reviewHead: "abc1234",
      reviewBase: "aaa1111",
      reviewTarget: "main",
      line: "1",
      side: "left",
    };
    const changed = { ...params, reviewBase: "aaa2222" };
    expect(render(changed)).toMatchObject({
      type: ReviewPositionNotice,
      props: { block: "checking" },
    });
    await Promise.resolve();
    hoisted.reads.length = 0;
    expect(render(changed)).toMatchObject({
      type: ReviewPositionNotice,
      props: { block: "changed" },
    });
    expect(hoisted.reads.find((read) => read.query === "diff")?.input.enabled).toBe(false);
    expect(hoisted.viewed.at(-1)).toMatchObject({ active: false, current: false });
    hoisted.current = false;
    render(params);
    await Promise.resolve();
    expect(render(params)).toMatchObject({
      type: ReviewPositionNotice,
      props: { block: "unverified" },
    });
    hoisted.current = true;
    expect(render({ ...params, line: "4" })).toMatchObject({
      type: ReviewPositionNotice,
      props: { block: "line" },
    });
  });

  it("shows a verified commit patch read-only and sends the exact base and head", async () => {
    const params = { reviewHead: "abc1234", commit: "feed123", line: "1", side: "right" };
    expect(render(params)).toMatchObject({
      type: ReviewPositionNotice,
      props: { block: "checking" },
    });
    expect(hoisted.reads.find((read) => read.query === "diff")?.input.enabled).toBe(false);
    await Promise.resolve();
    hoisted.reads.length = 0;
    expect(render(params).type).not.toBe(ReviewPositionNotice);
    expect(hoisted.reads.find((read) => read.query === "diff")?.input).toMatchObject({
      enabled: true,
      headSha: "abc1234",
      baseSha: "aaa1111",
      commitSha: "feed123",
    });
    expect(hoisted.viewed.at(-1)).toMatchObject({ active: false, current: false });
  });
});
