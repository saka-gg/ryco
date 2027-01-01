import "../../index.css";

import {
  ContextHandoffId,
  EnvironmentId,
  MessageId,
  type OrchestrationThreadActivity,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { createRef } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  deriveThreadActivityViewModel,
  deriveTimelineEntries,
  type ContextHandoffTimelineEntry,
} from "../../session-logic";
import type { ChatMessage } from "../../types";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { useTierOverrideStore } from "../../tierOverrideStore";
import { syncDocumentPresentationTier } from "../../lib/presentationTier";

import { cdpSession } from "../../../test/browserPointer";

const scrollToEndSpy = vi.fn();
const scrollToIndexSpy = vi.fn();
type MockListenerType = "totalSize" | "headerSize" | "footerSize";
interface MockLegendListState {
  isAtEnd: boolean;
  scroll?: number;
  scrollLength?: number;
  listen?: (type: MockListenerType, callback: () => void) => () => void;
  positionAtIndex?: (index: number) => number | undefined;
  sizeAtIndex?: (index: number) => number | undefined;
}
const getStateSpy = vi.fn<() => MockLegendListState>(() => ({
  isAtEnd: true,
  listen: mockListen,
}));

// The timeline reads bottom-ness off the live scroller, so the mock hands it a
// detached element whose scroll metrics each test controls.
let scrollableNode: HTMLElement | null = null;
let latestLegendOnScroll: (() => void) | null = null;
const sizeListeners = new Set<() => void>();

function setScrollMetrics(metrics: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): HTMLElement {
  const node = document.createElement("div");
  Object.defineProperty(node, "scrollTop", { value: metrics.scrollTop, configurable: true });
  Object.defineProperty(node, "scrollHeight", { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(node, "clientHeight", { value: metrics.clientHeight, configurable: true });
  scrollableNode = node;
  return node;
}

function mockListen(type: MockListenerType, callback: () => void): () => void {
  if (type === "totalSize") {
    sizeListeners.add(callback);
  }
  return () => {
    sizeListeners.delete(callback);
  };
}

vi.mock("@legendapp/list/react", async () => {
  const React = await import("react");

  const LegendList = React.forwardRef(function MockLegendList(
    props: {
      data: Array<{ id: string }>;
      keyExtractor: (item: { id: string }) => string;
      renderItem: (args: { item: { id: string } }) => React.ReactNode;
      ListHeaderComponent?: React.ReactNode;
      ListFooterComponent?: React.ReactNode;
      className?: string;
      onScroll?: () => void;
      maintainScrollAtEnd?: boolean;
    },
    ref: React.ForwardedRef<LegendListRef>,
  ) {
    latestLegendOnScroll = props.onScroll ?? null;
    React.useImperativeHandle(
      ref,
      () =>
        ({
          scrollToEnd: scrollToEndSpy,
          scrollToIndex: scrollToIndexSpy,
          getState: getStateSpy,
          getScrollableNode: () => scrollableNode,
        }) as unknown as LegendListRef,
    );

    React.useEffect(() => {
      props.onScroll?.();
    }, [props]);

    return (
      <div
        className={props.className}
        data-testid="legend-list"
        data-maintain-scroll-at-end={String(props.maintainScrollAtEnd)}
      >
        {props.ListHeaderComponent}
        {props.data.map((item) => (
          <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
        ))}
        {props.ListFooterComponent}
      </div>
    );
  });

  return { LegendList };
});

import { MessagesTimeline } from "./MessagesTimeline";
import { resetActivityPayloadAtomsForTests } from "../../rpc/activityPayloadAtoms";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { __rememberHtmlRenderSourceForTests } from "./useHtmlRenderSource";
import { useUiStateStore } from "~/uiStateStore";
import { type EnvironmentState, useStore } from "../../store";
import {
  createQuoteCitation,
  expandQuoteCitations,
  serializeQuoteCitation,
  withQuoteCitationComment,
  type QuoteCitation,
} from "@ryco/shared/quoteCitations";
import { cssHighlightRegistry } from "~/lib/cssHighlights";
import { captureTextQuoteSelector } from "~/lib/textQuoteDom";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useQuoteSourceJumpStore } from "../../quoteSourceJumpStore";
import { useTimelineRevealStore } from "../../timelineRevealStore";
import { PENDING_QUOTE_HIGHLIGHT_NAME } from "./usePendingQuoteHighlight";
import {
  QUOTE_SOURCE_HIGHLIGHT_NAME,
  QUOTE_SOURCE_JUMP_TIMEOUT_MS,
} from "./useQuoteSourceHighlight";
import { readHtmlRenderFramePageForTests } from "./HtmlRenderDocument";

const THINKING_ENTRIES = [
  {
    id: "work-1",
    kind: "work" as const,
    createdAt: "2026-04-13T12:00:00.000Z",
    entry: {
      id: "work-1",
      createdAt: "2026-04-13T12:00:00.000Z",
      label: "thinking",
      detail: "Inspecting repository state",
      tone: "thinking" as const,
    },
  },
];

function makeContextHandoffMarker(
  overrides: Partial<ContextHandoffTimelineEntry> = {},
): ContextHandoffTimelineEntry {
  return {
    id: "context-handoff:activity-1",
    activityId: "activity-1",
    handoffId: ContextHandoffId.make("handoff-1"),
    createdAt: "2026-04-13T12:00:00.000Z",
    turnId: TurnId.make("turn-target"),
    status: "delivery-uncertain",
    targetMessageId: MessageId.make("message-target"),
    targetTurnId: TurnId.make("turn-target"),
    sources: [
      {
        providerInstanceId: ProviderInstanceId.make("codex_work"),
        driverKind: ProviderDriverKind.make("codex"),
        providerDisplayName: "Codex Work",
        modelSlug: "gpt-5.6-sol",
        modelDisplayName: "GPT-5.6 Sol",
      },
      {
        providerInstanceId: ProviderInstanceId.make("local_provider"),
        driverKind: ProviderDriverKind.make("localProvider"),
        providerDisplayName: "Local Provider",
        modelSlug: "a-very-long-local-model-label-for-overflow-testing",
        modelDisplayName: "A Very Long Local Model Label For Overflow Testing",
      },
    ],
    target: {
      providerInstanceId: ProviderInstanceId.make("claude_work"),
      driverKind: ProviderDriverKind.make("claudeAgent"),
      providerDisplayName: "Claude Work",
      modelSlug: "claude-fable-5",
      modelDisplayName: "Fable 5",
    },
    error: "Acceptance could not be proven after reconnect",
    ...overrides,
  };
}

function buildProps() {
  return {
    isWorking: false,
    activeTurnInProgress: false,
    activeTurnId: null,
    activeTurnStartedAt: null,
    listRef: createRef<LegendListRef | null>(),
    turnDiffSummaryByAssistantMessageId: new Map(),
    routeThreadKey: "environment-local:thread-1",
    onOpenTurnDiff: vi.fn(),
    revertTurnCountByUserMessageId: new Map(),
    onRevertUserMessage: vi.fn(),
    onUndoTurn: vi.fn(),
    isRevertingCheckpoint: false,
    onImageExpand: vi.fn(),
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "dark" as const,
    timestampFormat: "24-hour" as const,
    workspaceRoot: undefined,
    onIsAtEndChange: vi.fn(),
  };
}

describe("MessagesTimeline", () => {
  it("reuses message code-block insertion actions for both user and assistant messages", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    const stopTier = syncDocumentPresentationTier();
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={(["user", "assistant"] as const).map((role) => ({
          id: `synthetic-${role}`,
          kind: "message",
          createdAt: "2026-09-01T00:00:00.000Z",
          message: {
            id: MessageId.make(`synthetic-${role}`),
            role,
            text: "```sh\nprintf 'héllo 🌏'\n```",
            createdAt: "2026-09-01T00:00:00.000Z",
            streaming: false,
          },
        }))}
      />,
    );
    try {
      await vi.waitFor(() =>
        expect(document.querySelectorAll(".chat-markdown-insert-button")).toHaveLength(2),
      );
      await expect
        .element(page.getByText("héllo 🌏", { exact: false }).first())
        .toBeInTheDocument();
    } finally {
      await screen.unmount();
      useTierOverrideStore.setState({ override: null });
      stopTier();
    }
  });
  afterEach(() => {
    scrollToEndSpy.mockReset();
    scrollToIndexSpy.mockReset();
    getStateSpy.mockReset();
    getStateSpy.mockReturnValue({ isAtEnd: true, listen: mockListen });
    scrollableNode = null;
    latestLegendOnScroll = null;
    sizeListeners.clear();
    vi.restoreAllMocks();
    useUiStateStore.setState({
      threadTurnFoldExpandedById: {},
      threadWorkGroupExpandedById: {},
      threadWorkEntryExpandedById: {},
    });
    document.body.innerHTML = "";
  });

  it("keeps answered and cancelled agent questions in the transcript as an exchange", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    const stopTier = syncDocumentPresentationTier();
    const turnId = TurnId.make("turn-questions");
    const at = (second: number) => `2026-04-13T12:00:${String(second).padStart(2, "0")}.000Z`;
    const ask = (
      id: string,
      requestId: string,
      second: number,
      header: string,
      text: string,
      labels: ReadonlyArray<string>,
    ) =>
      ({
        id,
        kind: "user-input.requested",
        tone: "info",
        summary: "User input requested",
        payload: {
          requestId,
          questions: [
            {
              id: text,
              header,
              question: text,
              options: labels.map((label) => ({ label, description: `${label}.` })),
            },
          ],
        },
        turnId,
        createdAt: at(second),
      }) as unknown as OrchestrationThreadActivity;
    const resolve = (id: string, requestId: string, second: number, payload: object) =>
      ({
        id,
        kind: "user-input.resolved",
        tone: "info",
        summary: "User input submitted",
        payload: { requestId, ...payload },
        turnId,
        createdAt: at(second),
      }) as unknown as OrchestrationThreadActivity;
    const viewModel = deriveThreadActivityViewModel(
      [
        ask("ask-1", "req-1", 2, "Library", "Which library should we use?", ["React", "Vue"]),
        resolve("answer-1", "req-1", 3, { answers: { "Which library should we use?": "React" } }),
        ask("ask-2", "req-2", 4, "Styling", "Which styling approach?", ["Tailwind", "CSS"]),
        resolve("answer-2", "req-2", 5, { answers: {}, cancelled: true }),
      ],
      turnId,
    );
    const reply = {
      id: MessageId.make("reply"),
      role: "assistant",
      text: "Set up with React.",
      turnId,
      createdAt: at(10),
      completedAt: at(10),
      streaming: false,
    } as ChatMessage;
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        latestTurn={{ turnId, state: "completed", startedAt: at(1), completedAt: at(11) }}
        timelineEntries={deriveTimelineEntries(
          [reply],
          [],
          viewModel.workLogEntries,
          [],
          [],
          [],
          viewModel.userInputExchangeEntries,
        )}
      />,
    );
    try {
      await expect.element(page.getByText("Which library should we use?")).toBeVisible();
      // The question stands where it was asked, with what was chosen marked among its options.
      const pills = [
        ...page
          .getByRole("group", { name: "Library" })
          .element()
          .querySelectorAll<HTMLElement>("[data-question-option]"),
      ];
      expect(pills.map((pill) => [pill.dataset.questionOption, pill.textContent])).toEqual([
        ["chosen", "React (Answer)"],
        ["passed", "Vue"],
      ]);
      // A cancelled question keeps what was asked and says it went unanswered.
      await expect.element(page.getByText("Which styling approach?")).toBeVisible();
      await expect.element(page.getByText("Question cancelled", { exact: true })).toBeVisible();
      // The bare lifecycle rows are gone, and the settled turn's fold does not hide them.
      await expect.element(page.getByText("User input submitted")).not.toBeInTheDocument();
      await expect.element(page.getByText("User input requested")).not.toBeInTheDocument();
      expect(
        document.querySelectorAll("[data-timeline-row-kind='user-input-exchange']"),
      ).toHaveLength(2);
    } finally {
      await screen.unmount();
      useTierOverrideStore.setState({ override: null });
      stopTier();
    }
  });

  it("keeps a multi-source handoff accessible and contained across narrow light and dark layouts", async () => {
    const marker = makeContextHandoffMarker();
    const timelineEntries = [
      {
        id: marker.id,
        kind: "context-handoff" as const,
        createdAt: marker.createdAt,
        marker,
      },
    ];
    const screen = await render(
      <div style={{ width: 320 }}>
        <MessagesTimeline {...buildProps()} timelineEntries={timelineEntries} />
      </div>,
    );

    try {
      const status = page.getByRole("status", {
        name: /Context handoff from Codex Work GPT-5.6 Sol, Local Provider .* to Claude Work Fable 5\. Delivery uncertain: Acceptance could not be proven after reconnect/,
      });
      await expect.element(status).toBeVisible();
      await expect.element(page.getByText("Delivery uncertain")).toBeVisible();

      const markerElement = status.element();
      expect(markerElement.dataset.contextHandoffSourceCount).toBe("2");
      expect(markerElement.scrollWidth).toBeLessThanOrEqual(markerElement.clientWidth);

      document.documentElement.classList.add("dark");
      await screen.rerender(
        <div style={{ width: 320 }}>
          <MessagesTimeline
            {...buildProps()}
            resolvedTheme="dark"
            timelineEntries={timelineEntries}
          />
        </div>,
      );
      await expect.element(status).toBeVisible();

      document.documentElement.classList.remove("dark");
      await screen.rerender(
        <div style={{ width: 320 }}>
          <MessagesTimeline
            {...buildProps()}
            resolvedTheme="light"
            timelineEntries={timelineEntries}
          />
        </div>,
      );
      await expect.element(status).toBeVisible();
    } finally {
      document.documentElement.classList.remove("dark");
      await screen.unmount();
    }
  });

  it("opens inspection from a keyboard-accessible divider using friendly model names", async () => {
    const marker = makeContextHandoffMarker({ status: "consumed" });
    const onInspectContextHandoff = vi.fn();
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        onInspectContextHandoff={onInspectContextHandoff}
        timelineEntries={[
          {
            id: marker.id,
            kind: "context-handoff" as const,
            createdAt: marker.createdAt,
            marker,
          },
        ]}
      />,
    );

    try {
      const divider = page.getByRole("button", {
        name: /Context handoff from Codex Work GPT-5.6 Sol, Local Provider .* to Claude Work Fable 5\. Completed/,
      });
      await expect.element(divider).toBeVisible();
      const dividerElement = divider.element();
      expect(dividerElement.textContent).toContain("Fable 5");
      expect(dividerElement.textContent).not.toContain("claude-fable-5");
      const timelineRow = dividerElement.closest<HTMLElement>(
        '[data-timeline-row-kind="context-handoff"]',
      );
      expect(timelineRow).not.toBeNull();
      const dividerRect = dividerElement.getBoundingClientRect();
      const rowRect = timelineRow!.getBoundingClientRect();
      // The words start with the text around them, over a rule to the end of the column.
      expect(rowRect.width - dividerRect.width).toBeLessThanOrEqual(9);
      const label = dividerElement.firstElementChild!.getBoundingClientRect();
      expect(Math.abs(label.left - dividerRect.left)).toBeLessThanOrEqual(1);
      expect(getComputedStyle(dividerElement, "::after").height).toBe("1px");
      await userEvent.click(divider);
      expect(onInspectContextHandoff).toHaveBeenCalledWith(marker, expect.any(HTMLButtonElement));
    } finally {
      await screen.unmount();
    }
  });

  it("shows a folder relocation as a fresh session with a retry hint, still inspectable", async () => {
    const sameModel = makeContextHandoffMarker().target;
    const continued = makeContextHandoffMarker({
      id: "context-handoff:relocated",
      handoffId: ContextHandoffId.make("handoff-relocated"),
      reason: "cwd-relocation",
      status: "consumed",
      sources: [sameModel],
      target: sameModel,
    });
    const failed = makeContextHandoffMarker({
      id: "context-handoff:relocation-failed",
      handoffId: ContextHandoffId.make("handoff-relocation-failed"),
      createdAt: "2026-04-13T12:05:00.000Z",
      reason: "cwd-relocation",
      status: "failed",
      error: "The fresh session could not start",
      sources: [sameModel],
      target: sameModel,
    });
    const onInspectContextHandoff = vi.fn();
    const screen = await render(
      <div style={{ width: 320 }}>
        <MessagesTimeline
          {...buildProps()}
          onInspectContextHandoff={onInspectContextHandoff}
          timelineEntries={[continued, failed].map((marker) => ({
            id: marker.id,
            kind: "context-handoff" as const,
            createdAt: marker.createdAt,
            marker,
          }))}
        />
      </div>,
    );

    try {
      const continuedDivider = page.getByRole("button", {
        name: "Continued in a fresh session in the new folder",
        exact: true,
      });
      await expect.element(continuedDivider).toBeVisible();
      expect(continuedDivider.element().textContent).not.toContain("Fable 5");
      expect(continuedDivider.element().querySelector(".lucide-arrow-right")).toBeNull();

      const failedDivider = page.getByRole("button", {
        name: "Fresh session in the new folder. Failed: The fresh session could not start. Send your message again to retry",
      });
      await expect.element(failedDivider).toBeVisible();
      await expect
        .element(page.getByText("Send your message again to retry.", { exact: true }))
        .toBeVisible();
      const failedElement = failedDivider.element();
      expect(failedElement.dataset.contextHandoffReason).toBe("cwd-relocation");
      expect(failedElement.scrollWidth).toBeLessThanOrEqual(failedElement.clientWidth);

      await userEvent.click(failedDivider);
      expect(onInspectContextHandoff).toHaveBeenCalledWith(failed, expect.any(HTMLButtonElement));
    } finally {
      await screen.unmount();
    }
  });

  it("shows missing native history as a fresh session that says why, still inspectable", async () => {
    const sameModel = makeContextHandoffMarker().target;
    const continued = makeContextHandoffMarker({
      id: "context-handoff:history-gone",
      handoffId: ContextHandoffId.make("handoff-history-gone"),
      reason: "native-history-unavailable",
      status: "consumed",
      sources: [sameModel],
      target: sameModel,
    });
    const onInspectContextHandoff = vi.fn();
    const screen = await render(
      <div style={{ width: 320 }}>
        <MessagesTimeline
          {...buildProps()}
          onInspectContextHandoff={onInspectContextHandoff}
          timelineEntries={[
            {
              id: continued.id,
              kind: "context-handoff" as const,
              createdAt: continued.createdAt,
              marker: continued,
            },
          ]}
        />
      </div>,
    );

    try {
      const divider = page.getByRole("button", {
        name: "Continued in a fresh session",
        exact: true,
      });
      await expect.element(divider).toBeVisible();
      const element = divider.element();
      expect(element.dataset.contextHandoffReason).toBe("native-history-unavailable");
      expect(element.querySelector(".lucide-history")).not.toBeNull();
      expect(element.textContent).not.toContain("Fable 5");
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);

      await userEvent.hover(divider);
      await expect
        .element(
          page.getByText(
            "The provider no longer has this conversation's history, so a fresh session received the conversation's context.",
          ),
        )
        .toBeVisible();

      await userEvent.click(divider);
      expect(onInspectContextHandoff).toHaveBeenCalledWith(
        continued,
        expect.any(HTMLButtonElement),
      );
    } finally {
      await screen.unmount();
    }
  });

  it("renders activity rows instead of the empty placeholder when a thread has non-message timeline data", async () => {
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          {
            id: "work-1",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "work-1",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "thinking",
              detail: "Inspecting repository state",
              tone: "thinking",
            },
          },
        ]}
      />,
    );

    try {
      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("shimmers over a Thinking label, and over nothing else, until work settles", async () => {
    const props = buildProps();
    const screen = await render(<MessagesTimeline {...props} isWorking timelineEntries={[]} />);

    try {
      const thinking = page.getByText("Thinking", { exact: true });
      await expect.element(thinking).toBeVisible();

      // One line moves while the agent thinks, 20 times a second; the header's seconds just change.
      await expect.poll(() => document.getAnimations().length).toBe(1);
      const [shimmer] = document.getAnimations();
      expect((shimmer!.effect as KeyframeEffect).target).toBe(
        thinking.element().closest(".timeline-shimmer"),
      );
      expect(shimmer!.effect!.getComputedTiming()).toMatchObject({
        duration: 2_000,
        easing: "linear",
        iterations: Number.POSITIVE_INFINITY,
      });

      await screen.rerender(<MessagesTimeline {...props} isWorking={false} timelineEntries={[]} />);

      await expect.element(thinking).not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });

  it("disables the status pulse and ping under reduced motion", async () => {
    await cdpSession().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    let screen: Awaited<ReturnType<typeof render>> | null = null;

    try {
      await vi.waitFor(() => {
        expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
      });

      screen = await render(
        <div>
          <span data-testid="status-pulse-probe" className="animate-status-pulse" />
          <span data-testid="status-ping-probe" className="animate-status-ping" />
          <MessagesTimeline {...buildProps()} isWorking timelineEntries={[]} />
        </div>,
      );

      const thinking = page.getByText("Thinking", { exact: true });
      await expect.element(thinking).toBeVisible();

      expect(getComputedStyle(page.getByTestId("status-pulse-probe").element()).animationName).toBe(
        "none",
      );
      expect(getComputedStyle(page.getByTestId("status-ping-probe").element()).animationName).toBe(
        "none",
      );
      const line = getComputedStyle(thinking.element().closest(".timeline-shimmer")!);
      expect(line.animationName).toBe("none");
      expect(line.maskImage).toBe("none");
    } finally {
      await cdpSession().send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "" }],
      });
      await vi.waitFor(() => {
        expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(false);
      });
      await screen?.unmount();
    }
  });

  it("hides the transcript scrollbar so the content column never shifts width", async () => {
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          {
            id: "work-1",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "work-1",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "thinking",
              detail: "Inspecting repository state",
              tone: "thinking",
            },
          },
        ]}
      />,
    );

    try {
      const list = document.querySelector<HTMLElement>('[data-testid="legend-list"]');
      expect(list).not.toBeNull();
      expect(list!.className).toContain("[scrollbar-width:none]");
      expect(getComputedStyle(list!).scrollbarWidth).toBe("none");
      // No gutter to reserve once the scrollbar is gone, so the visible width
      // stays put whether or not the transcript overflows.
      expect(list!.offsetWidth - list!.clientWidth).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it("previews, highlights, and navigates user turns from the desktop minimap", async () => {
    getStateSpy.mockReturnValue({
      isAtEnd: false,
      scroll: 0,
      scrollLength: 250,
      positionAtIndex: (index: number) => index * 100,
      sizeAtIndex: () => 80,
    });

    const makeMessageEntry = (
      rowId: string,
      messageId: string,
      role: "user" | "assistant",
      text: string,
      seconds: number,
    ) => ({
      id: rowId,
      kind: "message" as const,
      createdAt: `2026-07-24T12:00:0${seconds}.000Z`,
      message: {
        id: MessageId.make(messageId),
        role,
        text,
        createdAt: `2026-07-24T12:00:0${seconds}.000Z`,
        streaming: false,
      },
    });

    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          makeMessageEntry("user-row-1", "user-1", "user", "First request", 0),
          makeMessageEntry("assistant-row-1", "assistant-1", "assistant", "First response", 1),
          makeMessageEntry("user-row-2", "user-2", "user", "Second request", 2),
          makeMessageEntry("assistant-row-2", "assistant-2", "assistant", "Second response", 3),
          makeMessageEntry("user-row-3", "user-3", "user", "Third request", 4),
        ]}
      />,
    );

    try {
      const minimap = document.querySelector<HTMLElement>('[data-testid="timeline-minimap"]');
      const hitStrip = document.querySelector<HTMLButtonElement>(
        '[data-testid="timeline-minimap-hit-strip"]',
      );
      expect(minimap).not.toBeNull();
      expect(hitStrip).not.toBeNull();
      expect(minimap!.className).toContain("hidden");
      expect(minimap!.className).toContain("[@media(pointer:fine)]:block");
      expect(minimap!.className).toContain("opacity-100");
      expect(minimap!.className).not.toContain("opacity-0");

      await vi.waitFor(() => {
        const strips = Array.from(document.querySelectorAll<HTMLElement>("[data-minimap-strip]"));
        expect(strips.map((strip) => strip.dataset.inView)).toEqual(["true", "true", "false"]);
      });

      // The class gate above is the desktop contract; from here the test drives
      // pointer/keyboard interaction, which needs a real layout box. Device-less
      // CI reports `pointer: none`, so `[@media(pointer:fine)]` never matches
      // there and the container stays `display: none` — collapsing every rect to
      // zero and stranding the pointer-to-index math. Force the desktop
      // presentation so the interaction leg runs on every platform.
      minimap!.style.display = "block";

      const hitStripRect = hitStrip!.getBoundingClientRect();
      hitStrip!.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientY: hitStripRect.top + hitStripRect.height / 2,
        }),
      );

      await vi.waitFor(() => {
        const preview = document.querySelector<HTMLElement>("[data-minimap-preview]");
        expect(preview?.textContent).toContain("Second request");
        expect(preview?.textContent).toContain("Second response");
      });

      hitStrip!.focus();
      hitStrip!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" }));
      await vi.waitFor(() => {
        expect(hitStrip!.getAttribute("aria-label")).toBe("Jump to message: Third request");
      });
      hitStrip!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));

      await vi.waitFor(() => {
        expect(scrollToIndexSpy).toHaveBeenCalledWith({
          index: 4,
          animated: true,
          viewOffset: 24,
        });
      });
    } finally {
      await screen.unmount();
    }
  });

  it("renders user message bubbles with borderless soft chrome", async () => {
    await page.viewport(1200, 800);
    const userMessageId = MessageId.make("message-user-1");
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        revertTurnCountByUserMessageId={new Map([[userMessageId, 1]])}
        timelineEntries={[
          {
            id: "message-1",
            kind: "message",
            createdAt: "2026-04-13T12:00:00.000Z",
            message: {
              id: userMessageId,
              role: "user",
              text: "Apply the cleaner chrome",
              createdAt: "2026-04-13T12:00:00.000Z",
              streaming: false,
            },
          },
        ]}
      />,
    );

    try {
      await expect.element(page.getByText("Apply the cleaner chrome")).toBeVisible();
      const userBubble = document.querySelector<HTMLElement>("[data-user-message-bubble]");

      expect(userBubble).not.toBeNull();
      const bubbleStyle = getComputedStyle(userBubble!);
      expect(bubbleStyle.borderRadius).toBe("20px");
      expect(bubbleStyle.padding).toBe("9px 15px");
      expect(bubbleStyle.borderWidth).toBe("0px");
      expect(bubbleStyle.boxShadow).toBe("none");

      const copyButton = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy message"]',
      );
      const revertButton = document.querySelector<HTMLButtonElement>(
        'button[title="Edit from here"]',
      );
      // Away from the phone tier, which the page's new width ends a moment later.
      const readAloud = await vi.waitFor(() => {
        const button = copyButton!.parentElement!.querySelector('button[aria-label="Read aloud"]');
        expect(button).not.toBeNull();
        return button;
      });
      // One tight row that the time stands level with.
      const row = [copyButton, revertButton, readAloud].map((button) =>
        button!.getBoundingClientRect(),
      );
      const time = copyButton!.parentElement!.nextElementSibling!.getBoundingClientRect();
      for (const box of row) {
        expect(box.top + box.height / 2).toBeCloseTo(time.top + time.height / 2, 0);
      }
      expect(row[1]!.left - row[0]!.right).toBeLessThanOrEqual(2);
      expect(row[2]!.left - row[1]!.right).toBeLessThanOrEqual(2);
      expect(time.left - row[2]!.right).toBeLessThanOrEqual(8);

      for (const button of [copyButton, revertButton]) {
        expect(button).not.toBeNull();
        expect(button!.className).toContain("border-0");
        expect(button!.className).toContain("bg-transparent");
        expect(button!.className).toContain("hover:bg-foreground/8");
        expect(button!.className).not.toContain("border-input");
      }
    } finally {
      await screen.unmount();
    }
  });

  it("puts sent images over the bubble, and keeps them in it on the phone tier", async () => {
    const entry = (id: string, text: string) => ({
      id,
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      message: {
        id: MessageId.make(id),
        role: "user" as const,
        text,
        createdAt: "2026-04-13T12:00:00.000Z",
        streaming: false,
        attachments: [
          {
            type: "image" as const,
            id: `${id}-image`,
            name: `${id}.png`,
            mimeType: "image/gif",
            sizeBytes: 10,
            previewUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
          },
        ],
      },
    });
    const bubbles = () => document.querySelectorAll("[data-user-message-bubble]");
    for (const tier of ["desktop", "phone"] as const) {
      useTierOverrideStore.setState({ override: tier });
      const stopTier = syncDocumentPresentationTier();
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[entry("worded", "Like this one"), entry("wordless", "")]}
        />,
      );
      try {
        await expect
          .element(page.getByRole("button", { name: "Preview worded.png" }))
          .toBeVisible();
        // An image alone needs no bubble.
        expect(bubbles()).toHaveLength(tier === "desktop" ? 1 : 2);
        expect(bubbles()[0]!.querySelector("img") === null).toBe(tier === "desktop");
        expect(document.querySelectorAll("[data-sent-images]")).toHaveLength(
          tier === "desktop" ? 2 : 0,
        );
      } finally {
        await screen.unmount();
        stopTier();
        useTierOverrideStore.setState({ override: null });
      }
    }
  });

  it("snaps to the bottom when timeline rows appear after an initially empty render", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const props = buildProps();
    const screen = await render(<MessagesTimeline {...props} timelineEntries={[]} />);

    try {
      await expect
        .element(page.getByText("Thinking · Inspecting repository state"))
        .not.toBeInTheDocument();

      await screen.rerender(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            {
              id: "work-1",
              kind: "work",
              createdAt: "2026-04-13T12:00:00.000Z",
              entry: {
                id: "work-1",
                createdAt: "2026-04-13T12:00:00.000Z",
                label: "thinking",
                detail: "Inspecting repository state",
                tone: "thinking",
              },
            },
          ]}
        />,
      );

      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
      expect(props.onIsAtEndChange).toHaveBeenCalledWith(true);
      expect(scrollToEndSpy).toHaveBeenCalledWith({ animated: false });
      expect(requestAnimationFrameSpy).toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("never reports away-from-end for a transcript too short to scroll", async () => {
    setScrollMetrics({ scrollTop: 0, scrollHeight: 400, clientHeight: 800 });

    const props = buildProps();
    const screen = await render(<MessagesTimeline {...props} timelineEntries={THINKING_ENTRIES} />);

    try {
      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
      expect(props.onIsAtEndChange).toHaveBeenCalledWith(true);
      expect(props.onIsAtEndChange).not.toHaveBeenCalledWith(false);
    } finally {
      await screen.unmount();
    }
  });

  it("reports away-from-end while the transcript is scrolled up", async () => {
    setScrollMetrics({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 });

    const props = buildProps();
    const screen = await render(<MessagesTimeline {...props} timelineEntries={THINKING_ENTRIES} />);

    try {
      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
      expect(props.onIsAtEndChange).toHaveBeenCalledWith(false);
    } finally {
      await screen.unmount();
    }
  });

  it("gates automatic end pinning with the explicit live-follow latch", async () => {
    const props = buildProps();
    const screen = await render(
      <MessagesTimeline {...props} liveFollowEnabled={false} timelineEntries={THINKING_ENTRIES} />,
    );

    try {
      const list = page.getByTestId("legend-list");
      expect(list.element().dataset.maintainScrollAtEnd).toBe("false");

      await screen.rerender(
        <MessagesTimeline {...props} liveFollowEnabled timelineEntries={THINKING_ENTRIES} />,
      );
      expect(list.element().dataset.maintainScrollAtEnd).toBe("true");
    } finally {
      await screen.unmount();
    }
  });

  it("breaks live follow on upward navigation and rearms only at a user-reached end", async () => {
    const scrollNode = setScrollMetrics({ scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 });
    const onManualNavigation = vi.fn();
    const onUserReachedEnd = vi.fn();
    const props = buildProps();
    const screen = await render(
      <MessagesTimeline
        {...props}
        timelineEntries={THINKING_ENTRIES}
        onManualNavigation={onManualNavigation}
        onUserReachedEnd={onUserReachedEnd}
      />,
    );

    try {
      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
      onUserReachedEnd.mockClear();
      latestLegendOnScroll?.();
      expect(onUserReachedEnd).not.toHaveBeenCalled();

      await vi.waitFor(() => {
        scrollNode.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
        expect(onManualNavigation).toHaveBeenCalled();
      });

      Object.defineProperty(scrollNode, "scrollTop", { value: 1050, configurable: true });
      latestLegendOnScroll?.();
      expect(onUserReachedEnd).not.toHaveBeenCalled();

      scrollNode.dispatchEvent(new WheelEvent("wheel", { deltaY: 80 }));
      Object.defineProperty(scrollNode, "scrollTop", { value: 1200, configurable: true });
      latestLegendOnScroll?.();
      expect(onUserReachedEnd).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });

  it("brings a linked message into view once and lets a streaming reply update freely", async () => {
    scrollToIndexSpy.mockReset();
    const onManualNavigation = vi.fn();
    const targetId = MessageId.make("linked-target");
    const entriesWithReply = (text: string) => [
      {
        id: "linked-target-entry",
        kind: "message" as const,
        createdAt: "2026-09-02T12:00:00.000Z",
        message: {
          id: targetId,
          role: "assistant" as const,
          text: "The linked answer",
          createdAt: "2026-09-02T12:00:00.000Z",
          completedAt: "2026-09-02T12:00:01.000Z",
          streaming: false,
        },
      },
      {
        id: "streaming-entry",
        kind: "message" as const,
        createdAt: "2026-09-02T12:01:00.000Z",
        message: {
          id: MessageId.make("streaming-reply"),
          role: "assistant" as const,
          text,
          createdAt: "2026-09-02T12:01:00.000Z",
          streaming: true,
        },
      },
    ];
    const props = { ...buildProps(), onManualNavigation, targetMessageId: targetId };
    const screen = await render(
      <MessagesTimeline {...props} isWorking timelineEntries={entriesWithReply("Stream")} />,
    );
    const targetRow = () =>
      document
        .querySelector<HTMLElement>('[data-message-id="linked-target"]')!
        .closest("[data-timeline-row-kind]")!;

    try {
      await vi.waitFor(() => expect(scrollToIndexSpy).toHaveBeenCalledTimes(1));
      expect(onManualNavigation).toHaveBeenCalledTimes(1);
      await vi.waitFor(() =>
        expect(targetRow().getAttribute("data-message-highlighted")).toBe("true"),
      );

      // Streamed deltas past the highlight's lifetime: no pull back, and the highlight ends.
      let text = "Stream";
      const streamUntil = Date.now() + 2_400;
      while (Date.now() < streamUntil) {
        text += " more";
        await screen.rerender(
          <MessagesTimeline {...props} isWorking timelineEntries={entriesWithReply(text)} />,
        );
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await expect.element(page.getByText(text)).toBeVisible();
      expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
      expect(onManualNavigation).toHaveBeenCalledTimes(1);
      expect(targetRow().hasAttribute("data-message-highlighted")).toBe(false);

      // A new request for the same message (search's next press) is revealed again.
      await screen.rerender(
        <MessagesTimeline
          {...props}
          isWorking
          targetMessageRequestId={1}
          timelineEntries={entriesWithReply(text)}
        />,
      );
      await vi.waitFor(() => expect(scrollToIndexSpy).toHaveBeenCalledTimes(2));
    } finally {
      await screen.unmount();
    }
  });

  it("re-checks the bottom when the measured content size settles", async () => {
    // Estimated row sizes overflow the viewport on the first pass...
    setScrollMetrics({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 });

    const props = buildProps();
    const screen = await render(<MessagesTimeline {...props} timelineEntries={THINKING_ENTRIES} />);

    try {
      await expect.element(page.getByText("Thinking · Inspecting repository state")).toBeVisible();
      expect(props.onIsAtEndChange).toHaveBeenLastCalledWith(false);

      // ...and the real measurement lands well under it. No scroll event
      // follows, so the content-size listener is what has to re-decide.
      setScrollMetrics({ scrollTop: 0, scrollHeight: 400, clientHeight: 800 });
      expect(sizeListeners.size).toBeGreaterThan(0);
      for (const listener of sizeListeners) {
        listener();
      }

      expect(props.onIsAtEndChange).toHaveBeenLastCalledWith(true);
    } finally {
      await screen.unmount();
    }
  });

  it("streams a live edit as an Editing step that settles with its diff", async () => {
    const turnId = TurnId.make("turn-1");
    const editEntry = {
      id: "work-1",
      kind: "work" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      entry: {
        id: "work-1",
        createdAt: "2026-04-13T12:00:00.000Z",
        label: "File change",
        tone: "tool" as const,
        itemType: "file_change" as const,
        requestKind: "file-change" as const,
        changedFiles: ["src/app.ts"],
        changedFileStats: [{ path: "src/app.ts", additions: 255, deletions: 12 }],
        turnId,
      },
    };
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        activeTurnId={turnId}
        isWorking
        timelineEntries={[editEntry]}
      />,
    );
    const step = () => document.querySelector<HTMLElement>("[data-chapter-step-kind='edit']");

    try {
      await expect.element(page.getByText("Editing src/app.ts", { exact: true })).toBeVisible();
      expect(step()?.dataset.chapterStepStatus).toBe("running");
      // Stats of an edit still in flight are not reported anywhere yet.
      await expect.element(page.getByText("+255")).not.toBeInTheDocument();

      await screen.rerender(
        <MessagesTimeline
          {...buildProps()}
          activeTurnId={turnId}
          isWorking
          timelineEntries={[{ ...editEntry, entry: { ...editEntry.entry, completed: true } }]}
        />,
      );

      await expect.element(page.getByText("Edited src/app.ts", { exact: true })).toBeVisible();
      expect(step()?.dataset.chapterStepStatus).toBe("completed");
      await expect.element(page.getByText("+255").first()).toBeVisible();
      await expect.element(page.getByText("−12").first()).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("lifts the running step out of the finished ones and keeps it mounted", async () => {
    const turnId = TurnId.make("turn-ticker");
    // Real activities through the real projection: every lifecycle event of a
    // tool call carries its own activity id, which is what used to re-key the
    // step (a remount, plus a ghost copy collapsing in the leaving slot).
    const command = (id: string, kind: string, callId: string, second: number, text: string) =>
      ({
        id,
        kind,
        tone: "tool",
        summary: "Ran command",
        payload: { itemType: "command_execution", providerItemId: callId, detail: text },
        turnId,
        createdAt: `2026-04-13T12:00:${String(second).padStart(2, "0")}.000Z`,
      }) as unknown as OrchestrationThreadActivity;
    const commentary = {
      id: MessageId.make("message-ticker"),
      role: "assistant",
      text: "Checking the sidebar before mocking it up.",
      turnId,
      createdAt: "2026-04-13T12:00:01.000Z",
      completedAt: "2026-04-13T12:00:01.000Z",
      streaming: false,
    } as ChatMessage;
    const timelineFor = (activities: OrchestrationThreadActivity[]) =>
      deriveTimelineEntries(
        [commentary],
        [],
        deriveThreadActivityViewModel(activities, turnId).workLogEntries,
      );
    const props = {
      ...buildProps(),
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: turnId,
      latestTurn: {
        turnId,
        state: "running" as const,
        startedAt: "2026-04-13T12:00:00.000Z",
        completedAt: null,
      },
      activeTurnStartedAt: "2026-04-13T12:00:00.000Z",
    };
    const settled = [
      command("a-start", "tool.updated", "call-a", 2, "rg -n one src"),
      command("a-done", "tool.completed", "call-a", 3, "rg -n one src"),
      command("b-start", "tool.updated", "call-b", 4, "rg -n two src"),
      command("b-done", "tool.completed", "call-b", 5, "rg -n two src"),
      command("c-start", "tool.updated", "call-c", 6, "rg -n three src"),
      command("c-done", "tool.completed", "call-c", 7, "rg -n three src"),
    ];
    const screen = await render(
      <MessagesTimeline {...props} timelineEntries={timelineFor(settled)} />,
    );
    const liveSteps = () => [
      ...document.querySelectorAll<HTMLElement>(
        "[data-chapter-live-steps] [data-chapter-step-kind]",
      ),
    ];
    const thinking = page.getByText("Thinking", { exact: true });

    try {
      const summary = (text: string) => page.getByRole("button", { name: text, exact: true });
      await expect.element(summary("Searched 3 times")).toBeVisible();
      await expect.element(thinking).toBeVisible();
      expect(liveSteps()).toHaveLength(0);

      const started = [
        ...settled,
        command("d-start", "tool.updated", "call-d", 8, "bun run build"),
      ];
      await screen.rerender(<MessagesTimeline {...props} timelineEntries={timelineFor(started)} />);
      // What runs now takes the place of the thinking line.
      await expect.poll(() => liveSteps().length).toBe(1);
      await expect.element(thinking).not.toBeInTheDocument();
      const running = liveSteps()[0]!;
      expect(running.dataset.chapterStepStatus).toBe("running");
      expect(document.getAnimations()).toHaveLength(1);

      // Output streams in: still the same row.
      const update = command("d-update", "tool.updated", "call-d", 9, "bun run build");
      const streamed = [
        ...started,
        {
          ...update,
          payload: { ...(update.payload as object), data: { rawOutput: { stdout: "one" } } },
        } as OrchestrationThreadActivity,
      ];
      await screen.rerender(
        <MessagesTimeline {...props} timelineEntries={timelineFor(streamed)} />,
      );
      expect(liveSteps()).toEqual([running]);

      // Done, it joins the line of finished calls, which opens onto all of them.
      const done = [
        ...streamed,
        command("d-done", "tool.completed", "call-d", 10, "bun run build"),
      ];
      await screen.rerender(<MessagesTimeline {...props} timelineEntries={timelineFor(done)} />);
      const all = summary("Searched 3 times, ran 1 command");
      await expect.element(all).toBeVisible();
      expect(liveSteps()).toHaveLength(0);
      await all.click();
      await expect.poll(() => document.querySelectorAll("[data-chapter-step-kind]").length).toBe(4);
    } finally {
      await screen.unmount();
    }
  });

  it("aligns standard and file-edit tools to one compact base row", async () => {
    const props = buildProps();
    const screen = await render(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          {
            id: "command-entry",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "command",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "Command",
              command: "bun typecheck",
              tone: "tool",
            },
          },
        ]}
      />,
    );

    try {
      const standardRow = document.querySelector<HTMLElement>(
        "[data-tool-entry-kind='expandable']",
      );
      const standardIcon = standardRow?.querySelector<HTMLElement>("[data-work-entry-icon='true']");
      expect(standardRow).not.toBeNull();
      expect(standardIcon).not.toBeNull();
      const standardRect = standardRow!.getBoundingClientRect();
      const standardIconRect = standardIcon!.getBoundingClientRect();
      expect(standardRect.height).toBe(30);

      await screen.rerender(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            {
              id: "single-edit-entry",
              kind: "work",
              createdAt: "2026-04-13T12:00:01.000Z",
              entry: {
                id: "single-edit",
                createdAt: "2026-04-13T12:00:01.000Z",
                label: "File change",
                tone: "tool",
                itemType: "file_change",
                requestKind: "file-change",
                changedFiles: ["src/app.ts"],
                changedFileStats: [{ path: "src/app.ts", additions: 2, deletions: 1 }],
                completed: true,
              },
            },
          ]}
        />,
      );

      const singleEditRow = document.querySelector<HTMLElement>(
        "[data-tool-entry-kind='file-edit']",
      );
      const singleEditIcon = singleEditRow?.querySelector<HTMLElement>(
        "[data-work-entry-icon='true']",
      );
      expect(singleEditRow).not.toBeNull();
      expect(singleEditIcon).not.toBeNull();
      const singleEditRect = singleEditRow!.getBoundingClientRect();
      const singleEditIconRect = singleEditIcon!.getBoundingClientRect();
      expect(singleEditRect.height).toBe(standardRect.height);
      expect(singleEditIconRect.left).toBe(standardIconRect.left);

      await screen.rerender(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            {
              id: "multi-edit-entry",
              kind: "work",
              createdAt: "2026-04-13T12:00:02.000Z",
              entry: {
                id: "multi-edit",
                createdAt: "2026-04-13T12:00:02.000Z",
                label: "File change",
                tone: "tool",
                itemType: "file_change",
                requestKind: "file-change",
                changedFiles: ["src/app.ts", "src/router.ts", "src/styles.css"],
                changedFileStats: [
                  { path: "src/app.ts", additions: 2, deletions: 1 },
                  { path: "src/router.ts", additions: 4, deletions: 0 },
                  { path: "src/styles.css", additions: 1, deletions: 2 },
                ],
                completed: true,
              },
            },
          ]}
        />,
      );

      const multiEditRow = document.querySelector<HTMLElement>(
        "[data-tool-entry-kind='file-edit']",
      );
      expect(multiEditRow).not.toBeNull();
      expect(multiEditRow!.getBoundingClientRect().height).toBeGreaterThan(standardRect.height);
      await expect.element(page.getByText("app.ts")).toBeVisible();
      await expect.element(page.getByText("router.ts")).toBeVisible();
      await expect.element(page.getByText("styles.css")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps failed commands collapsed with only a red failure icon", async () => {
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          {
            id: "failed-command-entry",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "failed-command",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "Command",
              command: "bun run missing-script",
              output: "error: Script not found",
              exitCode: 1,
              completed: true,
              tone: "tool",
            },
          },
        ]}
      />,
    );

    try {
      const row = document.querySelector<HTMLElement>("[data-tool-entry-kind='expandable']");
      const icon = row?.querySelector<HTMLElement>("[data-work-entry-icon='true']");
      const label = row?.querySelector<HTMLElement>("[data-work-entry-display-text='true']");

      expect(row).not.toBeNull();
      expect(row!.getAttribute("aria-expanded")).toBe("false");
      expect(icon?.querySelector(".lucide-circle-alert")).not.toBeNull();
      expect(icon?.className).toContain("text-destructive-foreground");
      expect(label?.className).not.toContain("text-destructive-foreground");
      await expect.element(page.getByText("error: Script not found")).not.toBeInTheDocument();

      await row!.click();
      await expect.element(page.getByText("error: Script not found")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("shows a device tool call with a device icon and its action", async () => {
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          {
            id: "device-tap-entry",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "device-tap",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "MCP tool call",
              toolTitle: "MCP tool call",
              detail: 'mcp__ryco_device__device: {"action":"tap","ref":"@e5","label":"Sign in"}',
              itemType: "mcp_tool_call",
              deviceTool: {
                name: "mcp__ryco_device__device",
                input: { action: "tap", ref: "@e5", label: "Sign in" },
              },
              output: "settled: true",
              completed: true,
              tone: "tool",
            },
          },
        ]}
      />,
    );

    try {
      const row = document.querySelector<HTMLElement>("[data-tool-entry-kind='expandable']");
      const icon = row?.querySelector<HTMLElement>("[data-work-entry-icon='true']");
      const label = row?.querySelector<HTMLElement>("[data-work-entry-display-text='true']");

      expect(icon?.querySelector(".lucide-smartphone")).not.toBeNull();
      expect(label?.textContent).toMatch(/^Tapped @e5 "Sign in"/);
      expect(label?.textContent).not.toContain("mcp__ryco_device__device");
    } finally {
      await screen.unmount();
    }
  });

  it("shows a runtime notice's body with its line breaks and no empty-output note", async () => {
    const body = "Usage: 42% of the weekly limit\n  Resets Monday 09:00";
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          {
            id: "notice-entry",
            kind: "work",
            createdAt: "2026-04-13T12:00:00.000Z",
            entry: {
              id: "notice",
              createdAt: "2026-04-13T12:00:00.000Z",
              label: "Command output",
              detail: body,
              tone: "info",
            },
          },
        ]}
      />,
    );

    try {
      const row = document.querySelector<HTMLElement>("[data-tool-entry-kind='expandable']");
      expect(row).not.toBeNull();
      await row!.click();
      const detail = await vi.waitFor(() => {
        const block = document.querySelector<HTMLElement>('[data-work-entry-detail="true"]');
        expect(block).not.toBeNull();
        return block!;
      });
      expect(detail.textContent).toBe(body);
      expect(getComputedStyle(detail).whiteSpace).toBe("pre-wrap");
      // A notice has no output to miss: the panel does not claim one was lost.
      await expect.element(page.getByText("No output was captured.")).not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });

  it("loads the full output of a previewed tool payload when its row expands", async () => {
    resetActivityPayloadAtomsForTests();
    let attempts = 0;
    const requests: Array<{ threadId: string; activityId: string }> = [];
    let fail = true;
    const read = async (input: { threadId: string; activityId: string }) => {
      attempts += 1;
      requests.push(input);
      if (fail) throw new Error("relay dropped");
      return {
        activityId: input.activityId,
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              type: "commandExecution",
              aggregatedOutput: "line one\nline two\nthe complete tail",
              exitCode: 3,
            },
          },
        },
        fullBytes: 900_000,
        truncated: false,
      };
    };
    __setEnvironmentApiOverrideForTests(EnvironmentId.make("environment-local"), {
      orchestration: { getActivityPayload: read },
    } as never);
    const screen = await render(
      <AppAtomRegistryProvider>
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            {
              id: "previewed-command-entry",
              kind: "work",
              createdAt: "2026-04-13T12:00:00.000Z",
              entry: {
                id: "previewed-command",
                createdAt: "2026-04-13T12:00:00.000Z",
                label: "Command",
                command: "cat big.log",
                output: "line one…",
                outputPreviewActivityId: "activity-big",
                completed: true,
                tone: "tool",
              },
            },
          ]}
        />
      </AppAtomRegistryProvider>,
    );

    try {
      // Collapsed rows never fetch: the preview is all the row needs.
      expect(attempts).toBe(0);
      const row = document.querySelector<HTMLElement>("[data-tool-entry-kind='expandable']");
      await row!.click();
      await expect.element(page.getByText("Showing a preview.", { exact: false })).toBeVisible();
      await expect.element(page.getByText("line one…", { exact: false })).toBeVisible();
      expect(requests[0]).toEqual({ threadId: "thread-1", activityId: "activity-big" });

      fail = false;
      await page.getByRole("button", { name: "Retry" }).click();
      await expect.element(page.getByText("the complete tail", { exact: false })).toBeVisible();
      await expect.element(page.getByText("Exit code 3", { exact: false })).toBeVisible();
      expect(document.querySelector("[data-work-entry-output-status]")).toBeNull();

      // Collapsing and reopening reuses the fetched payload.
      const fetched = attempts;
      await row!.click();
      await row!.click();
      await expect.element(page.getByText("the complete tail", { exact: false })).toBeVisible();
      expect(attempts).toBe(fetched);
    } finally {
      __resetEnvironmentApiOverridesForTests();
      resetActivityPayloadAtomsForTests();
      await screen.unmount();
    }
  });

  it("reads the whole text of a previewed message on request and copies the whole text", async () => {
    // The row renders from the store; here it only records what would replace the preview.
    const applied: Array<{ messageId: string; text: string }> = [];
    const setWholeMessageText = vi
      .spyOn(useStore.getState(), "setWholeMessageText")
      .mockImplementation((_threadRef, messageId, text) => {
        applied.push({ messageId, text });
      });
    const wholeTexts: Record<string, string> = {
      "message-long-user": "the head of the question and its complete tail",
      "message-long-reply": "the head of the reply and the complete reply tail",
    };
    const requests: Array<{ threadId: string; messageId: string }> = [];
    let fail = true;
    const read = async (input: { threadId: string; messageId: string }) => {
      requests.push(input);
      if (fail) throw new Error("relay dropped");
      const text = wholeTexts[input.messageId] ?? "";
      return { messageId: input.messageId, text, fullLength: text.length, truncated: false };
    };
    __setEnvironmentApiOverrideForTests(EnvironmentId.make("environment-local"), {
      orchestration: { getMessageText: read },
    } as never);
    const copied: string[] = [];
    vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      const blob = await items[0]!.getType("text/plain");
      copied.push(await blob.text());
    });
    const previewMessage = (id: string, role: "user" | "assistant", fullLength: number) => ({
      id: `${id}-entry`,
      kind: "message" as const,
      createdAt: "2026-11-10T12:00:00.000Z",
      message: {
        id: MessageId.make(id),
        role,
        text: role === "user" ? "the head of the question" : "the head of the reply",
        textPreview: { fullLength },
        createdAt: "2026-11-10T12:00:00.000Z",
        streaming: false,
      },
    });
    const screen = await render(
      <AppAtomRegistryProvider>
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            previewMessage("message-long-user", "user", 48_000),
            previewMessage("message-long-reply", "assistant", 52_000),
          ]}
        />
      </AppAtomRegistryProvider>,
    );

    try {
      // A preview shows its head; nothing is read until asked for.
      await expect.element(page.getByText("the head of the reply")).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Show whole message (48,000 characters)" }))
        .toBeVisible();
      expect(requests).toEqual([]);

      await page.getByRole("button", { name: "Show whole message (52,000 characters)" }).click();
      await expect
        .element(page.getByText("Couldn't load the whole message.", { exact: false }))
        .toBeVisible();
      expect(requests[0]).toEqual({ threadId: "thread-1", messageId: "message-long-reply" });

      fail = false;
      await page.getByRole("button", { name: "Retry" }).click();
      // The whole text replaces the preview in the store, which re-renders the row.
      await vi.waitFor(() =>
        expect(applied).toEqual([
          { messageId: "message-long-reply", text: wholeTexts["message-long-reply"] },
        ]),
      );

      // Copying the question, shown as its head, reads and copies the whole text.
      await page.getByRole("button", { name: "Copy message" }).click();
      await vi.waitFor(() => expect(copied).toEqual([wholeTexts["message-long-user"]]));
      expect(requests.at(-1)).toEqual({ threadId: "thread-1", messageId: "message-long-user" });
    } finally {
      setWholeMessageText.mockRestore();
      __resetEnvironmentApiOverridesForTests();
      await screen.unmount();
    }
  });

  it("defers final changed files until the assistant response is complete", async () => {
    const assistantMessageId = MessageId.make("message-assistant-1");
    const turnId = TurnId.make("turn-1");
    const props = {
      ...buildProps(),
      turnDiffSummaryByAssistantMessageId: new Map([
        [
          assistantMessageId,
          {
            turnId,
            completedAt: "2026-04-13T12:00:03.000Z",
            files: [{ path: "src/app.ts", additions: 2, deletions: 1 }],
            assistantMessageId,
          },
        ],
      ]),
    };
    const streamingEntry = {
      id: "message-1",
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      message: {
        id: assistantMessageId,
        role: "assistant" as const,
        text: "Applying changes",
        turnId,
        createdAt: "2026-04-13T12:00:00.000Z",
        streaming: true,
      },
    };
    const screen = await render(<MessagesTimeline {...props} timelineEntries={[streamingEntry]} />);

    try {
      await expect.element(page.getByText("Applying changes")).toBeVisible();
      await expect.element(page.getByText("1 file changed")).not.toBeInTheDocument();

      await screen.rerender(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            {
              ...streamingEntry,
              message: {
                ...streamingEntry.message,
                completedAt: "2026-04-13T12:00:04.000Z",
                streaming: false,
              },
            },
          ]}
        />,
      );

      await expect.element(page.getByText("1 file changed")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps current-turn changed files hidden until the turn is settled", async () => {
    const assistantMessageId = MessageId.make("message-assistant-active");
    const turnId = TurnId.make("turn-active");
    const props = {
      ...buildProps(),
      activeTurnId: turnId,
      activeTurnInProgress: true,
      turnDiffSummaryByAssistantMessageId: new Map([
        [
          assistantMessageId,
          {
            turnId,
            completedAt: "2026-04-13T12:00:03.000Z",
            files: [{ path: "src/live.ts", additions: 8, deletions: 1 }],
            assistantMessageId,
          },
        ],
      ]),
    };
    const timelineEntry = {
      id: "message-active",
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      message: {
        id: assistantMessageId,
        role: "assistant" as const,
        text: "Still finishing the response",
        createdAt: "2026-04-13T12:00:00.000Z",
        completedAt: "2026-04-13T12:00:02.000Z",
        streaming: false,
      },
    };
    const screen = await render(<MessagesTimeline {...props} timelineEntries={[timelineEntry]} />);

    try {
      await expect.element(page.getByText("Still finishing the response")).toBeVisible();
      await expect.element(page.getByText("1 file changed")).not.toBeInTheDocument();

      await screen.rerender(
        <MessagesTimeline
          {...props}
          activeTurnInProgress={false}
          timelineEntries={[timelineEntry]}
        />,
      );

      await expect.element(page.getByText("1 file changed")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("renders only the changed files in view once a huge checkpoint shows all its files", async () => {
    const assistantMessageId = MessageId.make("message-assistant-huge");
    const turnId = TurnId.make("turn-huge");
    const files = Array.from({ length: 2_000 }, (_, index) => ({
      path: `src/file-${index.toString().padStart(4, "0")}.ts`,
      additions: 1,
      deletions: 0,
    }));
    const props = {
      ...buildProps(),
      turnDiffSummaryByAssistantMessageId: new Map([
        [
          assistantMessageId,
          { turnId, completedAt: "2026-04-13T12:00:03.000Z", files, assistantMessageId },
        ],
      ]),
    };
    const entry = {
      id: "message-huge",
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      message: {
        id: assistantMessageId,
        role: "assistant" as const,
        text: "Vendored the dependencies",
        turnId,
        createdAt: "2026-04-13T12:00:00.000Z",
        completedAt: "2026-04-13T12:00:04.000Z",
        streaming: false,
      },
    };
    const fileRows = () => document.querySelectorAll("[data-changed-file-row]");
    const { innerWidth, innerHeight } = window;
    await page.viewport(1_280, 720);
    const screen = await render(
      <div style={{ height: 480 }}>
        <MessagesTimeline {...props} timelineEntries={[entry]} />
      </div>,
    );

    try {
      const line = page.getByRole("button", { name: /2000 files changed/ });
      // The frozen phone tier opens on its list; elsewhere the line stands alone until it is opened.
      await expect.element(line).toHaveAttribute("aria-expanded", "false");
      await line.click();
      await expect.element(line).toHaveAttribute("aria-expanded", "true");
      expect(fileRows()).toHaveLength(6);
      await page.getByText("Show 1994 more files").click();
      await expect.poll(() => fileRows().length).toBeGreaterThan(6);
      expect(fileRows().length).toBeLessThan(60);

      // The transcript scroller, not the row's own overflow-x box, bounds the window.
      const scroller = page.getByTestId("legend-list").element() as HTMLElement;
      expect(scroller.scrollHeight).toBeGreaterThan(2_000 * 28);
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll"));
      await expect.element(page.getByText("src/file-1999.ts")).toBeInTheDocument();
      expect(fileRows().length).toBeLessThan(60);
      await page.getByText("src/file-1999.ts").click();
      expect(props.onOpenTurnDiff).toHaveBeenCalledWith(turnId, "src/file-1999.ts");

      await page.getByText("Show less").click();
      await expect.poll(() => fileRows().length).toBe(6);
    } finally {
      await screen.unmount();
      await page.viewport(innerWidth, innerHeight);
    }
  });

  it("lists a turn's work while it runs and folds it under its results once it settles", async () => {
    const turnId = TurnId.make("turn-activity");
    const commentaryEntry = {
      id: "commentary-entry",
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:04.000Z",
      message: {
        id: MessageId.make("message-commentary"),
        role: "assistant" as const,
        text: "I am checking the current implementation.",
        turnId,
        createdAt: "2026-04-13T12:00:04.000Z",
        streaming: true,
      },
    };
    const runningEntries = [
      commentaryEntry,
      {
        id: "work-entry-1",
        kind: "work" as const,
        createdAt: "2026-04-13T12:00:06.000Z",
        entry: {
          id: "work-1",
          createdAt: "2026-04-13T12:00:06.000Z",
          label: "First command",
          detail: "rg -n Working",
          tone: "tool" as const,
          turnId,
        },
      },
      {
        id: "work-entry-2",
        kind: "work" as const,
        createdAt: "2026-04-13T12:00:08.000Z",
        entry: {
          id: "work-2",
          createdAt: "2026-04-13T12:00:08.000Z",
          label: "Latest command",
          detail: "bun typecheck",
          tone: "tool" as const,
          turnId,
        },
      },
    ];
    const props = {
      ...buildProps(),
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: turnId,
      latestTurn: {
        turnId,
        state: "running" as const,
        startedAt: "2026-04-13T12:00:00.000Z",
        completedAt: null,
      },
      activeTurnStartedAt: "2026-04-13T12:00:00.000Z",
    };
    const screen = await render(<MessagesTimeline {...props} timelineEntries={runningEntries} />);

    try {
      await expect.element(page.getByText(/^Working /)).toBeVisible();
      // A working turn has nothing to fold: its header is plain text.
      expect(document.querySelector("[data-turn-fold-status='running'] button")).toBeNull();
      await expect
        .element(page.getByText("I am checking the current implementation."))
        .toBeVisible();
      await expect.element(page.getByText(/^Latest command/)).toBeVisible();

      const finalEntry = {
        id: "final-entry",
        kind: "message" as const,
        createdAt: "2026-04-13T12:00:39.000Z",
        message: {
          id: MessageId.make("message-final"),
          role: "assistant" as const,
          text: "The redesign is complete.",
          turnId,
          createdAt: "2026-04-13T12:00:39.000Z",
          completedAt: "2026-04-13T12:00:40.000Z",
          streaming: false,
        },
      };
      await screen.rerender(
        <MessagesTimeline
          {...props}
          isWorking={false}
          activeTurnInProgress={false}
          latestTurn={{
            turnId,
            state: "completed",
            startedAt: "2026-04-13T12:00:00.000Z",
            completedAt: "2026-04-13T12:00:40.000Z",
          }}
          timelineEntries={[
            {
              ...commentaryEntry,
              message: {
                ...commentaryEntry.message,
                completedAt: "2026-04-13T12:00:05.000Z",
                streaming: false,
              },
            },
            runningEntries[1]!,
            runningEntries[2]!,
            finalEntry,
          ]}
        />,
      );

      const settledFold = page.getByRole("button", { name: /^Worked 40s/ });
      await expect.element(settledFold).toBeVisible();
      await expect.element(settledFold).toHaveAttribute("aria-expanded", "false");
      expect(settledFold.element().textContent).toContain("2 tool calls");
      await expect.element(page.getByText("The redesign is complete.")).toBeVisible();
      await expect
        .element(page.getByText("I am checking the current implementation."))
        .not.toBeInTheDocument();

      const list = page.getByTestId("legend-list");
      expect(list.element().dataset.maintainScrollAtEnd).toBe("true");
      await settledFold.click();
      await expect.element(settledFold).toHaveAttribute("aria-expanded", "true");
      // What was opened stays where it was clicked: the list lets go of its end.
      expect(list.element().dataset.maintainScrollAtEnd).toBe("false");
      await expect
        .element(page.getByText("I am checking the current implementation."))
        .toBeVisible();
      await expect.element(page.getByText(/^First command/)).not.toBeInTheDocument();

      const steps = page.getByRole("button", { name: "Made 2 tool calls" });
      steps.element().focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByText(/^First command/)).toBeVisible();
      await expect.element(page.getByText(/^Latest command/)).toBeVisible();

      await page.getByRole("button", { name: /First command/ }).click();
      await expect
        .poll(() => document.querySelector("[data-work-entry-detail]")?.textContent)
        .toBe("rg -n Working");

      await steps.click();
      await expect.element(page.getByText(/^First command/)).not.toBeInTheDocument();

      // The next turn's work is followed again.
      await screen.rerender(<MessagesTimeline {...props} timelineEntries={runningEntries} />);
      await expect.element(list).toHaveAttribute("data-maintain-scroll-at-end", "true");
    } finally {
      await screen.unmount();
    }
  });

  it("folds a compaction away with its turn without leaving its room behind", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    const stopTier = syncDocumentPresentationTier();
    const turnId = TurnId.make("turn-compacted");
    const at = (seconds: number) => `2026-04-13T12:00:${String(seconds).padStart(2, "0")}.000Z`;
    const screen = await render(
      <MessagesTimeline
        {...buildProps()}
        latestTurn={{ turnId, state: "completed", startedAt: at(0), completedAt: at(40) }}
        timelineEntries={[
          {
            id: "work-entry",
            kind: "work" as const,
            createdAt: at(6),
            entry: {
              id: "work",
              createdAt: at(6),
              label: "First command",
              detail: "rg -n Working",
              tone: "tool" as const,
              turnId,
            },
          },
          {
            id: "compaction-entry",
            kind: "context-compaction" as const,
            createdAt: at(10),
            marker: {
              id: "compaction",
              activityId: "compaction",
              createdAt: at(10),
              label: "Chat compacted",
              turnId,
              state: "compacted" as const,
              compaction: {
                trigger: "auto" as const,
                tokensBefore: 184_000,
                tokensAfter: 31_000,
                durationMs: null,
                keptMessages: null,
                summary: null,
              },
            },
          },
          {
            id: "final-entry",
            kind: "message" as const,
            createdAt: at(39),
            message: {
              id: MessageId.make("message-final"),
              role: "assistant" as const,
              text: "The redesign is complete.",
              turnId,
              createdAt: at(39),
              completedAt: at(40),
              streaming: false,
            },
          },
        ]}
      />,
    );
    const compaction = () =>
      document.querySelector<HTMLElement>("[data-timeline-row-kind='context-compaction']");

    try {
      const fold = page.getByRole("button", { name: /^Worked 40s/ });
      await fold.click();
      await expect.element(page.getByText("Chat compacted")).toBeVisible();
      await expect.poll(() => document.querySelector("[data-fold-motion]")).toBeNull();
      const open = compaction()!.offsetHeight;
      expect(open).toBeGreaterThan(14);

      // The closing motion at its last moment: whatever still stands there would jump away.
      let left: number | undefined;
      const observer = new MutationObserver(() => {
        const row = compaction();
        const closing = row?.querySelector("[data-fold-motion='closing']");
        if (!row || !closing || left !== undefined) return;
        for (const animation of closing.getAnimations()) animation.finish();
        left = row.offsetHeight;
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      await fold.click();
      await expect.poll(compaction).toBeNull();
      observer.disconnect();
      expect(left).toBe(0);
    } finally {
      await screen.unmount();
      stopTier();
      useTierOverrideStore.setState({ override: null });
    }
  });

  describe("HTML renders", () => {
    const turnId = TurnId.make("turn-render");
    const renderMessageId = MessageId.make("render-message");
    const pageHtml = "<!doctype html><p>Quarterly chart</p>";
    // One thumbnail per appearance, told apart by their bytes.
    const darkThumbnail = "data:image/png;base64,ZGFyaw==";
    const lightThumbnail = "data:image/png;base64,bGlnaHQ=";
    const seedPage = () =>
      __rememberHtmlRenderSourceForTests(
        {
          environmentId: EnvironmentId.make("environment-local"),
          threadId: "thread-1" as never,
          messageId: renderMessageId,
          attachmentId: "thread-1-chart-html",
        },
        pageHtml,
      );
    const entries = [
      {
        id: "user-entry",
        kind: "message" as const,
        createdAt: "2026-09-04T12:00:00.000Z",
        message: {
          id: MessageId.make("user-1"),
          role: "user" as const,
          text: "Chart it",
          turnId: null,
          createdAt: "2026-09-04T12:00:00.000Z",
          streaming: false,
        },
      },
      {
        id: "render-entry",
        kind: "message" as const,
        createdAt: "2026-09-04T12:00:03.000Z",
        message: {
          id: renderMessageId,
          role: "assistant" as const,
          text: " ",
          turnId,
          createdAt: "2026-09-04T12:00:03.000Z",
          completedAt: "2026-09-04T12:00:03.000Z",
          streaming: false,
          attachments: [
            {
              type: "file" as const,
              id: "thread-1-chart-html",
              name: "Quarterly chart.html",
              mimeType: "text/html",
              sizeBytes: 38,
              htmlRender: {
                title: "Quarterly chart",
                height: 240,
                thumbnails: { dark: darkThumbnail, light: lightThumbnail },
              },
            },
          ],
        },
      },
      {
        id: "reply-entry",
        kind: "message" as const,
        createdAt: "2026-09-04T12:00:05.000Z",
        message: {
          id: MessageId.make("reply"),
          role: "assistant" as const,
          text: "Revenue doubled.",
          turnId,
          createdAt: "2026-09-04T12:00:05.000Z",
          completedAt: "2026-09-04T12:00:05.000Z",
          streaming: false,
        },
      },
    ];
    const latestTurn = {
      turnId,
      state: "completed" as const,
      startedAt: "2026-09-04T12:00:00.000Z",
      completedAt: "2026-09-04T12:00:06.000Z",
    };

    async function withTier<T>(tier: "desktop" | "phone", run: () => Promise<T>): Promise<T> {
      if (tier === "phone") await page.viewport(390, 844);
      useTierOverrideStore.setState({ override: tier });
      const stopTier = syncDocumentPresentationTier();
      try {
        return await run();
      } finally {
        useTierOverrideStore.setState({ override: null });
        stopTier();
        if (tier === "phone") await page.viewport(1280, 900);
      }
    }

    it("shows a published page above the reply and keeps its full-size view open past its row", async () => {
      seedPage();
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline {...buildProps()} latestTurn={latestTurn} timelineEntries={entries} />,
        );
        try {
          const rowKinds = () =>
            [...document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")].map(
              (row) => row.dataset.timelineRowKind,
            );
          expect(rowKinds()).toEqual(["message", "html-render", "message"]);
          // The row reserves its height immediately. Its sandboxed frame
          // mounts once the renderer chunk arrives.
          const box = document.querySelector<HTMLElement>("[data-html-render-frame]")!;
          expect(box.style.height).toBe("240px");
          await vi.waitFor(() => {
            const frame = box.querySelector("iframe");
            expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
            expect(frame?.title).toBe("Quarterly chart");
          });

          await page.getByRole("button", { name: "Open full size" }).click();
          await expect.element(page.getByRole("dialog")).toBeVisible();
          // The thread moves on and the row unmounts (as a virtualized row does).
          await screen.rerender(
            <MessagesTimeline
              {...buildProps()}
              latestTurn={latestTurn}
              timelineEntries={entries.filter((entry) => entry.id !== "render-entry")}
            />,
          );
          expect(document.querySelector('[data-timeline-row-kind="html-render"]')).toBeNull();
          await expect.element(page.getByRole("dialog")).toBeVisible();
          await vi.waitFor(() =>
            expect(
              readHtmlRenderFramePageForTests(
                page.getByRole("dialog").element().querySelector("iframe"),
              ),
            ).toBe(pageHtml),
          );
          await page.getByRole("button", { name: "Close", exact: true }).click();
          await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
        } finally {
          await screen.unmount();
        }
      });
    });

    it("opens the page in the workspace panel from its expand button and over the chat from its reply card", async () => {
      seedPage();
      const onOpenHtmlRender = vi.fn();
      const onOpenPage = vi.fn();
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline
            {...buildProps()}
            latestTurn={latestTurn}
            timelineEntries={entries}
            onOpenHtmlRender={onOpenHtmlRender}
          />,
        );
        try {
          // The reply ends with a card for the page, its thumbnail in the
          // reader's (dark) appearance.
          const reply = document.querySelector<HTMLElement>('[data-message-id="reply"]')!;
          const card = reply.querySelector<HTMLButtonElement>("[data-html-render-card]")!;
          expect(card.getAttribute("aria-label")).toBe("Open Quarterly chart");
          const image = card.querySelector("img")!;
          expect(image.getAttribute("src")).toBe(darkThumbnail);
          expect(image.alt).toBe("");
          const box = image.getBoundingClientRect();
          expect([box.width, box.height]).toEqual([340, 204]);
          // Cropped from the page's top left, where a page starts.
          expect(getComputedStyle(image).objectFit).toBe("cover");
          expect(getComputedStyle(image).objectPosition).toBe("0% 0%");

          // The reader switches to light: the card follows.
          await screen.rerender(
            <MessagesTimeline
              {...buildProps()}
              resolvedTheme="light"
              latestTurn={latestTurn}
              timelineEntries={entries}
              onOpenHtmlRender={onOpenHtmlRender}
            />,
          );
          await vi.waitFor(() =>
            expect(document.querySelector("[data-html-render-card] img")?.getAttribute("src")).toBe(
              lightThumbnail,
            ),
          );
          // And back.
          await screen.rerender(
            <MessagesTimeline
              {...buildProps()}
              latestTurn={latestTurn}
              timelineEntries={entries}
              onOpenHtmlRender={onOpenHtmlRender}
              onOpenPage={onOpenPage}
            />,
          );
          await vi.waitFor(() =>
            expect(document.querySelector("[data-html-render-card] img")?.getAttribute("src")).toBe(
              darkThumbnail,
            ),
          );

          await page.getByRole("button", { name: "Open full size" }).click();
          expect(onOpenHtmlRender).toHaveBeenLastCalledWith(renderMessageId, "thread-1-chart-html");
          await page.getByRole("button", { name: "Open Quarterly chart" }).click();
          expect(onOpenHtmlRender).toHaveBeenCalledTimes(1);
          expect(onOpenPage).toHaveBeenCalledTimes(1);
          const request = onOpenPage.mock.calls[0]![0];
          expect(request.target).toMatchObject({
            messageId: renderMessageId,
            attachment: { id: "thread-1-chart-html" },
          });
          // It grows out of the card.
          expect(request.origin()).toBe(
            document.querySelector('[data-message-id="reply"] [data-html-render-card]'),
          );
          // The panel stands in for the dialog.
          expect(document.querySelector('[role="dialog"]')).toBeNull();
        } finally {
          await screen.unmount();
        }
      });
    });

    it("offers Fork from here on the page a turn ended on, and on the reply otherwise", async () => {
      seedPage();
      const onForkFromMessage = vi.fn();
      const forkButtons = () =>
        document.querySelectorAll<HTMLButtonElement>('button[aria-label="Fork from here"]');
      const pageOnly = entries.filter((entry) => entry.id !== "reply-entry");
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline
            {...buildProps()}
            latestTurn={latestTurn}
            timelineEntries={pageOnly}
            onForkFromMessage={onForkFromMessage}
          />,
        );
        try {
          // The turn answered with its page alone: the page row ends it.
          await vi.waitFor(() => expect(forkButtons()).toHaveLength(1));
          const button = forkButtons()[0]!;
          expect(
            button.closest("[data-timeline-row-kind]")?.getAttribute("data-timeline-row-kind"),
          ).toBe("html-render");
          await userEvent.click(button);
          expect(onForkFromMessage).toHaveBeenCalledWith(
            { messageId: renderMessageId, turnId },
            button,
          );

          // With a reply after the page, the reply ends the turn and offers it.
          await screen.rerender(
            <MessagesTimeline
              {...buildProps()}
              latestTurn={latestTurn}
              timelineEntries={entries}
              onForkFromMessage={onForkFromMessage}
            />,
          );
          await vi.waitFor(() => expect(forkButtons()).toHaveLength(1));
          expect(
            forkButtons()[0]!.closest("[data-message-id]")?.getAttribute("data-message-id"),
          ).toBe("reply");
        } finally {
          await screen.unmount();
        }
      });
    });

    it("scrolls to and highlights the page a link to its turn's blank reply lands on", async () => {
      seedPage();
      const blankId = MessageId.make("blank-reply");
      const blank = {
        id: "blank-entry",
        kind: "message" as const,
        createdAt: "2026-09-04T12:00:05.000Z",
        message: {
          id: blankId,
          role: "assistant" as const,
          text: "",
          turnId,
          createdAt: "2026-09-04T12:00:05.000Z",
          completedAt: "2026-09-04T12:00:05.000Z",
          streaming: false,
        },
      };
      const pageThenBlank = [...entries.filter((entry) => entry.id !== "reply-entry"), blank];
      // A provider that opened its (blank) reply before publishing the page.
      const blankThenPage = [
        entries[0]!,
        { ...blank, createdAt: "2026-09-04T12:00:01.000Z" },
        entries[1]!,
      ];
      await withTier("desktop", async () => {
        for (const timelineEntries of [pageThenBlank, blankThenPage]) {
          scrollToIndexSpy.mockReset();
          // A fork's origin link opens the source at the fork's boundary: the blank reply.
          const screen = await render(
            <MessagesTimeline
              {...buildProps()}
              latestTurn={latestTurn}
              timelineEntries={timelineEntries}
              targetMessageId={blankId}
              targetMessageRequestId={1}
            />,
          );
          try {
            const rows = () => [
              ...document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]"),
            ];
            // The blank reply has no row of its own: the page stands in for it.
            expect(rows().map((row) => row.dataset.timelineRowKind)).toEqual([
              "message",
              "html-render",
            ]);
            await vi.waitFor(() =>
              expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 1 })),
            );
            await vi.waitFor(() =>
              expect(rows()[1]!.getAttribute("data-message-highlighted")).toBe("true"),
            );
            expect(rows()[0]!.hasAttribute("data-message-highlighted")).toBe(false);
          } finally {
            await screen.unmount();
          }
        }
      });
    });

    it("opens the page in a dialog from its reply card on the phone tier", async () => {
      seedPage();
      await withTier("phone", async () => {
        const screen = await render(
          <MessagesTimeline {...buildProps()} latestTurn={latestTurn} timelineEntries={entries} />,
        );
        try {
          // The frozen tier has no expand button; the card is its way in.
          await vi.waitFor(() =>
            expect(document.querySelector("[data-html-render-frame] iframe")).not.toBeNull(),
          );
          expect(document.querySelector('[aria-label="Open full size"]')).toBeNull();
          await page.getByRole("button", { name: "Open Quarterly chart" }).click();
          const dialog = page.getByRole("dialog");
          await expect.element(dialog).toBeVisible();
          const frame = dialog.element().querySelector("iframe")!;
          expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
          await vi.waitFor(() => expect(readHtmlRenderFramePageForTests(frame)).toBe(pageHtml));
          await page.getByRole("button", { name: "Close", exact: true }).click();
          await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
        } finally {
          await screen.unmount();
        }
      });
    });
  });

  describe("forking", () => {
    const turn1 = TurnId.make("turn-fork-1");
    const turn2 = TurnId.make("turn-fork-2");
    const message = (
      id: string,
      role: "user" | "assistant",
      second: number,
      turnId: TurnId | null,
    ) => ({
      id: `${id}-entry`,
      kind: "message" as const,
      createdAt: `2026-10-11T12:00:${String(second).padStart(2, "0")}.000Z`,
      message: {
        id: MessageId.make(id),
        role,
        text: `${id} text`,
        turnId,
        createdAt: `2026-10-11T12:00:${String(second).padStart(2, "0")}.000Z`,
        completedAt: `2026-10-11T12:00:${String(second).padStart(2, "0")}.000Z`,
        streaming: false,
      },
    });
    const entries = [
      message("user-1", "user", 0, null),
      message("reply-1", "assistant", 5, turn1),
      message("user-2", "user", 10, null),
      message("reply-2", "assistant", 15, turn2),
    ];
    // The second turn is still running: only the first reply ends a completed turn.
    const runningTurn = {
      turnId: turn2,
      state: "running" as const,
      startedAt: "2026-10-11T12:00:10.000Z",
      completedAt: null,
    };
    const forkButtons = () =>
      document.querySelectorAll<HTMLButtonElement>('button[aria-label="Fork from here"]');

    async function withTier<T>(tier: "desktop" | "phone", run: () => Promise<T>): Promise<T> {
      if (tier === "phone") await page.viewport(390, 844);
      useTierOverrideStore.setState({ override: tier });
      const stopTier = syncDocumentPresentationTier();
      try {
        return await run();
      } finally {
        useTierOverrideStore.setState({ override: null });
        stopTier();
        if (tier === "phone") await page.viewport(1280, 900);
      }
    }

    it("offers Fork from here only on the terminal reply of a completed turn", async () => {
      const onForkFromMessage = vi.fn();
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline
            {...buildProps()}
            latestTurn={runningTurn}
            timelineEntries={entries}
            onForkFromMessage={onForkFromMessage}
          />,
        );
        try {
          await vi.waitFor(() => expect(forkButtons()).toHaveLength(1));
          const button = forkButtons()[0]!;
          expect(button.closest("[data-message-id]")?.getAttribute("data-message-id")).toBe(
            "reply-1",
          );
          await userEvent.click(button);
          expect(onForkFromMessage).toHaveBeenCalledWith(
            { messageId: "reply-1", turnId: turn1 },
            button,
          );
        } finally {
          await screen.unmount();
        }
        // No callback, no action: drafts and machines without the capability.
        const withoutFork = await render(
          <MessagesTimeline {...buildProps()} latestTurn={runningTurn} timelineEntries={entries} />,
        );
        try {
          await expect.element(page.getByText("reply-1 text")).toBeVisible();
          expect(forkButtons()).toHaveLength(0);
        } finally {
          await withoutFork.unmount();
        }
      });
    });

    it("never offers Fork from here on the frozen phone tier", async () => {
      await withTier("phone", async () => {
        const screen = await render(
          <MessagesTimeline
            {...buildProps()}
            latestTurn={{
              ...runningTurn,
              state: "completed",
              completedAt: "2026-10-11T12:00:16.000Z",
            }}
            timelineEntries={entries}
            onForkFromMessage={vi.fn()}
          />,
        );
        try {
          await expect.element(page.getByText("reply-2 text")).toBeVisible();
          expect(forkButtons()).toHaveLength(0);
        } finally {
          await screen.unmount();
        }
      });
    });

    const forkOrigin = {
      id: "fork-origin:fork:forked",
      activityId: "fork:forked",
      createdAt: "2026-10-11T12:00:20.000Z",
      sourceThreadId: ThreadId.make("source-thread"),
      sourceMessageId: MessageId.make("source-reply"),
      sourceTurnId: turn1,
      sourceTitle: "Refactor auth",
      inheritedMessageCount: 2,
      providerContext: "handoff" as const,
      handoffReason: "provider-unsupported" as const,
      checkout: { kind: "current-checkout" as const, worktreePath: null, branch: "main" },
      notices: ["1 attachment wasn't copied."],
    };
    const withDivider = [
      ...entries.slice(0, 2),
      {
        id: forkOrigin.id,
        kind: "fork-origin" as const,
        createdAt: forkOrigin.createdAt,
        marker: forkOrigin,
      },
    ];

    it("divides inherited history from the fork's own, saying where it came from", async () => {
      // The machine's shell has arrived and has no such thread: the source is gone.
      useStore.setState({
        environmentStateById: {
          [EnvironmentId.make("environment-local")]: {
            bootstrapComplete: true,
            threadShellById: {},
          } as unknown as EnvironmentState,
        },
      });
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline {...buildProps()} timelineEntries={withDivider} />,
        );
        try {
          const divider = page.getByRole("group", { name: "Forked from “Refactor auth”" });
          await expect.element(divider).toBeVisible();
          const element = divider.element() as HTMLElement;
          expect(element.dataset.forkOriginProviderContext).toBe("handoff");
          // The source is not in the machine's threads: no link, and it says so.
          expect(element.dataset.forkOriginSource).toBe("missing");
          expect(element.querySelector("[data-fork-origin-source-link]")).toBeNull();
          expect(element.textContent).toContain("The original thread is no longer available.");
          expect(element.textContent).toContain("This provider can't copy its session.");
          expect(element.textContent).toContain(
            "Shares the original's checkout on main. Files weren't copied or rewound.",
          );
          expect(element.textContent).toContain("1 attachment wasn't copied.");
          const rowKinds = [
            ...document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]"),
          ].map((row) => row.dataset.timelineRowKind);
          expect(rowKinds.at(-1)).toBe("fork-origin");
          expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
        } finally {
          await screen.unmount();
          useStore.setState({ environmentStateById: {} });
        }
      });
    });

    it("names a moved thread's linked Tasks and the machine they live on", async () => {
      const moved = {
        ...forkOrigin,
        origin: {
          kind: "other-machine" as const,
          machineLabel: "Studio Mac",
          sourceEnvironmentId: EnvironmentId.make("environment-studio"),
          sourceThreadId: ThreadId.make("source-thread"),
          sourceThreadTitle: "Refactor auth",
          targetMachineLabel: "Laptop",
          tasks: [{ taskId: "task-1", title: "Ship the auth refactor" }],
        },
      };
      await withTier("desktop", async () => {
        const screen = await render(
          <MessagesTimeline
            {...buildProps()}
            timelineEntries={[
              ...entries.slice(0, 2),
              {
                id: forkOrigin.id,
                kind: "fork-origin" as const,
                createdAt: forkOrigin.createdAt,
                marker: moved,
              },
            ]}
          />,
        );
        try {
          const line = page.getByText("Task “Ship the auth refactor” lives on Studio Mac.");
          await expect.element(line).toBeVisible();
          expect((line.element() as HTMLElement).dataset.forkOriginTask).toBe("task-1");
          // This app does not show the Studio Mac's Tasks: nothing to open here.
          expect(document.querySelector("[data-fork-origin-task-link]")).toBeNull();
        } finally {
          await screen.unmount();
        }
      });
    });

    it("renders no fork divider on the frozen phone tier", async () => {
      await withTier("phone", async () => {
        const screen = await render(
          <MessagesTimeline {...buildProps()} timelineEntries={withDivider} />,
        );
        try {
          await expect.element(page.getByText("reply-1 text")).toBeVisible();
          expect(document.querySelector("[data-fork-origin-id]")).toBeNull();
          expect(document.querySelector('[data-timeline-row-kind="fork-origin"]')).toBeNull();
        } finally {
          await screen.unmount();
        }
      });
    });
  });

  describe("quote citations", () => {
    const threadKey = "environment-local:thread-1";
    const passage = "The cache keeps reads fast.";
    const assistantText = `Some context first.\n\n${passage} Then more detail follows.`;

    const messageEntry = (messageId: string, role: "user" | "assistant", text: string) => ({
      id: `row-${messageId}`,
      kind: "message" as const,
      createdAt: "2026-10-22T12:00:00.000Z",
      message: {
        id: MessageId.make(messageId),
        role,
        text,
        createdAt: "2026-10-22T12:00:00.000Z",
        streaming: false,
      },
    });

    const citationOf = (messageId: string, overrides: Partial<QuoteCitation["selector"]> = {}) =>
      createQuoteCitation({
        source: {
          environmentId: EnvironmentId.make("environment-local"),
          threadId: ThreadId.make("thread-1"),
        },
        messageId: MessageId.make(messageId),
        selector: {
          exact: passage,
          prefix: "",
          suffix: "",
          start: 0,
          end: passage.length,
          ...overrides,
        },
      });

    const quoteChips = () => [
      ...document.querySelectorAll<HTMLButtonElement>("[data-quote-citation-chip]"),
    ];

    // The desktop tier: the frozen phone tier renders user messages as plain text.
    let stopTier: () => void = () => undefined;
    beforeEach(() => {
      useTierOverrideStore.setState({ override: "desktop" });
      stopTier = syncDocumentPresentationTier();
    });

    afterEach(() => {
      useTierOverrideStore.setState({ override: null });
      stopTier();
      useQuoteSourceJumpStore.setState({ active: null, unavailableSourceKeys: new Set() });
      useTimelineRevealStore.setState({ requestsByThreadKey: {}, settledByThreadKey: {} });
      useComposerDraftStore.setState({ draftsByThreadKey: {} });
      cssHighlightRegistry()?.clear();
    });

    it("shows a sent message's quotes as chips in place of its quote block", async () => {
      const citation = withQuoteCitationComment(citationOf("assistant-1"), "Why is that?");
      const sent = expandQuoteCitations(`Compare ${serializeQuoteCitation(citation)} with this.`);
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            messageEntry("assistant-1", "assistant", assistantText),
            messageEntry("user-1", "user", sent),
          ]}
        />,
      );
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        const chip = quoteChips()[0]!;
        expect(chip.textContent).toBe(passage);
        expect(chip.getAttribute("aria-label")).toBe(
          `Show quoted text in conversation: ${passage}`,
        );
        const bubble = document.querySelector<HTMLElement>(
          '[data-message-id="user-1"] [data-quote-citation-chip]',
        )?.parentElement?.parentElement?.parentElement;
        expect(bubble?.textContent).toContain(`Compare ${passage} with this.`);
        const userRow = document.querySelector<HTMLElement>('[data-message-id="user-1"]')!;
        expect(userRow.textContent).not.toContain("assistant_quotes");
        expect(userRow.textContent).not.toContain("[Quote 1]");
        expect(userRow.textContent).not.toContain("Why is that?");
      } finally {
        await screen.unmount();
      }
    });

    it("jumps to the quoted passage and highlights it", async () => {
      const assistantOnly = [messageEntry("assistant-1", "assistant", assistantText)];
      const screen = await render(
        <MessagesTimeline {...buildProps()} timelineEntries={assistantOnly} />,
      );
      try {
        // Capture the selector from the rendered reply, as the selection actions do.
        const source = await vi.waitFor(() => {
          const element = document.querySelector<HTMLElement>(
            '[data-selection-message-id="assistant-1"]',
          );
          expect(element).not.toBeNull();
          return element!;
        });
        const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
        let textNode: Text | null = null;
        while (walker.nextNode()) {
          if ((walker.currentNode as Text).data.includes(passage)) {
            textNode = walker.currentNode as Text;
            break;
          }
        }
        expect(textNode).not.toBeNull();
        const range = document.createRange();
        const offset = textNode!.data.indexOf(passage);
        range.setStart(textNode!, offset);
        range.setEnd(textNode!, offset + passage.length);
        const selector = captureTextQuoteSelector(source, range)!;
        expect(selector).toMatchObject({ exact: passage, prefix: "Some context first. " });

        const citation = citationOf("assistant-1", selector);
        await screen.rerender(
          <MessagesTimeline
            {...buildProps()}
            timelineEntries={[
              ...assistantOnly,
              messageEntry(
                "user-1",
                "user",
                expandQuoteCitations(serializeQuoteCitation(citation)),
              ),
            ]}
          />,
        );
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        quoteChips()[0]!.click();

        expect(useTimelineRevealStore.getState().requestsByThreadKey[threadKey]?.messageId).toBe(
          "assistant-1",
        );
        await vi.waitFor(() => {
          const highlight = cssHighlightRegistry()?.get(QUOTE_SOURCE_HIGHLIGHT_NAME);
          expect(highlight?.size).toBe(1);
          const [painted] = [...highlight!] as Range[];
          expect(painted!.toString()).toBe(passage);
          expect(source.contains(painted!.startContainer)).toBe(true);
        });
        expect(useQuoteSourceJumpStore.getState().active).toBeNull();
        expect(quoteChips()[0]!.dataset.sourceUnavailable).toBeUndefined();
      } finally {
        await screen.unmount();
      }
    });

    it("quietly marks a quote whose source can no longer be found", async () => {
      const gone = citationOf("assistant-removed");
      const reworded = citationOf("assistant-1", { exact: "A sentence the reply never had." });
      const sent = expandQuoteCitations(
        `${serializeQuoteCitation(gone)} and ${serializeQuoteCitation(reworded)}`,
      );
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            messageEntry("assistant-1", "assistant", assistantText),
            messageEntry("user-1", "user", sent),
          ]}
        />,
      );
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(2));
        const [goneChip, rewordedChip] = quoteChips();

        // The message is still there, the passage is not.
        rewordedChip!.click();
        await vi.waitFor(() => expect(quoteChips()[1]!.dataset.sourceUnavailable).toBe("true"));
        expect(cssHighlightRegistry()?.has(QUOTE_SOURCE_HIGHLIGHT_NAME) ?? false).toBe(false);

        // The message is gone: the reveal settles without showing it.
        goneChip!.click();
        const request = useTimelineRevealStore.getState().requestsByThreadKey[threadKey]!;
        expect(request.messageId).toBe("assistant-removed");
        useTimelineRevealStore.getState().settle(threadKey, request.requestId, "missing");
        await vi.waitFor(
          () => {
            const chip = quoteChips()[0]!;
            expect(chip.dataset.sourceUnavailable).toBe("true");
            expect(chip.getAttribute("aria-label")).toBe(
              `Quoted text, source no longer available: ${passage}`,
            );
          },
          { timeout: 3_000 },
        );
      } finally {
        await screen.unmount();
      }
    });

    it("renders quotes as chips in a user message shown as Markdown", async () => {
      const marked = citationOf("assistant-1");
      const draft = citationOf("assistant-1", { exact: "Then more detail follows." });
      const sent = `${expandQuoteCitations(`See ${serializeQuoteCitation(marked)}`).replace(
        "See [Quote 1]",
        `See [Quote 1] and ${serializeQuoteCitation(draft)}\n\n\`\`\`ts\nconst x = 1;\n\`\`\``,
      )}`;
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            messageEntry("assistant-1", "assistant", assistantText),
            messageEntry("user-1", "user", sent),
          ]}
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(quoteChips().map((chip) => chip.textContent)).toEqual([
            passage,
            "Then more detail follows.",
          ]);
        });
        const userRow = document.querySelector<HTMLElement>('[data-message-id="user-1"]')!;
        expect(userRow.querySelector(".chat-markdown")).not.toBeNull();
        expect(userRow.textContent).not.toContain("ryco-quote:");
        expect(userRow.textContent).not.toContain("assistant_quotes");
      } finally {
        await screen.unmount();
      }
    });

    it("leaves the frozen phone tier's messages as sent", async () => {
      useTierOverrideStore.setState({ override: "phone" });
      const sent = expandQuoteCitations(`See ${serializeQuoteCitation(citationOf("assistant-1"))}`);
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            messageEntry("assistant-1", "assistant", assistantText),
            messageEntry("user-1", "user", sent),
          ]}
        />,
      );
      try {
        await vi.waitFor(() => {
          const userRow = document.querySelector<HTMLElement>('[data-message-id="user-1"]');
          expect(userRow?.textContent).toContain("See [Quote 1]");
          expect(userRow?.textContent).toContain(`> ${passage}`);
        });
        expect(quoteChips()).toHaveLength(0);
      } finally {
        await screen.unmount();
      }
    });

    it("leaves quote syntax as text in assistant replies", async () => {
      const token = serializeQuoteCitation(citationOf("assistant-1"));
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[messageEntry("assistant-2", "assistant", `Echo: ${token}`)]}
        />,
      );
      try {
        const reply = await vi.waitFor(() => {
          const element = document.querySelector<HTMLElement>('[data-message-id="assistant-2"]');
          expect(element?.textContent).toContain(`Echo: ${passage}`);
          return element!;
        });
        expect(quoteChips()).toHaveLength(0);
        expect(reply.querySelector("a")?.getAttribute("href")).toBe("");
      } finally {
        await screen.unmount();
      }
    });

    it("opens a quote from another thread there, and highlights the passage", async () => {
      // Thread 2 quotes a reply in thread 1, as a quote started from New chat does.
      const sent = expandQuoteCitations(
        `About ${serializeQuoteCitation(citationOf("assistant-1"))}`,
      );
      const entriesByThreadId: Record<string, ReturnType<typeof messageEntry>[]> = {
        "thread-1": [messageEntry("assistant-1", "assistant", assistantText)],
        "thread-2": [messageEntry("user-2", "user", sent)],
      };
      const root = createRootRoute({ component: () => <Outlet /> });
      const threadRoute = createRoute({
        getParentRoute: () => root,
        path: "/$environmentId/$threadId",
        component: function ThreadTimeline() {
          const { environmentId, threadId } = threadRoute.useParams();
          return (
            <MessagesTimeline
              {...buildProps()}
              // As ChatView does: what a timeline remembers belongs to its thread.
              key={threadId}
              routeThreadKey={`${environmentId}:${threadId}`}
              timelineEntries={entriesByThreadId[threadId] ?? []}
            />
          );
        },
      });
      const router = createRouter({
        routeTree: root.addChildren([threadRoute]),
        history: createMemoryHistory({ initialEntries: ["/environment-local/thread-2"] }),
      });
      const screen = await render(<RouterProvider router={router} />);
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        quoteChips()[0]!.click();

        await vi.waitFor(() =>
          expect(router.state.location.pathname).toBe("/environment-local/thread-1"),
        );
        expect(useTimelineRevealStore.getState().requestsByThreadKey[threadKey]?.messageId).toBe(
          "assistant-1",
        );
        await vi.waitFor(() => {
          const highlight = cssHighlightRegistry()?.get(QUOTE_SOURCE_HIGHLIGHT_NAME);
          const [painted] = [...(highlight ?? [])] as Range[];
          expect(painted?.toString()).toBe(passage);
        });
        expect(useQuoteSourceJumpStore.getState().active).toBeNull();
      } finally {
        await screen.unmount();
      }
    });

    it("marks a quote from a thread that is gone without opening anything", async () => {
      // The machine's shell has arrived and has no such thread: the source is gone.
      useStore.setState({
        environmentStateById: {
          [EnvironmentId.make("environment-local")]: {
            bootstrapComplete: true,
            threadShellById: {},
          } as unknown as EnvironmentState,
        },
      });
      const sent = expandQuoteCitations(serializeQuoteCitation(citationOf("assistant-1")));
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          routeThreadKey="environment-local:thread-2"
          timelineEntries={[messageEntry("user-2", "user", sent)]}
        />,
      );
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        quoteChips()[0]!.click();
        await vi.waitFor(() => expect(quoteChips()[0]!.dataset.sourceUnavailable).toBe("true"));
        expect(useTimelineRevealStore.getState().requestsByThreadKey).toEqual({});
        expect(useQuoteSourceJumpStore.getState().active).toBeNull();
      } finally {
        await screen.unmount();
        useStore.setState({ environmentStateById: {} });
      }
    });

    it("gives up on a reveal whose load failed without saying the source is gone", async () => {
      const sent = expandQuoteCitations(serializeQuoteCitation(citationOf("assistant-paged-out")));
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[messageEntry("user-1", "user", sent)]}
        />,
      );
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        quoteChips()[0]!.click();
        // The history load around the message failed (a dropped connection, say).
        const request = useTimelineRevealStore.getState().requestsByThreadKey[threadKey]!;
        useTimelineRevealStore.getState().settle(threadKey, request.requestId, "failed");
        await vi.waitFor(() => expect(useQuoteSourceJumpStore.getState().active).toBeNull());
        // Past the grace a settled reveal gets, the chip still says nothing.
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(quoteChips()[0]!.dataset.sourceUnavailable).toBeUndefined();
        expect(useQuoteSourceJumpStore.getState().unavailableSourceKeys.size).toBe(0);
      } finally {
        await screen.unmount();
      }
    });

    it("marks the passages each timeline's draft quotes, in every timeline on screen", async () => {
      const environmentId = EnvironmentId.make("environment-local");
      const firstRef = { environmentId, threadId: ThreadId.make("thread-1") };
      const secondRef = { environmentId, threadId: ThreadId.make("thread-2") };
      const secondCitation = createQuoteCitation({
        source: secondRef,
        messageId: MessageId.make("assistant-2"),
        selector: { exact: "Then more detail follows.", prefix: "", suffix: "", start: 0, end: 25 },
      });
      const pane = (key: string, messageId: string) => (
        <div className="h-80">
          <MessagesTimeline
            {...buildProps()}
            routeThreadKey={key}
            timelineEntries={[messageEntry(messageId, "assistant", assistantText)]}
          />
        </div>
      );
      const highlighted = () => {
        const highlight = cssHighlightRegistry()?.get(PENDING_QUOTE_HIGHLIGHT_NAME);
        return highlight
          ? [...highlight].map((range) => (range as Range).toString()).toSorted()
          : [];
      };
      useComposerDraftStore
        .getState()
        .setPrompt(firstRef, `About ${serializeQuoteCitation(citationOf("assistant-1"))} `);
      useComposerDraftStore
        .getState()
        .setPrompt(secondRef, `And ${serializeQuoteCitation(secondCitation)} `);
      const screen = await render(
        <>
          {pane(threadKey, "assistant-1")}
          {pane("environment-local:thread-2", "assistant-2")}
        </>,
      );
      try {
        await vi.waitFor(() =>
          expect(highlighted()).toEqual([passage, "Then more detail follows."]),
        );
        const nextFrames = () =>
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await nextFrames();
        const [firstRange] = [
          ...cssHighlightRegistry()!.get(PENDING_QUOTE_HIGHLIGHT_NAME)!,
        ] as Range[];

        // A change outside the quoted messages (a reply streaming in) repaints nothing.
        const firstMessage = document.querySelector<HTMLElement>(
          '[data-selection-message-id="assistant-1"]',
        )!;
        const elsewhere = document.createElement("span");
        firstMessage.closest("[data-message-id]")!.parentElement!.append(elsewhere);
        elsewhere.textContent = "streaming";
        await nextFrames();
        expect(
          [...cssHighlightRegistry()!.get(PENDING_QUOTE_HIGHLIGHT_NAME)!].includes(firstRange!),
        ).toBe(true);
        elsewhere.remove();

        // One timeline going leaves the other's marks in place.
        await screen.rerender(<>{pane(threadKey, "assistant-1")}</>);
        await vi.waitFor(() => expect(highlighted()).toEqual([passage]));
        useComposerDraftStore.getState().setPrompt(firstRef, "About nothing");
        await vi.waitFor(() =>
          expect(cssHighlightRegistry()?.has(PENDING_QUOTE_HIGHLIGHT_NAME) ?? false).toBe(false),
        );
      } finally {
        await screen.unmount();
      }
    });

    it("gives up on a reveal still loading without saying the source is gone", async () => {
      const sent = expandQuoteCitations(serializeQuoteCitation(citationOf("assistant-paged-out")));
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[messageEntry("user-1", "user", sent)]}
        />,
      );
      const now = Date.now();
      const clock = vi.spyOn(Date, "now");
      try {
        await vi.waitFor(() => expect(quoteChips()).toHaveLength(1));
        quoteChips()[0]!.click();
        expect(useQuoteSourceJumpStore.getState().active).not.toBeNull();

        // The history load is still out when the jump times out.
        clock.mockReturnValue(now + QUOTE_SOURCE_JUMP_TIMEOUT_MS + 1);
        await vi.waitFor(() => expect(useQuoteSourceJumpStore.getState().active).toBeNull());
        expect(quoteChips()[0]!.dataset.sourceUnavailable).toBeUndefined();
        expect(useQuoteSourceJumpStore.getState().unavailableSourceKeys.size).toBe(0);
      } finally {
        clock.mockRestore();
        await screen.unmount();
      }
    });

    it("leads with a quote whose marker Markdown reads as a link", async () => {
      // A parenthesis typed right after the chip makes `[Quote 1](above)` a link.
      const sent = expandQuoteCitations(
        `See ${serializeQuoteCitation(citationOf("assistant-1"))}(above)\n\n\`\`\`ts\nconst x = 1;\n\`\`\``,
      );
      expect(sent).toContain("See [Quote 1](above)");
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            messageEntry("assistant-1", "assistant", assistantText),
            messageEntry("user-1", "user", sent),
          ]}
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(quoteChips().map((chip) => chip.textContent)).toEqual([passage]);
        });
        const userRow = document.querySelector<HTMLElement>('[data-message-id="user-1"]')!;
        expect(userRow.querySelector(".chat-markdown")).not.toBeNull();
      } finally {
        await screen.unmount();
      }
    });

    it("keeps a quote link that does not parse from passing as a link", async () => {
      const sent = "Broken [x](ryco-quote:v1/a/b/c?start=1)\n\n```ts\nconst x = 1;\n```";
      const screen = await render(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[messageEntry("user-1", "user", sent)]}
        />,
      );
      try {
        const userRow = await vi.waitFor(() => {
          const element = document.querySelector<HTMLElement>('[data-message-id="user-1"]');
          expect(element?.querySelector(".chat-markdown")).not.toBeNull();
          return element!;
        });
        expect(quoteChips()).toHaveLength(0);
        expect(userRow.querySelector('a[href^="ryco-quote:"]')).toBeNull();
      } finally {
        await screen.unmount();
      }
    });
  });
});
