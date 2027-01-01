import { htmlRenderOfAttachment } from "@ryco/shared/htmlRender";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ContextHandoffId,
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  TurnId,
} from "@ryco/contracts";
import {
  type ContextHandoffTimelineEntry,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import { type ChatAttachment, type TurnDiffSummary } from "../../types";
import {
  buildTimelineStableState,
  buildTimelineStreamingState,
  computeStableMessagesTimelineRows,
  computeMessageDurationStart,
  deriveMessagesTimelineRows,
  deriveRevertTurnCountByUserMessageId,
  deriveTimelineMinimapItems,
  findMessagesTimelineRowIndex,
  isErroredWorkEntry,
  isTimelineScrolledToEnd,
  leftEndByShrinking,
  normalizeCompactToolLabel,
  pinTimelineToEnd,
  TIMELINE_END_PIN_MAX_PASSES,
  resolveAssistantMessageCopyState,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapHitStripWidth,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapInteractiveWidth,
  resolveTimelineMinimapTopPercent,
  stableTimelineMinimapItems,
  timelineRowItemType,
  type MessagesTimelineRow,
  type TimelineStableState,
  type TimelineStreamingState,
} from "./MessagesTimeline.logic";
import { StreamRevealLedger } from "./streamReveal";

// Spied on to count how often the timeline re-validates a page's metadata.
vi.mock("@ryco/shared/htmlRenderMetadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ryco/shared/htmlRenderMetadata")>();
  return { ...actual, htmlRenderOfAttachment: vi.fn(actual.htmlRenderOfAttachment) };
});

function makeWorkEntry(overrides: Partial<WorkLogEntry> = {}): WorkLogEntry {
  return {
    id: "entry-1",
    createdAt: "2026-01-01T00:00:00Z",
    label: "Bash",
    tone: "tool",
    ...overrides,
  };
}

function makeContextHandoffMarker(
  overrides: Partial<ContextHandoffTimelineEntry> = {},
): ContextHandoffTimelineEntry {
  return {
    id: "context-handoff:activity-1",
    activityId: "activity-1",
    handoffId: ContextHandoffId.make("handoff-1"),
    createdAt: "2026-01-01T00:00:02Z",
    turnId: TurnId.make("turn-target"),
    status: "consumed",
    targetMessageId: MessageId.make("message-target"),
    targetTurnId: TurnId.make("turn-target"),
    sources: [
      {
        providerInstanceId: ProviderInstanceId.make("codex_work"),
        driverKind: ProviderDriverKind.make("codex"),
        providerDisplayName: "Codex Work",
        modelSlug: "gpt-5.6",
        modelDisplayName: "GPT-5.6",
      },
    ],
    target: {
      providerInstanceId: ProviderInstanceId.make("claude_work"),
      driverKind: ProviderDriverKind.make("claudeAgent"),
      providerDisplayName: "Claude Work",
      modelSlug: "claude-fable-5",
      modelDisplayName: "Claude Fable 5",
    },
    ...overrides,
  };
}

describe("timeline minimap", () => {
  it("maps marker geometry and pointer positions deterministically", () => {
    expect(resolveTimelineMinimapHeightStyle(5)).toBe("min(32px, calc(100vh - 18rem))");
    expect(resolveTimelineMinimapTopPercent(2, 5)).toBe(50);
    expect(resolveTimelineMinimapTopPercent(99, 5)).toBe(100);
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 101,
        railTop: 100,
        railHeight: 500,
        pointerY: 350,
      }),
    ).toBe(50);
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 101,
        railTop: 100,
        railHeight: 500,
        pointerY: 999,
      }),
    ).toBe(100);
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 0,
        railTop: 100,
        railHeight: 500,
        pointerY: 350,
      }),
    ).toBeNull();
  });

  it("caps the collapsed hit strip to the safe content gutter", () => {
    // The comfortable column: 48rem at the default text size.
    expect(resolveTimelineMinimapHasPersistentGutter(863, 768)).toBe(false);
    expect(resolveTimelineMinimapHasPersistentGutter(864, 768)).toBe(true);
    expect(resolveTimelineMinimapHitStripWidth(768, 768)).toBe(0);
    expect(resolveTimelineMinimapHitStripWidth(820, 768)).toBe(14);
    expect(resolveTimelineMinimapHitStripWidth(872, 768)).toBe(40);
    expect(resolveTimelineMinimapHitStripWidth(Number.NaN, 768)).toBe(0);
    expect(resolveTimelineMinimapHitStripWidth(872, Number.NaN)).toBe(0);
    // A wider column leaves less gutter; a full-width one leaves none, so the strip is inert.
    expect(resolveTimelineMinimapHasPersistentGutter(1_200, 1_152)).toBe(false);
    expect(resolveTimelineMinimapHitStripWidth(1_200, 1_152)).toBe(12);
    expect(resolveTimelineMinimapHasPersistentGutter(1_680, 1_152)).toBe(true);
    expect(resolveTimelineMinimapHasPersistentGutter(1_680, 1_680)).toBe(false);
    expect(resolveTimelineMinimapHitStripWidth(1_680, 1_680)).toBe(0);
    expect(resolveTimelineMinimapInteractiveWidth(14, false)).toBe(14);
    expect(resolveTimelineMinimapInteractiveWidth(14, true)).toBe("22rem");
  });

  it("derives one item per user row with displayed prompt and final assistant response", () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-row-1",
          kind: "message",
          createdAt: "2026-07-24T12:00:00.000Z",
          message: {
            id: MessageId.make("user-1"),
            role: "user",
            text: [
              "Investigate   the failure",
              "",
              "<terminal_context>",
              "- Terminal 1 lines 1-1:",
              "  1 | bun test",
              "</terminal_context>",
            ].join("\n"),
            createdAt: "2026-07-24T12:00:00.000Z",
            streaming: false,
          },
        },
        {
          id: "assistant-row-1",
          kind: "message",
          createdAt: "2026-07-24T12:00:01.000Z",
          message: {
            id: MessageId.make("assistant-1"),
            role: "assistant",
            text: "First status",
            createdAt: "2026-07-24T12:00:01.000Z",
            streaming: false,
          },
        },
        {
          id: "assistant-row-2",
          kind: "message",
          createdAt: "2026-07-24T12:00:02.000Z",
          message: {
            id: MessageId.make("assistant-2"),
            role: "assistant",
            text: "  Final   response  ",
            createdAt: "2026-07-24T12:00:02.000Z",
            streaming: false,
          },
        },
        {
          id: "user-row-2",
          kind: "message",
          createdAt: "2026-07-24T12:00:03.000Z",
          message: {
            id: MessageId.make("user-2"),
            role: "user",
            text: "Next request",
            createdAt: "2026-07-24T12:00:03.000Z",
            streaming: false,
          },
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(deriveTimelineMinimapItems(rows)).toEqual([
      {
        id: "user-row-1",
        rowIndex: 0,
        userText: "Investigate the failure",
        assistantText: "Final response",
      },
      {
        id: "user-row-2",
        rowIndex: 3,
        userText: "Next request",
        assistantText: null,
      },
    ]);
  });
});

describe("minimap previews", () => {
  const createdAt = "2026-07-24T12:00:00.000Z";
  const messageRow = (
    id: string,
    role: "user" | "assistant",
    text: string,
  ): MessagesTimelineRow => ({
    kind: "message",
    id,
    createdAt,
    message: { id: MessageId.make(id), role, text, createdAt, streaming: false },
    durationStart: createdAt,
    showAssistantCopyButton: false,
  });
  // What the preview was before it stopped at the part it shows.
  const wholeTextPreview = (text: string) => {
    const compact = text.replace(/\s+/g, " ").trim();
    return compact.length === 0
      ? null
      : compact.length <= 240
        ? compact
        : `${compact.slice(0, 239)}…`;
  };

  it.each([
    ["short text", "  Fix\n\n the   bug "],
    ["only whitespace", " \n\t".repeat(1_000)],
    ["exactly the limit", "a".repeat(240)],
    ["one over the limit", "a".repeat(241)],
    ["a long reply", "word\n\n".repeat(5_000)],
    ["text behind a long gap", `${" ".repeat(3_000)}start${" ".repeat(3_000)}end`],
    ["a gap at the scan's edge", `${"a".repeat(200)}${" ".repeat(400)}${"b".repeat(100)}`],
  ])("previews %s as reading all of it would", (_, text) => {
    const [item] = deriveTimelineMinimapItems([
      messageRow("question", "user", "Question"),
      messageRow("reply", "assistant", text),
    ]);
    expect(item?.assistantText).toBe(wholeTextPreview(text));
  });

  it("keeps the previous items until one of them changes", () => {
    const question = messageRow("question", "user", "Question");
    const reply = messageRow("reply", "assistant", "Answer");
    const before = deriveTimelineMinimapItems([question, reply]);
    const work: MessagesTimelineRow = { kind: "working", id: "working", createdAt: null };

    // A row after the last one moves nothing.
    const same = deriveTimelineMinimapItems([question, reply, work]);
    expect(stableTimelineMinimapItems(before, same)).toBe(before);

    const moved = deriveTimelineMinimapItems([work, question, reply]);
    expect(stableTimelineMinimapItems(before, moved)).toBe(moved);
    const longer = deriveTimelineMinimapItems([question, messageRow("reply", "assistant", "More")]);
    expect(stableTimelineMinimapItems(before, longer)).toBe(longer);
    expect(stableTimelineMinimapItems(before, [])).toEqual([]);
  });
});

describe("timelineRowItemType", () => {
  it("separates user and assistant messages from compact rows", () => {
    const message = (role: "user" | "assistant") =>
      ({ kind: "message", id: role, message: { role } }) as unknown as MessagesTimelineRow;
    expect(timelineRowItemType(message("user"))).toBe("message:user");
    expect(timelineRowItemType(message("assistant"))).toBe("message:assistant");
    expect(timelineRowItemType({ kind: "working", id: "working", createdAt: null })).toBe(
      "working",
    );
  });
});

describe("leftEndByShrinking", () => {
  it("is true only for a transcript that was at its end before its viewport shrank", () => {
    const atEnd = { scrollTop: 1_200, scrollHeight: 2_000, clientHeight: 700 };
    expect(leftEndByShrinking(atEnd, 800)).toBe(true);
    // A taller viewport, an unchanged one, and a reader further up.
    expect(leftEndByShrinking(atEnd, 600)).toBe(false);
    expect(leftEndByShrinking({ ...atEnd, clientHeight: 800 }, 800)).toBe(false);
    expect(leftEndByShrinking({ ...atEnd, scrollTop: 1_150 }, 800)).toBe(false);
  });
});

describe("isTimelineScrolledToEnd", () => {
  it("counts a transcript that cannot scroll as being at the end", () => {
    expect(isTimelineScrolledToEnd({ scrollTop: 0, scrollHeight: 400, clientHeight: 800 })).toBe(
      true,
    );
    expect(isTimelineScrolledToEnd({ scrollTop: 0, scrollHeight: 800, clientHeight: 800 })).toBe(
      true,
    );
  });

  it("tolerates sub-pixel content overflow", () => {
    expect(isTimelineScrolledToEnd({ scrollTop: 0, scrollHeight: 800.6, clientHeight: 800 })).toBe(
      true,
    );
  });

  it("reports away-from-end once the user scrolls past the pin threshold", () => {
    // 800px viewport pins within 80px of the bottom.
    expect(
      isTimelineScrolledToEnd({ scrollTop: 1100, scrollHeight: 2000, clientHeight: 800 }),
    ).toBe(false);
    expect(
      isTimelineScrolledToEnd({ scrollTop: 1121, scrollHeight: 2000, clientHeight: 800 }),
    ).toBe(true);
  });

  it("treats a scrolled-to-bottom transcript as being at the end", () => {
    expect(
      isTimelineScrolledToEnd({ scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 }),
    ).toBe(true);
  });

  it("stays at the end for an unmeasured or non-finite viewport", () => {
    expect(isTimelineScrolledToEnd({ scrollTop: 0, scrollHeight: 2000, clientHeight: 0 })).toBe(
      true,
    );
    expect(
      isTimelineScrolledToEnd({ scrollTop: Number.NaN, scrollHeight: 2000, clientHeight: 800 }),
    ).toBe(true);
  });
});

describe("pinTimelineToEnd", () => {
  /**
   * A scroller whose end moves while a scroll is in flight: each `scrollToEnd`
   * lands on the end of the content laid out when it ran, then the content
   * grows by the next queued amount before the list reports the scroll done.
   */
  function createGrowingList(growthPerScroll: ReadonlyArray<number>) {
    const metrics = { scrollTop: 0, scrollHeight: 3200, clientHeight: 1100 };
    const growth = [...growthPerScroll];
    const scrollToEnd = vi.fn(async (_options: { readonly animated: boolean }) => {
      metrics.scrollTop = metrics.scrollHeight - metrics.clientHeight;
      metrics.scrollHeight += growth.shift() ?? 0;
    });
    return { metrics, scrollToEnd, target: { scrollToEnd, readScrollMetrics: () => metrics } };
  }

  it("scrolls again when content grew while the scroll was in flight", async () => {
    // 119px of growth would leave the transcript past the pin threshold.
    const list = createGrowingList([119, 0]);

    await pinTimelineToEnd(list.target, { animated: false, shouldContinue: () => true });

    expect(list.scrollToEnd).toHaveBeenCalledTimes(2);
    expect(list.metrics.scrollHeight - list.metrics.clientHeight - list.metrics.scrollTop).toBe(0);
  });

  it("plays the requested animation once and jumps for corrections", async () => {
    const list = createGrowingList([40, 0]);

    await pinTimelineToEnd(list.target, { animated: true, shouldContinue: () => true });

    expect(list.scrollToEnd.mock.calls.map(([options]) => options.animated)).toEqual([true, false]);
  });

  it("stops correcting once the pin no longer applies", async () => {
    const list = createGrowingList([119, 119]);

    // The user navigated away (or a newer pin took over) during the first scroll.
    await pinTimelineToEnd(list.target, { animated: false, shouldContinue: () => false });

    expect(list.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("releases the pin when the list rejects its outstanding scroll", async () => {
    const list = createGrowingList([120]);
    list.scrollToEnd.mockRejectedValueOnce(new Error("Detached"));
    await expect(
      pinTimelineToEnd(list.target, { animated: false, shouldContinue: () => true }),
    ).resolves.toBeUndefined();
    expect(list.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("stops once the list is gone", async () => {
    const scrollToEnd = vi.fn();

    await pinTimelineToEnd(
      { scrollToEnd, readScrollMetrics: () => null },
      { animated: false, shouldContinue: () => true },
    );

    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("leaves a transcript that never stops growing to the list's live follow", async () => {
    const list = createGrowingList(Array.from({ length: 20 }, () => 200));

    await pinTimelineToEnd(list.target, { animated: false, shouldContinue: () => true });

    expect(list.scrollToEnd).toHaveBeenCalledTimes(TIMELINE_END_PIN_MAX_PASSES);
  });
});

describe("isErroredWorkEntry", () => {
  it("returns true when tone is error", () => {
    expect(isErroredWorkEntry(makeWorkEntry({ tone: "error" }))).toBe(true);
  });

  it("returns true when exitCode is non-zero", () => {
    expect(isErroredWorkEntry(makeWorkEntry({ tone: "tool", exitCode: 1 }))).toBe(true);
  });

  it("returns false when tone is non-error and exitCode is zero", () => {
    expect(isErroredWorkEntry(makeWorkEntry({ tone: "tool", exitCode: 0 }))).toBe(false);
  });

  it("returns false when tone is non-error and exitCode is undefined", () => {
    expect(isErroredWorkEntry(makeWorkEntry({ tone: "tool" }))).toBe(false);
  });
});

describe("computeMessageDurationStart", () => {
  it("returns message createdAt when there is no preceding user message", () => {
    const result = computeMessageDurationStart([
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:05Z",
        completedAt: "2026-01-01T00:00:10Z",
      },
    ]);
    expect(result).toEqual(new Map([["a1", "2026-01-01T00:00:05Z"]]));
  });

  it("uses the user message createdAt for the first assistant response", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
      ]),
    );
  });

  it("uses the previous assistant completedAt for subsequent assistant responses", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:00:55Z",
        completedAt: "2026-01-01T00:00:55Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["a2", "2026-01-01T00:00:30Z"],
      ]),
    );
  });

  it("does not advance the boundary for a streaming message without completedAt", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      { id: "a1", role: "assistant", createdAt: "2026-01-01T00:00:30Z" },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:00:55Z",
        completedAt: "2026-01-01T00:00:55Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["a2", "2026-01-01T00:00:00Z"],
      ]),
    );
  });

  it("resets the boundary on a new user message", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
      { id: "u2", role: "user", createdAt: "2026-01-01T00:01:00Z" },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:01:20Z",
        completedAt: "2026-01-01T00:01:20Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["u2", "2026-01-01T00:01:00Z"],
        ["a2", "2026-01-01T00:01:00Z"],
      ]),
    );
  });

  it("handles system messages without affecting the boundary", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      { id: "s1", role: "system", createdAt: "2026-01-01T00:00:01Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["s1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
      ]),
    );
  });

  it("returns empty map for empty input", () => {
    expect(computeMessageDurationStart([])).toEqual(new Map());
  });
});

describe("normalizeCompactToolLabel", () => {
  it("removes trailing completion wording from command labels", () => {
    expect(normalizeCompactToolLabel("Ran command complete")).toBe("Ran command");
  });

  it("removes trailing completion wording from other labels", () => {
    expect(normalizeCompactToolLabel("Read file completed")).toBe("Read file");
  });
});

describe("resolveAssistantMessageCopyState", () => {
  it("returns enabled copy state for completed assistant messages", () => {
    expect(
      resolveAssistantMessageCopyState({
        showCopyButton: true,
        text: "Ship it",
        streaming: false,
      }),
    ).toEqual({
      text: "Ship it",
      visible: true,
    });
  });

  it("hides copy while an assistant message is still streaming", () => {
    expect(
      resolveAssistantMessageCopyState({
        showCopyButton: true,
        text: "Still streaming",
        streaming: true,
      }),
    ).toEqual({
      text: "Still streaming",
      visible: false,
    });
  });

  it("hides copy for empty completed assistant messages", () => {
    expect(
      resolveAssistantMessageCopyState({
        showCopyButton: true,
        text: "   ",
        streaming: false,
      }),
    ).toEqual({
      text: null,
      visible: false,
    });
  });

  it("hides copy for non-terminal assistant messages", () => {
    expect(
      resolveAssistantMessageCopyState({
        showCopyButton: false,
        text: "Interim thought",
        streaming: false,
      }),
    ).toEqual({
      text: "Interim thought",
      visible: false,
    });
  });
});

describe("deriveMessagesTimelineRows", () => {
  it("only enables assistant copy for the terminal assistant message in a turn", () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-1-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: "user-1" as never,
            role: "user",
            text: "Write a poem",
            turnId: null,
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
          },
        },
        {
          id: "assistant-thought-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:10Z",
          message: {
            id: "assistant-thought" as never,
            role: "assistant",
            text: "I should ground this first.",
            turnId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:10Z",
            completedAt: "2026-01-01T00:00:11Z",
            streaming: false,
          },
        },
        {
          id: "assistant-final-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:20Z",
          message: {
            id: "assistant-final" as never,
            role: "assistant",
            text: "Here is the poem.",
            turnId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:20Z",
            completedAt: "2026-01-01T00:00:30Z",
            streaming: false,
          },
        },
      ],
      turnFoldExpandedById: { "turn-fold:settled:turn-1": true },
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const assistantRows = rows.filter(
      (row): row is Extract<(typeof rows)[number], { kind: "message" }> =>
        row.kind === "message" && row.message.role === "assistant",
    );

    // Commentary inside the expanded turn becomes a chapter; only the final
    // answer stays a message row, and it alone offers copy.
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "chapter", "message"]);
    expect(assistantRows).toHaveLength(1);
    expect(assistantRows[0]?.message.id).toBe("assistant-final");
    expect(assistantRows[0]?.showAssistantCopyButton).toBe(true);
  });

  it("starts a running turn expanded and replaces the standalone working row", () => {
    const turnId = TurnId.make("turn-1");
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: "user-1" as never,
            role: "user",
            text: "Inspect it",
            turnId: null,
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
          },
        },
        {
          id: "commentary-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:05Z",
          message: {
            id: "assistant-1" as never,
            role: "assistant",
            text: "Looking through the timeline.",
            turnId,
            createdAt: "2026-01-01T00:00:05Z",
            streaming: true,
          },
        },
        {
          id: "work-entry",
          kind: "work",
          createdAt: "2026-01-01T00:00:07Z",
          entry: makeWorkEntry({ id: "work-1", turnId }),
        },
      ],
      latestTurn: {
        turnId,
        state: "running",
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: null,
      },
      runningTurnId: turnId,
      isWorking: true,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "chapter"]);
    expect(rows[2]).toEqual(
      expect.objectContaining({
        kind: "chapter",
        id: "chapter:assistant-1",
        status: "active",
        turnSettled: false,
      }),
    );
    expect(rows[2]?.kind === "chapter" ? rows[2].entries.map((entry) => entry.id) : []).toEqual([
      "work-1",
    ]);
    expect(rows[1]).toEqual(
      expect.objectContaining({
        kind: "turn-fold",
        foldId: "turn-fold:running:turn-1",
        status: "running",
        durationStart: "2026-01-01T00:00:01Z",
        expanded: true,
      }),
    );
    expect(rows.some((row) => row.kind === "working")).toBe(false);
  });

  it("automatically collapses a settled turn and leaves its final response visible", () => {
    const turnId = TurnId.make("turn-1");
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: "user-1" as never,
            role: "user",
            text: "Build it",
            turnId: null,
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
          },
        },
        {
          id: "commentary-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:05Z",
          message: {
            id: "assistant-commentary" as never,
            role: "assistant",
            text: "Checking.",
            turnId,
            createdAt: "2026-01-01T00:00:05Z",
            completedAt: "2026-01-01T00:00:06Z",
            streaming: false,
          },
        },
        {
          id: "work-entry",
          kind: "work",
          createdAt: "2026-01-01T00:00:10Z",
          entry: makeWorkEntry({ id: "work-1", turnId }),
        },
        {
          id: "final-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:39Z",
          message: {
            id: "assistant-final" as never,
            role: "assistant",
            text: "Done",
            turnId,
            createdAt: "2026-01-01T00:00:39Z",
            completedAt: "2026-01-01T00:00:40Z",
            streaming: false,
          },
        },
      ],
      latestTurn: {
        turnId,
        state: "completed",
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: "2026-01-01T00:00:40Z",
      },
      runningTurnId: null,
      turnFoldExpandedById: { "turn-fold:running:turn-1": true },
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(rows.map((row) => row.id)).toEqual([
      "user-entry",
      "turn-fold:settled:turn-1",
      "final-entry",
    ]);
    expect(rows[1]).toEqual(
      expect.objectContaining({
        kind: "turn-fold",
        label: "Worked 40s",
        expanded: false,
      }),
    );
  });

  it("merges direct-spawn rows in one work block into a single row", () => {
    const spawnEntry = (
      id: string,
      createdAt: string,
      agentSpawn: NonNullable<WorkLogEntry["agentSpawn"]>,
    ) => ({
      id: `entry-${id}`,
      kind: "work" as const,
      createdAt,
      entry: makeWorkEntry({ id, createdAt, tone: "info", label: "Agent", agentSpawn }),
    });
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        spawnEntry("spawn-a", "2026-01-01T00:00:01Z", { workflowId: null, agentTaskIds: ["a"] }),
        spawnEntry("spawn-b", "2026-01-01T00:00:02Z", { workflowId: null, agentTaskIds: ["b"] }),
        spawnEntry("workflow", "2026-01-01T00:00:03Z", {
          workflowId: "wf",
          agentTaskIds: ["wf", "wf:wf:1"],
        }),
        spawnEntry("spawn-c", "2026-01-01T00:00:04Z", {
          workflowId: null,
          agentTaskIds: ["b", "c"],
        }),
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const spawns = rows.flatMap((row) =>
      row.kind === "work" ? row.groupedEntries.map((entry) => [entry.id, entry.agentSpawn]) : [],
    );
    expect(spawns).toEqual([
      ["spawn-a", { workflowId: null, agentTaskIds: ["a", "b", "c"] }],
      ["workflow", { workflowId: "wf", agentTaskIds: ["wf", "wf:wf:1"] }],
    ]);
  });

  it("shows one summary and reveals all tool calls only when expanded", () => {
    const timelineEntries = [
      {
        id: "work-entry-1",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:01Z",
        entry: makeWorkEntry({ id: "work-1", createdAt: "2026-01-01T00:00:01Z" }),
      },
      {
        id: "work-entry-2",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:02Z",
        entry: makeWorkEntry({ id: "work-2", createdAt: "2026-01-01T00:00:02Z" }),
      },
    ];
    const baseInput = {
      timelineEntries,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    };

    // The disclosure leads the group, so the recap reads as the heading of the
    // run it folds and expanding it reveals the rows directly beneath.
    const collapsed = deriveMessagesTimelineRows(baseInput);
    expect(collapsed.map((row) => row.id)).toEqual(["work-toggle:work-entry-1"]);
    expect(collapsed[0]).toEqual(
      expect.objectContaining({
        kind: "work-toggle",
        hiddenCount: 2,
        onlyToolEntries: true,
        expanded: false,
      }),
    );

    const expanded = deriveMessagesTimelineRows({
      ...baseInput,
      workGroupExpandedById: { "work-group:work-entry-1": true },
    });
    expect(expanded.map((row) => row.id)).toEqual(["work-toggle:work-entry-1", "work-1", "work-2"]);
  });

  it("keeps the plain count when a folded run hides a failure", () => {
    const timelineEntries = [
      {
        id: "work-entry-1",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:01Z",
        entry: makeWorkEntry({
          id: "work-1",
          createdAt: "2026-01-01T00:00:01Z",
          command: "bun typecheck",
        }),
      },
      {
        id: "work-entry-2",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:02Z",
        entry: makeWorkEntry({
          id: "work-2",
          createdAt: "2026-01-01T00:00:02Z",
          command: "bun lint",
        }),
      },
      {
        id: "work-entry-3",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:03Z",
        entry: makeWorkEntry({ id: "work-3", createdAt: "2026-01-01T00:00:03Z", tone: "error" }),
      },
      {
        id: "work-entry-4",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:04Z",
        entry: makeWorkEntry({ id: "work-4", createdAt: "2026-01-01T00:00:04Z" }),
      },
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    // "Ran 2 commands" would account for only the two tool rows and quietly
    // conceal the failed one until the group was expanded.
    const toggle = rows.find((row) => row.kind === "work-toggle");
    expect(toggle?.kind === "work-toggle" ? toggle.summary : undefined).toBeNull();
  });

  it("recaps a folded run of tool calls by category", () => {
    const timelineEntries = [
      {
        id: "work-entry-1",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:01Z",
        entry: makeWorkEntry({
          id: "work-1",
          createdAt: "2026-01-01T00:00:01Z",
          command: "bun typecheck",
        }),
      },
      {
        id: "work-entry-2",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:02Z",
        entry: makeWorkEntry({
          id: "work-2",
          createdAt: "2026-01-01T00:00:02Z",
          command: "cat src/app.ts",
        }),
      },
      {
        id: "work-entry-3",
        kind: "work" as const,
        createdAt: "2026-01-01T00:00:03Z",
        entry: makeWorkEntry({ id: "work-3", createdAt: "2026-01-01T00:00:03Z" }),
      },
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const toggle = rows.find((row) => row.kind === "work-toggle");
    expect(toggle?.kind === "work-toggle" ? toggle.summary?.label : null).toBe(
      "Ran 1 command, Read 1 file, 1 other tool call",
    );
  });

  it("counts device tool calls as their own category in a recap", () => {
    const deviceEntry = (index: number, action: string) => ({
      id: `work-entry-${index}`,
      kind: "work" as const,
      createdAt: `2026-01-01T00:00:0${index}Z`,
      entry: makeWorkEntry({
        id: `work-${index}`,
        createdAt: `2026-01-01T00:00:0${index}Z`,
        itemType: "mcp_tool_call",
        deviceTool: { name: "mcp__ryco_device__device", input: { action } },
      }),
    });
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "work-entry-1",
          kind: "work" as const,
          createdAt: "2026-01-01T00:00:01Z",
          entry: makeWorkEntry({
            id: "work-1",
            createdAt: "2026-01-01T00:00:01Z",
            command: "bun typecheck",
          }),
        },
        deviceEntry(2, "tap"),
        deviceEntry(3, "type"),
        deviceEntry(4, "screenshot"),
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const toggle = rows.find((row) => row.kind === "work-toggle");
    expect(toggle?.kind === "work-toggle" ? toggle.summary?.label : null).toBe(
      "Ran 1 command, Used the device 3 times",
    );
  });

  it("uses authoritative timing and a stopped label for an interrupted turn", () => {
    const turnId = TurnId.make("turn-interrupted");
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "work-entry",
          kind: "work",
          createdAt: "2026-01-01T00:00:05Z",
          entry: makeWorkEntry({ id: "work-1", turnId }),
        },
      ],
      latestTurn: {
        turnId,
        state: "interrupted",
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: "2026-01-01T00:00:47Z",
      },
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(rows).toEqual([
      expect.objectContaining({
        kind: "turn-fold",
        label: "You stopped after 47s",
        expanded: false,
      }),
    ]);
  });

  it("says Interrupted, not You stopped, when the session ended the turn", () => {
    const turnId = TurnId.make("turn-released");
    const input = {
      timelineEntries: [
        {
          id: "work-entry",
          kind: "work" as const,
          createdAt: "2026-01-01T00:00:05Z",
          entry: makeWorkEntry({ id: "work-1", turnId }),
        },
      ],
      latestTurn: {
        turnId,
        state: "interrupted" as const,
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: "2026-01-01T00:00:47Z",
      },
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    };
    const released = deriveMessagesTimelineRows({ ...input, latestTurnEndedBySession: true });
    expect(released).toEqual([
      expect.objectContaining({ kind: "turn-fold", label: "Interrupted after 47s" }),
    ]);
    // A completed turn never reads as interrupted, whatever the session did after.
    const completed = deriveMessagesTimelineRows({
      ...input,
      latestTurn: { ...input.latestTurn, state: "completed" as const },
      latestTurnEndedBySession: true,
    });
    expect(completed).toEqual([
      expect.objectContaining({ kind: "turn-fold", label: "Worked 47s" }),
    ]);
  });

  it("keeps the previous turn settled while a newly sent message awaits its turn id", () => {
    const previousTurnId = TurnId.make("turn-previous");
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "previous-work-entry",
          kind: "work",
          createdAt: "2026-01-01T00:00:05Z",
          entry: makeWorkEntry({ id: "work-previous", turnId: previousTurnId }),
        },
        {
          id: "new-user-entry",
          kind: "message",
          createdAt: "2026-01-01T00:01:00Z",
          message: {
            id: "user-new" as never,
            role: "user",
            text: "Do the next thing",
            turnId: null,
            createdAt: "2026-01-01T00:01:00Z",
            streaming: false,
          },
        },
      ],
      latestTurn: {
        turnId: previousTurnId,
        state: "completed",
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: "2026-01-01T00:00:10Z",
      },
      runningTurnId: null,
      isWorking: true,
      activeTurnStartedAt: "2026-01-01T00:01:00Z",
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(rows.map((row) => row.kind)).toEqual(["turn-fold", "message", "working"]);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        foldId: "turn-fold:settled:turn-previous",
        expanded: false,
      }),
    );
  });

  it("projects assistant diff summaries and user revert counts onto the affected rows", () => {
    const assistantTurnDiffSummary = {
      turnId: "turn-1" as never,
      completedAt: "2026-01-01T00:00:30Z",
      assistantMessageId: "assistant-1" as never,
      checkpointTurnCount: 2,
      files: [{ path: "src/index.ts", additions: 3, deletions: 1 }],
    };

    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: "user-1" as never,
            role: "user",
            text: "Do the thing",
            turnId: null,
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
          },
        },
        {
          id: "assistant-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:20Z",
          message: {
            id: "assistant-1" as never,
            role: "assistant",
            text: "Done",
            turnId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:20Z",
            completedAt: "2026-01-01T00:00:30Z",
            streaming: false,
          },
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map([
        ["assistant-1" as never, assistantTurnDiffSummary],
      ]),
      revertTurnCountByUserMessageId: new Map([["user-1" as never, 1]]),
    });

    const userRow = rows.find(
      (row): row is Extract<(typeof rows)[number], { kind: "message" }> =>
        row.kind === "message" && row.message.role === "user",
    );
    const assistantRow = rows.find(
      (row): row is Extract<(typeof rows)[number], { kind: "message" }> =>
        row.kind === "message" && row.message.role === "assistant",
    );

    expect(userRow?.revertTurnCount).toBe(1);
    expect(assistantRow?.assistantTurnDiffSummary).toBe(assistantTurnDiffSummary);
  });

  it("keeps context handoffs as dedicated rows outside work groups and turn folds", () => {
    const marker = makeContextHandoffMarker();
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "work-before",
          kind: "work",
          createdAt: "2026-01-01T00:00:01Z",
          entry: makeWorkEntry({ id: "work-before", createdAt: "2026-01-01T00:00:01Z" }),
        },
        {
          id: marker.id,
          kind: "context-handoff",
          createdAt: marker.createdAt,
          marker,
        },
        {
          id: "work-after",
          kind: "work",
          createdAt: "2026-01-01T00:00:03Z",
          entry: makeWorkEntry({ id: "work-after", createdAt: "2026-01-01T00:00:03Z" }),
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    expect(rows.map((row) => row.kind)).toEqual(["work", "context-handoff", "work"]);
    expect(rows[1]).toEqual({
      kind: "context-handoff",
      id: marker.id,
      createdAt: marker.createdAt,
      marker,
    });
    expect(deriveTimelineMinimapItems(rows)).toEqual([]);
  });
});

describe("chapter rows", () => {
  const turnId = TurnId.make("turn-ch");
  const userEntry = {
    id: "user-entry",
    kind: "message" as const,
    createdAt: "2026-01-01T00:00:00Z",
    message: {
      id: "user-1" as never,
      role: "user" as const,
      text: "Fix it",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
    },
  };
  const assistant = (id: string, createdAt: string, text: string, streaming = false) => ({
    id: `${id}-entry`,
    kind: "message" as const,
    createdAt,
    message: {
      id: id as never,
      role: "assistant" as const,
      text,
      turnId,
      createdAt,
      ...(streaming ? {} : { completedAt: createdAt }),
      streaming,
    },
  });
  const work = (id: string, createdAt: string, overrides: Partial<WorkLogEntry> = {}) => ({
    id: `${id}-entry`,
    kind: "work" as const,
    createdAt,
    entry: makeWorkEntry({ id, createdAt, turnId, ...overrides }),
  });
  const thinking = (id: string, createdAt: string) =>
    work(id, createdAt, { tone: "thinking", itemType: "reasoning", label: "Reasoning" });
  const baseInput = {
    isWorking: false,
    activeTurnStartedAt: null,
    turnDiffSummaryByAssistantMessageId: new Map(),
    revertTurnCountByUserMessageId: new Map(),
  };
  const chapters = (rows: ReturnType<typeof deriveMessagesTimelineRows>) =>
    rows.filter(
      (row): row is Extract<(typeof rows)[number], { kind: "chapter" }> => row.kind === "chapter",
    );

  it("groups each update with the steps after it and closes chapters on the next update", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry,
        assistant("c1", "2026-01-01T00:00:02Z", "Looking at the client."),
        work("w1", "2026-01-01T00:00:03Z"),
        work("w2", "2026-01-01T00:00:04Z"),
        assistant("c2", "2026-01-01T00:00:10Z", "Found it; editing."),
        work("w3", "2026-01-01T00:00:11Z"),
        assistant("final", "2026-01-01T00:00:20Z", "Done."),
      ],
      latestTurn: {
        turnId,
        state: "completed",
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: "2026-01-01T00:00:21Z",
      },
      turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
    });

    expect(rows.map((row) => row.id)).toEqual([
      "user-entry",
      "turn-fold:settled:turn-ch",
      "chapter:c1",
      "chapter:c2",
      "final-entry",
    ]);
    const [first, second] = chapters(rows);
    expect(first?.entries.map((entry) => entry.id)).toEqual(["w1", "w2"]);
    expect(second?.entries.map((entry) => entry.id)).toEqual(["w3"]);
    expect(first).toMatchObject({ status: "done", stepsExpanded: false, turnSettled: true });
    expect(second).toMatchObject({ status: "done", turnSettled: true });
  });

  it("never ends a turn before its last output, even when the stored end is too early", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry,
        assistant("c1", "2026-01-01T00:00:05Z", "Looking."),
        work("w1", "2026-01-01T00:00:06Z"),
        assistant("c2", "2026-01-01T00:00:30Z", "Searching."),
        work("w2", "2026-01-01T00:00:31Z"),
        assistant("final", "2026-01-01T00:01:50Z", "Done."),
      ],
      // Older projections stamped completion at the first finished message.
      latestTurn: {
        turnId,
        state: "completed",
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: "2026-01-01T00:00:05Z",
      },
      turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
    });
    expect(rows.find((row) => row.kind === "turn-fold")).toMatchObject({
      label: "Worked 1m 49s",
    });
  });

  it("leaves approval lifecycle rows to the composer's approval card", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      timelineEntries: [
        assistant("c1", "2026-01-01T00:00:02Z", "Looking."),
        work("approval", "2026-01-01T00:00:03Z", {
          tone: "info",
          label: "Command approval requested",
          requestKind: "command",
          detail: '/bin/zsh -lc "sed -n 1,40p a.ts"',
          approvalLifecycle: true,
        }),
        work("w1", "2026-01-01T00:00:04Z"),
      ],
    });
    expect(chapters(rows)[0]?.entries.map((entry) => entry.id)).toEqual(["w1"]);
  });

  describe("what happened to a turn besides its steps", () => {
    const approval = (
      id: string,
      createdAt: string,
      about: NonNullable<WorkLogEntry["approval"]>,
      detail?: string,
    ) =>
      work(id, createdAt, {
        tone: "info",
        label: about.decision ? "Approval resolved" : "Command approval requested",
        approvalLifecycle: true,
        approval: about,
        ...(detail ? { detail } : {}),
      });
    const refusedThenAllowed = [
      userEntry,
      assistant("c1", "2026-01-01T00:00:02Z", "Cleaning up."),
      work("refused", "2026-01-01T00:00:03Z", {
        toolCallId: "call-1",
        command: "rm -rf dist",
        completed: true,
      }),
      approval(
        "asked",
        "2026-01-01T00:00:04Z",
        { requestId: "r1", toolCallId: "call-1" },
        "Bash: rm -rf dist",
      ),
      approval("refusal", "2026-01-01T00:00:05Z", { requestId: "r1", decision: "decline" }),
      work("allowed", "2026-01-01T00:00:06Z", {
        toolCallId: "call-2",
        command: "rm -rf dist",
        completed: true,
        exitCode: 1,
      }),
    ];
    const compaction = (state: "compacting" | "compacted" | "failed") => ({
      id: `context-compaction:${state}`,
      kind: "context-compaction" as const,
      createdAt: "2026-01-01T00:00:07Z",
      marker: {
        id: `context-compaction:${state}`,
        activityId: state,
        createdAt: "2026-01-01T00:00:07Z",
        label: "Compacting context",
        turnId,
        state,
        compaction: null,
      },
    });
    const running = {
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
    };

    it("lets a refusal stand for the call it refused, and only for that one", () => {
      const steps = (showTurnEvents: boolean) =>
        chapters(
          deriveMessagesTimelineRows({
            ...running,
            showTurnEvents,
            timelineEntries: refusedThenAllowed,
          }),
        )[0]?.entries.map((entry) => [entry.id, entry.detail ?? entry.command]);
      // The same command, allowed later, keeps its own failed step.
      expect(steps(true)).toEqual([
        ["refusal", "rm -rf dist"],
        ["allowed", "rm -rf dist"],
      ]);
      // The frozen phone tier lists the calls as it always did.
      expect(steps(false)?.map(([id]) => id)).toEqual(["refused", "allowed"]);
    });

    it("shows a compaction that runs or failed, but only a finished one on the phone tier", () => {
      const kinds = (showTurnEvents: boolean) =>
        deriveMessagesTimelineRows({
          ...running,
          showTurnEvents,
          timelineEntries: [
            userEntry,
            compaction("compacted"),
            compaction("failed"),
            compaction("compacting"),
          ],
        }).flatMap((row) => (row.kind === "context-compaction" ? [row.marker.state] : []));
      expect(kinds(true)).toEqual(["compacted", "failed", "compacting"]);
      expect(kinds(false)).toEqual(["compacted"]);
    });
  });

  it("folds a compaction away with its turn, but keeps its line in view on the phone tier", () => {
    const kinds = (showTurnEvents: boolean) =>
      deriveMessagesTimelineRows({
        ...baseInput,
        showTurnEvents,
        timelineEntries: [
          userEntry,
          work("w1", "2026-01-01T00:00:03Z"),
          {
            id: "context-compaction:1",
            kind: "context-compaction" as const,
            createdAt: "2026-01-01T00:00:04Z",
            marker: {
              id: "context-compaction:1",
              activityId: "1",
              createdAt: "2026-01-01T00:00:04Z",
              label: "Context compacted",
              turnId,
              state: "compacted" as const,
              compaction: null,
            },
          },
          assistant("done", "2026-01-01T00:00:06Z", "Done."),
        ],
      }).map((row) => row.kind);
    expect(kinds(true)).toEqual(["message", "turn-fold", "message"]);
    expect(kinds(false)).toEqual(["message", "turn-fold", "context-compaction", "message"]);
  });

  describe("a message steered into a working turn", () => {
    const steered = (createdAt: string, turn: TurnId | null = turnId) => ({
      id: "steer-entry",
      kind: "message" as const,
      createdAt,
      message: {
        id: MessageId.make("steer-1"),
        role: "user" as const,
        text: "Cap the backoff at 30 seconds.",
        turnId: turn,
        createdAt,
        completedAt: createdAt,
        streaming: false,
        dispatchMode: "steer" as const,
      },
    });
    const running = {
      ...baseInput,
      isWorking: true,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      runningTurnId: turnId,
      latestTurn: {
        turnId,
        state: "running" as const,
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: null,
      },
      showSteerJoins: true,
    };
    const before = [
      userEntry,
      assistant("c1", "2026-01-01T00:00:02Z", "Looking at the client."),
      work("w1", "2026-01-01T00:00:03Z"),
    ];
    const steerOf = (rows: ReturnType<typeof deriveMessagesTimelineRows>) => {
      const row = rows.find((candidate) => candidate.id === "steer-entry");
      return row?.kind === "message" ? row.steer : undefined;
    };

    it("joins the turn's rail and waits to be picked up while nothing has followed it", () => {
      const rows = deriveMessagesTimelineRows({
        ...running,
        timelineEntries: [...before, steered("2026-01-01T00:00:05Z")],
      });

      expect(rows.map((row) => row.kind)).toEqual([
        "message",
        "turn-fold",
        "chapter",
        "message",
        "chapter",
      ]);
      expect(steerOf(rows)).toEqual({ state: "waiting" });
      // The turn's live line moves below the message, with the step the message interrupted.
      expect(chapters(rows).map((row) => [row.status, row.entries.length])).toEqual([
        ["done", 0],
        ["active", 1],
      ]);
    });

    it("stops waiting at the turn's first output after it and stays on the rail", () => {
      const rows = deriveMessagesTimelineRows({
        ...running,
        timelineEntries: [
          ...before,
          steered("2026-01-01T00:00:05Z"),
          assistant("c2", "2026-01-01T00:00:07Z", "Capping it.", true),
        ],
      });

      expect(rows.map((row) => row.kind)).toEqual([
        "message",
        "turn-fold",
        "chapter",
        "message",
        "chapter",
      ]);
      expect(steerOf(rows)).toEqual({ state: "joined", afterMs: 6_000 });
    });

    it("is picked up by nobody once the turn has ended", () => {
      const rows = deriveMessagesTimelineRows({
        ...running,
        isWorking: false,
        runningTurnId: null,
        latestTurn: {
          turnId,
          state: "interrupted",
          startedAt: "2026-01-01T00:00:01Z",
          completedAt: "2026-01-01T00:00:06Z",
        },
        timelineEntries: [...before, steered("2026-01-01T00:00:05Z")],
      });

      expect(steerOf(rows)).toEqual({ state: "stopped" });
    });

    it("stays a plain message where the join is not shown, and for a queued message", () => {
      const phone = deriveMessagesTimelineRows({
        ...running,
        showSteerJoins: false,
        timelineEntries: [...before, steered("2026-01-01T00:00:05Z")],
      });
      expect(steerOf(phone)).toBeUndefined();

      const queued = deriveMessagesTimelineRows({ ...running, timelineEntries: [...before] });
      expect(queued.every((row) => row.kind !== "message" || row.steer === undefined)).toBe(true);
    });

    it("re-renders the row only when its join changes", () => {
      const waiting = deriveMessagesTimelineRows({
        ...running,
        timelineEntries: [...before, steered("2026-01-01T00:00:05Z")],
      });
      const first = computeStableMessagesTimelineRows(waiting, { byId: new Map(), result: [] });
      const same = computeStableMessagesTimelineRows(
        deriveMessagesTimelineRows({
          ...running,
          timelineEntries: [...before, steered("2026-01-01T00:00:05Z")],
        }),
        first,
      );
      expect(same.result.at(-1)).toBe(first.result.at(-1));

      const pickedUp = computeStableMessagesTimelineRows(
        deriveMessagesTimelineRows({
          ...running,
          timelineEntries: [
            ...before,
            steered("2026-01-01T00:00:05Z"),
            assistant("c2", "2026-01-01T00:00:07Z", "Capping it.", true),
          ],
        }),
        first,
      );
      const row = pickedUp.result.find((candidate) => candidate.id === "steer-entry");
      expect(row).not.toBe(first.result.at(-1));
    });
  });

  it("moves thinking that precedes an update into that update's chapter", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      latestTurn: {
        turnId,
        state: "running",
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: null,
      },
      timelineEntries: [
        thinking("t1", "2026-01-01T00:00:01Z"),
        assistant("c1", "2026-01-01T00:00:03Z", "Plan."),
        work("w1", "2026-01-01T00:00:04Z"),
        thinking("t2", "2026-01-01T00:00:05Z"),
        assistant("c2", "2026-01-01T00:00:08Z", "Next.", true),
      ],
    });

    const [first, second] = chapters(rows);
    expect(first?.entries.map((entry) => entry.id)).toEqual(["t1", "w1"]);
    expect(second?.entries.map((entry) => entry.id)).toEqual(["t2"]);
    expect(first).toMatchObject({ status: "done", turnSettled: false });
    expect(second).toMatchObject({ status: "active", turnSettled: false });
  });

  it("opens a chapter without a paragraph when work comes first", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      timelineEntries: [work("w1", "2026-01-01T00:00:02Z"), work("w2", "2026-01-01T00:00:03Z")],
    });
    expect(chapters(rows)).toEqual([
      expect.objectContaining({ id: "chapter:w1", message: null, status: "active" }),
    ]);
  });

  describe("a settled turn", () => {
    const entries = [
      userEntry,
      assistant("c1", "2026-01-01T00:00:02Z", "Looking."),
      work("w1", "2026-01-01T00:00:03Z"),
      assistant("final", "2026-01-01T00:00:09Z", "Done."),
    ];
    const settled = {
      ...baseInput,
      timelineEntries: entries,
      latestTurn: {
        turnId,
        state: "completed" as const,
        startedAt: "2026-01-01T00:00:01Z",
        completedAt: "2026-01-01T00:00:10Z",
      },
    };
    const kinds = (input: Partial<Parameters<typeof deriveMessagesTimelineRows>[0]> = {}) =>
      deriveMessagesTimelineRows({ ...settled, ...input }).map((row) => row.kind);
    const folded = ["message", "turn-fold", "message"];
    const open = ["message", "turn-fold", "chapter", "message"];

    it("folds down to its answer, unless the user was reading in it", () => {
      expect(kinds()).toEqual(folded);
      expect(kinds({ keptOpenTurnIds: new Set([turnId]) })).toEqual(open);
      // Closing it afterwards wins over having been kept open.
      expect(
        kinds({
          keptOpenTurnIds: new Set([turnId]),
          turnFoldExpandedById: { "turn-fold:settled:turn-ch": false },
        }),
      ).toEqual(folded);
    });

    it("keeps the rows of a fold that is still closing", () => {
      const rows = deriveMessagesTimelineRows({ ...settled, foldingTurnIds: new Set([turnId]) });
      expect(rows.map((row) => row.kind)).toEqual(open);
      expect(rows[1]).toMatchObject({ kind: "turn-fold", expanded: false });
    });

    it("opens when a search hit is inside, and stays folded for one in its answer", () => {
      expect(kinds({ revealedMessageIds: new Set(["c1"]) })).toEqual(open);
      expect(kinds({ revealedMessageIds: new Set(["final"]) })).toEqual(folded);
    });

    it("hands its work and its changed files to the header, and none while it runs", () => {
      const diffSummary = {
        turnId,
        completedAt: "2026-01-01T00:00:10Z",
        files: [{ path: "a.ts", additions: 3, deletions: 1 }],
        assistantMessageId: MessageId.make("final"),
      };
      const header = deriveMessagesTimelineRows({
        ...settled,
        turnDiffSummaryByAssistantMessageId: new Map([[MessageId.make("final"), diffSummary]]),
      })[1];
      expect(header).toMatchObject({ kind: "turn-fold", diffSummary });
      expect(header?.kind === "turn-fold" ? header.entries.map((entry) => entry.id) : null).toEqual(
        ["w1"],
      );

      const running = deriveMessagesTimelineRows({
        ...baseInput,
        isWorking: true,
        runningTurnId: turnId,
        activeTurnStartedAt: "2026-01-01T00:00:01Z",
        timelineEntries: entries.slice(0, -1),
      })[1];
      expect(running).toMatchObject({ kind: "turn-fold", status: "running", entries: [] });
    });
  });

  it("lists a running turn's chapters even when an old choice folded it", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      turnFoldExpandedById: { "turn-fold:running:turn-ch": false },
      timelineEntries: [
        userEntry,
        assistant("c1", "2026-01-01T00:00:02Z", "Looking."),
        work("w1", "2026-01-01T00:00:03Z"),
      ],
    });
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "chapter"]);
  });

  it("honours a chapter's opened steps", () => {
    const [first, second] = chapters(
      deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: [
          assistant("c1", "2026-01-01T00:00:02Z", "Looking."),
          work("w1", "2026-01-01T00:00:03Z"),
          assistant("c2", "2026-01-01T00:00:04Z", "Editing."),
          work("w2", "2026-01-01T00:00:05Z"),
          assistant("final", "2026-01-01T00:00:09Z", "Done."),
        ],
        turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
        workGroupExpandedById: { "chapter:c1:steps": true },
      }),
    );
    expect(first?.stepsExpanded).toBe(true);
    expect(second?.stepsExpanded).toBe(false);
  });

  it("preserves an unchanged chapter row across rebuilds", () => {
    const input = {
      ...baseInput,
      timelineEntries: [
        assistant("c1", "2026-01-01T00:00:02Z", "Looking."),
        work("w1", "2026-01-01T00:00:03Z"),
        assistant("final", "2026-01-01T00:00:09Z", "Done."),
      ],
      turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
    };
    const first = computeStableMessagesTimelineRows(deriveMessagesTimelineRows(input), {
      byId: new Map(),
      result: [],
    });
    const second = computeStableMessagesTimelineRows(
      deriveMessagesTimelineRows({
        ...input,
        timelineEntries: input.timelineEntries.map((entry) => ({ ...entry })),
      }),
      first,
    );
    expect(second).toBe(first);
  });

  it("feeds the minimap the latest chapter paragraph while a turn runs", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      runningTurnId: turnId,
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      timelineEntries: [
        userEntry,
        assistant("c1", "2026-01-01T00:00:02Z", "First update."),
        work("w1", "2026-01-01T00:00:03Z"),
        assistant("c2", "2026-01-01T00:00:04Z", "Second update.", true),
      ],
    });
    expect(deriveTimelineMinimapItems(rows)[0]?.assistantText).toBe("Second update.");
  });

  describe("answered agent questions", () => {
    const exchangeEntry = (createdAt: string): TimelineEntry => {
      const exchange = {
        id: "user-input:answer-1",
        activityId: "answer-1",
        requestActivityId: "ask-1",
        createdAt,
        turnId,
        cancelled: false,
        questions: [
          {
            id: "Which library?",
            header: "Library",
            question: "Which library?",
            options: ["React", "Vue"],
            answer: "React",
          },
        ],
      };
      // The request and resolution rows the exchange stands in for.
      const workEntries = [
        makeWorkEntry({ id: "ask-1", createdAt: "2026-01-01T00:00:04Z", turnId }),
        makeWorkEntry({ id: "answer-1", createdAt, turnId }),
      ];
      return { id: exchange.id, kind: "user-input-exchange", createdAt, exchange, workEntries };
    };
    const timelineEntries = [
      userEntry,
      assistant("c1", "2026-01-01T00:00:02Z", "Checking the stack."),
      work("w1", "2026-01-01T00:00:03Z"),
      exchangeEntry("2026-01-01T00:00:05Z"),
      work("w2", "2026-01-01T00:00:06Z"),
      assistant("final", "2026-01-01T00:00:20Z", "Done."),
    ];
    const settled = {
      turnId,
      state: "completed" as const,
      startedAt: "2026-01-01T00:00:01Z",
      completedAt: "2026-01-01T00:00:21Z",
    };

    it("stay visible when their turn folds into its disclosure", () => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries,
        latestTurn: settled,
        showUserInputExchanges: true,
      });
      expect(rows.map((row) => row.id)).toEqual([
        "user-entry",
        "turn-fold:settled:turn-ch",
        "user-input:answer-1",
        "final-entry",
      ]);
    });

    it("sit between the chapters of an open turn, never inside one", () => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries,
        latestTurn: settled,
        turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
        showUserInputExchanges: true,
      });
      expect(rows.map((row) => row.id)).toEqual([
        "user-entry",
        "turn-fold:settled:turn-ch",
        "chapter:c1",
        "user-input:answer-1",
        "chapter:w2",
        "final-entry",
      ]);
      expect(chapters(rows).map((row) => row.entries.map((entry) => entry.id))).toEqual([
        ["w1"],
        ["w2"],
      ]);
    });

    it("render only where they are shown, keeping their row across rebuilds", () => {
      const derive = (show: boolean) =>
        deriveMessagesTimelineRows({
          ...baseInput,
          timelineEntries,
          latestTurn: settled,
          turnFoldExpandedById: { "turn-fold:settled:turn-ch": true },
          showUserInputExchanges: show,
        });
      const first = computeStableMessagesTimelineRows(derive(true), {
        byId: new Map(),
        result: [],
      });
      expect(computeStableMessagesTimelineRows(derive(true), first)).toBe(first);

      // The frozen phone tier shows nothing new: the question's bare rows stay in its turn.
      const hidden = derive(false);
      expect(hidden.some((row) => row.kind === "user-input-exchange")).toBe(false);
      expect(chapters(hidden).map((row) => row.entries.map((entry) => entry.id))).toEqual([
        ["w1", "ask-1", "answer-1", "w2"],
      ]);
    });
  });
});

describe("fork from here", () => {
  const turn1 = TurnId.make("turn-1");
  const turn2 = TurnId.make("turn-2");
  const message = (
    id: string,
    role: "user" | "assistant",
    second: number,
    turnId: TurnId | null,
    streaming = false,
  ): TimelineEntry => ({
    id: `${id}-entry`,
    kind: "message",
    createdAt: `2026-01-01T00:00:${String(second).padStart(2, "0")}Z`,
    message: {
      id: MessageId.make(id),
      role,
      text: `${id} text`,
      turnId,
      createdAt: `2026-01-01T00:00:${String(second).padStart(2, "0")}Z`,
      ...(streaming ? {} : { completedAt: `2026-01-01T00:00:${String(second).padStart(2, "0")}Z` }),
      streaming,
    },
  });
  const entries = [
    message("user-1", "user", 0, null),
    message("commentary-1", "assistant", 5, turn1),
    message("reply-1", "assistant", 10, turn1),
    message("user-2", "user", 20, null),
    message("reply-2", "assistant", 30, turn2),
  ];
  const forkableIds = (rows: ReturnType<typeof deriveMessagesTimelineRows>) =>
    rows.flatMap((row) =>
      (row.kind === "message" || row.kind === "html-render") && row.forkFrom
        ? [row.forkFrom.messageId]
        : [],
    );
  const derive = (input: Partial<Parameters<typeof deriveMessagesTimelineRows>[0]>) =>
    deriveMessagesTimelineRows({
      timelineEntries: entries,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
      ...input,
    });

  it("marks only the terminal reply of each completed turn, and only where forking is offered", () => {
    const latestTurn = {
      turnId: turn2,
      state: "completed" as const,
      startedAt: "2026-01-01T00:00:20Z",
      completedAt: "2026-01-01T00:00:31Z",
    };
    expect(forkableIds(derive({ latestTurn, offerFork: true }))).toEqual(["reply-1", "reply-2"]);
    expect(forkableIds(derive({ latestTurn }))).toEqual([]);
  });

  it("never marks a reply whose turn is running, streaming or ended without completing", () => {
    const running = {
      turnId: turn2,
      state: "running" as const,
      startedAt: "2026-01-01T00:00:20Z",
      completedAt: null,
    };
    expect(forkableIds(derive({ latestTurn: running, offerFork: true }))).toEqual(["reply-1"]);
    const interrupted = { ...running, state: "interrupted" as const, completedAt: null };
    expect(forkableIds(derive({ latestTurn: interrupted, offerFork: true }))).toEqual(["reply-1"]);
    const streaming = [...entries.slice(0, 4), message("reply-2", "assistant", 30, turn2, true)];
    expect(
      forkableIds(
        derive({
          timelineEntries: streaming,
          latestTurn: { ...running, state: "completed", completedAt: "2026-01-01T00:00:31Z" },
          offerFork: true,
        }),
      ),
    ).toEqual(["reply-1"]);
  });

  it("re-renders a reply row when it becomes forkable", () => {
    const latestTurn = {
      turnId: turn2,
      state: "running" as const,
      startedAt: "2026-01-01T00:00:20Z",
      completedAt: null,
    };
    const before = computeStableMessagesTimelineRows(derive({ latestTurn, offerFork: true }), {
      byId: new Map(),
      result: [],
    });
    const after = computeStableMessagesTimelineRows(
      derive({
        latestTurn: { ...latestTurn, state: "completed", completedAt: "2026-01-01T00:00:31Z" },
        offerFork: true,
      }),
      before,
    );
    const reply = (state: typeof before) => state.result.find((row) => row.id === "reply-2-entry");
    expect(reply(after)).not.toBe(reply(before));
    expect(reply(after)?.kind === "message" && reply(after)).toMatchObject({
      forkFrom: { messageId: "reply-2", turnId: turn2 },
    });
  });

  describe("turns that end on a page or a file", () => {
    const completed = {
      turnId: turn1,
      state: "completed" as const,
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:00:40Z",
    };
    const carrier = (
      id: string,
      second: number,
      attachment: "page" | "file" | "none",
    ): TimelineEntry => {
      const at = `2026-01-01T00:00:${String(second).padStart(2, "0")}Z`;
      return {
        id: `${id}-entry`,
        kind: "message",
        createdAt: at,
        message: {
          id: MessageId.make(id),
          role: "assistant",
          text: "",
          turnId: turn1,
          createdAt: at,
          completedAt: at,
          streaming: false,
          ...(attachment === "page"
            ? {
                attachments: [
                  {
                    type: "file" as const,
                    id: `${id}-attachment`,
                    name: "report.html",
                    mimeType: "text/html",
                    sizeBytes: 12,
                    htmlRender: { title: "Report", height: 320 },
                  },
                ],
              }
            : attachment === "file"
              ? {
                  attachments: [
                    {
                      type: "file" as const,
                      id: `${id}-attachment`,
                      name: "data.csv",
                      mimeType: "text/csv",
                      sizeBytes: 12,
                    },
                  ],
                }
              : {}),
        },
      };
    };
    const offers = (rows: ReturnType<typeof deriveMessagesTimelineRows>) =>
      rows.flatMap((row) =>
        (row.kind === "message" || row.kind === "html-render") && row.forkFrom
          ? [{ kind: row.kind, id: row.id, from: row.forkFrom.messageId }]
          : [],
      );

    it("offers a page-only turn's fork on its page, from the page's message", () => {
      const pageOnly = [message("user-1", "user", 0, null), carrier("page-1", 10, "page")];
      const rows = derive({ timelineEntries: pageOnly, latestTurn: completed, offerFork: true });
      expect(offers(rows)).toEqual([
        { kind: "html-render", id: "html-render:page-1:page-1-attachment", from: "page-1" },
      ]);
      expect(offers(derive({ timelineEntries: pageOnly, latestTurn: completed }))).toEqual([]);
      // The page row re-renders when its turn settles and the fork appears.
      const running = { ...completed, state: "running" as const, completedAt: null };
      const before = computeStableMessagesTimelineRows(
        derive({ timelineEntries: pageOnly, latestTurn: running, offerFork: true }),
        { byId: new Map(), result: [] },
      );
      expect(offers(before.result)).toEqual([]);
      const after = computeStableMessagesTimelineRows(rows, before);
      expect(offers(after.result)).toHaveLength(1);
    });

    it("forks from a blank reply that a page stands in for, on that page", () => {
      const pageThenBlank = [
        message("user-1", "user", 0, null),
        carrier("page-1", 10, "page"),
        carrier("blank-1", 20, "none"),
      ];
      expect(
        offers(derive({ timelineEntries: pageThenBlank, latestTurn: completed, offerFork: true })),
      ).toEqual([
        { kind: "html-render", id: "html-render:page-1:page-1-attachment", from: "blank-1" },
      ]);
    });

    it("offers the fork on a file published after the reply, still from the reply", () => {
      const replyThenFile = [
        message("user-1", "user", 0, null),
        message("reply-1", "assistant", 10, turn1),
        carrier("file-1", 20, "file"),
      ];
      expect(
        offers(derive({ timelineEntries: replyThenFile, latestTurn: completed, offerFork: true })),
      ).toEqual([{ kind: "message", id: "file-1-entry", from: "reply-1" }]);
    });

    it("keeps a page before the reply off the fork: the reply ends the turn", () => {
      const pageThenReply = [
        message("user-1", "user", 0, null),
        carrier("page-1", 10, "page"),
        message("reply-1", "assistant", 20, turn1),
      ];
      expect(
        offers(derive({ timelineEntries: pageThenReply, latestTurn: completed, offerFork: true })),
      ).toEqual([{ kind: "message", id: "reply-1-entry", from: "reply-1" }]);
    });
  });

  it("renders the fork-origin divider only where it is shown, keeping its row across rebuilds", () => {
    const marker = {
      id: "fork-origin:fork:forked",
      activityId: "fork:forked",
      createdAt: "2026-01-01T00:00:40Z",
      sourceThreadId: "source" as never,
      sourceMessageId: MessageId.make("source-reply"),
      sourceTurnId: turn2,
      sourceTitle: "Source",
      inheritedMessageCount: 5,
      providerContext: "native" as const,
      checkout: { kind: "current-checkout" as const, worktreePath: null, branch: "main" },
      notices: [],
    };
    const withDivider: TimelineEntry[] = [
      ...entries,
      { id: marker.id, kind: "fork-origin", createdAt: marker.createdAt, marker },
    ];
    expect(
      derive({ timelineEntries: withDivider, showForkOrigin: true })
        .map((row) => row.kind)
        .at(-1),
    ).toBe("fork-origin");
    expect(derive({ timelineEntries: withDivider }).some((row) => row.kind === "fork-origin")).toBe(
      false,
    );
    const first = computeStableMessagesTimelineRows(
      derive({ timelineEntries: withDivider, showForkOrigin: true }),
      { byId: new Map(), result: [] },
    );
    const second = computeStableMessagesTimelineRows(
      derive({ timelineEntries: withDivider, showForkOrigin: true }),
      first,
    );
    expect(second).toBe(first);
  });

  it("gives what an integration did its own row, between the agent's tool calls", () => {
    const work = (id: string, second: number, integration?: WorkLogEntry["integration"]) => ({
      id,
      kind: "work" as const,
      createdAt: `2026-01-01T00:00:${second}Z`,
      entry: {
        id,
        createdAt: `2026-01-01T00:00:${second}Z`,
        label: integration ? "ChatGPT renamed this thread to “Cart”" : id,
        tone: "info" as const,
        ...(integration ? { integration } : {}),
      },
    });
    const chatgpt = { via: "app", name: "ChatGPT", brand: "chatgpt" } as const;
    const rows = derive({
      timelineEntries: [work("a", 50), work("renamed", 52, chatgpt), work("b", 53)],
    });
    expect(rows.map((row) => row.kind)).toEqual(["work", "integration-action", "work"]);
    expect(rows[1]).toEqual({
      kind: "integration-action",
      id: "renamed",
      createdAt: "2026-01-01T00:00:52Z",
      label: "ChatGPT renamed this thread to “Cart”",
      integration: chatgpt,
    });
  });

  it("renders a model switch only where it is described and visible", () => {
    const claude = ProviderInstanceId.make("claude");
    const marker = {
      id: "model-switch:user-2",
      createdAt: "2026-01-01T00:00:20Z",
      targetMessageId: MessageId.make("user-2"),
      from: { instanceId: claude, model: "opus" },
      to: { instanceId: claude, model: "sonnet" },
    };
    const withSwitch: TimelineEntry[] = [
      ...entries.slice(0, 3),
      { id: marker.id, kind: "model-switch", createdAt: marker.createdAt, marker },
      ...entries.slice(3),
    ];
    const description = { from: "Opus", to: "Sonnet", label: "Opus → Sonnet" };
    const shown = derive({ timelineEntries: withSwitch, describeModelSwitch: () => description });
    const index = shown.findIndex((row) => row.kind === "model-switch");
    expect(shown[index]).toEqual({
      kind: "model-switch",
      id: marker.id,
      createdAt: marker.createdAt,
      description,
    });
    expect(shown[index + 1]).toMatchObject({ kind: "message", id: "user-2-entry" });
    // The frozen phone tier passes no describer; an invisible change describes as null.
    for (const rows of [
      derive({ timelineEntries: withSwitch }),
      derive({ timelineEntries: withSwitch, describeModelSwitch: () => null }),
    ]) {
      expect(rows.some((row) => row.kind === "model-switch")).toBe(false);
    }
    const first = computeStableMessagesTimelineRows(shown, { byId: new Map(), result: [] });
    const second = computeStableMessagesTimelineRows(
      derive({
        timelineEntries: withSwitch,
        describeModelSwitch: () => ({ ...description }),
      }),
      first,
    );
    expect(second).toBe(first);
  });

  it("carries the fork callback through the stable context only when given", () => {
    const base = {
      timestampFormat: "locale" as const,
      routeThreadKey: "environment-local:thread-1",
      markdownCwd: undefined,
      resolvedTheme: "light" as const,
      workspaceRoot: undefined,
      skills: [],
      activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
      revealLedger: new StreamRevealLedger(),
      highlightedMessageId: null,
      threadMessageSearchQuery: "",
      threadMessageSearchOccurrencesByMessageId: new Map(),
      activeThreadMessageSearchOccurrence: null,
      onRevertUserMessage: () => {},
      onUndoTurn: () => {},
      onImageExpand: () => {},
      onOpenTurnDiff: () => {},
      onCloseDiff: () => {},
      onOpenAgents: () => {},
      onOpenAgent: () => {},
      onOpenMessageActions: () => {},
    };
    const onForkFromMessage = () => {};
    expect(buildTimelineStableState({ ...base, onForkFromMessage }).onForkFromMessage).toBe(
      onForkFromMessage,
    );
    expect("onForkFromMessage" in buildTimelineStableState(base)).toBe(false);
  });
});

describe("deriveRevertTurnCountByUserMessageId", () => {
  it("projects the first assistant diff summary after each user message", () => {
    const result = deriveRevertTurnCountByUserMessageId({
      timelineEntries: [
        {
          id: "user-1-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: "user-1" as never,
            role: "user",
            text: "Do the first thing",
            turnId: null,
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
          },
        },
        {
          id: "work-1",
          kind: "work",
          createdAt: "2026-01-01T00:00:05Z",
          entry: makeWorkEntry({ id: "work-1", createdAt: "2026-01-01T00:00:05Z" }),
        },
        {
          id: "assistant-1-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:10Z",
          message: {
            id: "assistant-1" as never,
            role: "assistant",
            text: "Done",
            turnId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:10Z",
            streaming: false,
          },
        },
        {
          id: "user-2-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:20Z",
          message: {
            id: "user-2" as never,
            role: "user",
            text: "Do the second thing",
            turnId: null,
            createdAt: "2026-01-01T00:00:20Z",
            streaming: false,
          },
        },
        {
          id: "assistant-2-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:30Z",
          message: {
            id: "assistant-2" as never,
            role: "assistant",
            text: "Done again",
            turnId: "turn-2" as never,
            createdAt: "2026-01-01T00:00:30Z",
            streaming: false,
          },
        },
      ],
      turnDiffSummaryByAssistantMessageId: new Map([
        [
          "assistant-1" as never,
          {
            turnId: "turn-1" as never,
            completedAt: "2026-01-01T00:00:11Z",
            checkpointTurnCount: 3,
            files: [],
          },
        ],
        [
          "assistant-2" as never,
          {
            turnId: "turn-2" as never,
            completedAt: "2026-01-01T00:00:31Z",
            files: [],
          },
        ],
      ]),
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect(result).toEqual(new Map([["user-1" as never, 2]]));
  });
});

describe("computeStableMessagesTimelineRows", () => {
  it("preserves a context handoff row while its marker identity is unchanged", () => {
    const marker = makeContextHandoffMarker();
    const row = {
      kind: "context-handoff" as const,
      id: marker.id,
      createdAt: marker.createdAt,
      marker,
    };
    const initial = computeStableMessagesTimelineRows([row], { byId: new Map(), result: [] });
    const stable = computeStableMessagesTimelineRows([{ ...row }], initial);

    expect(stable).toBe(initial);
    expect(stable.result[0]).toBe(initial.result[0]);
  });

  it("returns the previous result when row order and content are unchanged", () => {
    const firstUserMessage = {
      id: "user-1" as never,
      role: "user" as const,
      text: "First",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
    };
    const secondUserMessage = {
      id: "user-2" as never,
      role: "user" as const,
      text: "Second",
      turnId: null,
      createdAt: "2026-01-01T00:00:10Z",
      streaming: false,
    };

    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "entry-user-1",
          kind: "message",
          createdAt: firstUserMessage.createdAt,
          message: firstUserMessage,
        },
        {
          id: "entry-user-2",
          kind: "message",
          createdAt: secondUserMessage.createdAt,
          message: secondUserMessage,
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const initial = computeStableMessagesTimelineRows(rows, {
      byId: new Map(),
      result: [],
    });

    const repeated = computeStableMessagesTimelineRows(rows, initial);

    expect(repeated).toBe(initial);
    expect(repeated.result).toBe(initial.result);
  });

  it("rebuilds a message row whose dispatch mode changes", () => {
    const message = {
      id: MessageId.make("user-1"),
      role: "user" as const,
      text: "Steer",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
    };
    const derive = (current: typeof message & { dispatchMode?: "steer" }) =>
      deriveMessagesTimelineRows({
        timelineEntries: [
          { id: "entry-user-1", kind: "message", createdAt: current.createdAt, message: current },
        ],
        isWorking: false,
        activeTurnStartedAt: null,
        turnDiffSummaryByAssistantMessageId: new Map(),
        revertTurnCountByUserMessageId: new Map(),
      });

    const initial = computeStableMessagesTimelineRows(derive(message), {
      byId: new Map(),
      result: [],
    });
    const next = computeStableMessagesTimelineRows(
      derive({ ...message, dispatchMode: "steer" }),
      initial,
    );

    expect(next).not.toBe(initial);
    expect(next.result[0]).not.toBe(initial.result[0]);
    const row = next.result[0];
    expect(row?.kind === "message" ? row.message.dispatchMode : undefined).toBe("steer");
  });

  it("returns a new result when row order changes without content changes", () => {
    const firstUserMessage = {
      id: "user-1" as never,
      role: "user" as const,
      text: "First",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
    };
    const secondUserMessage = {
      id: "user-2" as never,
      role: "user" as const,
      text: "Second",
      turnId: null,
      createdAt: "2026-01-01T00:00:10Z",
      streaming: false,
    };

    const firstRows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "entry-user-1",
          kind: "message",
          createdAt: firstUserMessage.createdAt,
          message: firstUserMessage,
        },
        {
          id: "entry-user-2",
          kind: "message",
          createdAt: secondUserMessage.createdAt,
          message: secondUserMessage,
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const initial = computeStableMessagesTimelineRows(firstRows, {
      byId: new Map(),
      result: [],
    });

    const reordered = computeStableMessagesTimelineRows([firstRows[1]!, firstRows[0]!], initial);

    expect(reordered).not.toBe(initial);
    expect(reordered.result).toEqual([initial.result[1], initial.result[0]]);
  });

  it("preserves unchanged grouped work rows when grouping arrays are rebuilt", () => {
    const firstWorkEntry = makeWorkEntry({
      id: "work-1",
      createdAt: "2026-01-01T00:00:00Z",
      label: "Read file",
      detail: "src/index.ts",
      changedFiles: ["src/index.ts"],
      changedFileStats: [{ path: "src/index.ts", additions: 4, deletions: 1 }],
    });
    const secondWorkEntry = makeWorkEntry({
      id: "work-2",
      createdAt: "2026-01-01T00:00:01Z",
      label: "Ran command",
      command: "bun lint",
      exitCode: 0,
    });
    const timelineEntries = [
      {
        id: "work-1",
        kind: "work" as const,
        createdAt: firstWorkEntry.createdAt,
        entry: firstWorkEntry,
      },
      {
        id: "work-2",
        kind: "work" as const,
        createdAt: secondWorkEntry.createdAt,
        entry: secondWorkEntry,
      },
    ];
    const firstRows = deriveMessagesTimelineRows({
      timelineEntries,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    const initial = computeStableMessagesTimelineRows(firstRows, {
      byId: new Map(),
      result: [],
    });
    const nextRows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          ...timelineEntries[0]!,
          entry: {
            ...firstWorkEntry,
            changedFiles: [...(firstWorkEntry.changedFiles ?? [])],
            changedFileStats: [...(firstWorkEntry.changedFileStats ?? [])],
          },
        },
        {
          ...timelineEntries[1]!,
          entry: { ...secondWorkEntry },
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const stable = computeStableMessagesTimelineRows(nextRows, initial);

    expect(stable).toBe(initial);
    expect(stable.result[0]).toBe(initial.result[0]);
  });

  it("preserves unchanged message rows when equal message objects are recreated", () => {
    const initialUserMessage = {
      id: "user-1" as never,
      role: "user" as const,
      text: "Start",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
      attachments: [
        {
          type: "image" as const,
          id: "attachment-1",
          name: "screen.png",
          mimeType: "image/png",
          sizeBytes: 42,
          previewUrl: "blob:screen",
        },
      ],
    };
    const initialAssistantMessage = {
      id: "assistant-1" as never,
      role: "assistant" as const,
      text: "Working",
      turnId: "turn-1" as never,
      createdAt: "2026-01-01T00:00:01Z",
      streaming: true,
    };
    const firstRows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-1-entry",
          kind: "message",
          createdAt: initialUserMessage.createdAt,
          message: initialUserMessage,
        },
        {
          id: "assistant-1-entry",
          kind: "message",
          createdAt: initialAssistantMessage.createdAt,
          message: initialAssistantMessage,
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    const initial = computeStableMessagesTimelineRows(firstRows, {
      byId: new Map(),
      result: [],
    });

    const nextRows = deriveMessagesTimelineRows({
      timelineEntries: [
        {
          id: "user-1-entry",
          kind: "message",
          createdAt: initialUserMessage.createdAt,
          message: {
            ...initialUserMessage,
            attachments: initialUserMessage.attachments.map((attachment) => ({
              type: attachment.type,
              id: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              previewUrl: attachment.previewUrl,
            })),
          },
        },
        {
          id: "assistant-1-entry",
          kind: "message",
          createdAt: initialAssistantMessage.createdAt,
          message: { ...initialAssistantMessage, text: "Working." },
        },
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

    const stable = computeStableMessagesTimelineRows(nextRows, initial);

    expect(stable.result[0]).toBe(initial.result[0]);
    expect(stable.result[1]).not.toBe(initial.result[1]);
  });
});

describe("timeline context split", () => {
  const STREAMING_KEYS = [
    "activeTurnInProgress",
    "activeTurnId",
    "isWorking",
    "isRevertingCheckpoint",
    "openDiffTurnId",
  ];
  const STABLE_KEYS = [
    "timestampFormat",
    "routeThreadKey",
    "markdownCwd",
    "resolvedTheme",
    "workspaceRoot",
    "skills",
    "activeThreadEnvironmentId",
    "revealLedger",
    "highlightedMessageId",
    "threadMessageSearchQuery",
    "threadMessageSearchOccurrencesByMessageId",
    "activeThreadMessageSearchOccurrence",
    "onRevertUserMessage",
    "onUndoTurn",
    "onImageExpand",
    "onOpenTurnDiff",
    "onCloseDiff",
    "onOpenAgents",
    "onOpenAgent",
    "onOpenMessageActions",
  ];

  function makeCombinedInput(): TimelineStreamingState & TimelineStableState {
    return {
      activeTurnInProgress: true,
      activeTurnId: TurnId.make("turn-1"),
      isWorking: true,
      isRevertingCheckpoint: false,
      openDiffTurnId: null,
      timestampFormat: "locale",
      routeThreadKey: "environment-local:thread-1",
      markdownCwd: "/repo",
      resolvedTheme: "light",
      workspaceRoot: "/repo",
      skills: [],
      activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
      revealLedger: new StreamRevealLedger(),
      highlightedMessageId: null,
      threadMessageSearchQuery: "",
      threadMessageSearchOccurrencesByMessageId: new Map(),
      activeThreadMessageSearchOccurrence: null,
      onRevertUserMessage: () => {},
      onUndoTurn: () => {},
      onImageExpand: () => {},
      onOpenTurnDiff: () => {},
      onCloseDiff: () => {},
      onOpenAgents: () => {},
      onOpenAgent: () => {},
      onOpenMessageActions: () => {},
    };
  }

  it("copies only the streaming-frequent fields into the streaming context", () => {
    const result = buildTimelineStreamingState(makeCombinedInput());
    expect(Object.keys(result).toSorted()).toEqual(STREAMING_KEYS.toSorted());
  });

  it("copies only the stable fields into the stable context", () => {
    const result = buildTimelineStableState(makeCombinedInput());
    expect(Object.keys(result).toSorted()).toEqual(STABLE_KEYS.toSorted());
  });

  it("partitions every shared field into exactly one context", () => {
    const overlap = STREAMING_KEYS.filter((key) => STABLE_KEYS.includes(key));
    expect(overlap).toEqual([]);
    expect([...STREAMING_KEYS, ...STABLE_KEYS].toSorted()).toEqual(
      Object.keys(makeCombinedInput()).toSorted(),
    );
  });

  it("preserves field values and callback identity", () => {
    const input = makeCombinedInput();
    const streaming = buildTimelineStreamingState(input);
    const stable = buildTimelineStableState(input);

    expect(streaming.isWorking).toBe(true);
    expect(stable.routeThreadKey).toBe("environment-local:thread-1");
    expect(stable.onCloseDiff).toBe(input.onCloseDiff);
  });
});

describe("HTML renders in the timeline", () => {
  const turnId = TurnId.make("turn-render");
  const at = (second: number) => `2026-09-04T12:00:${String(second).padStart(2, "0")}.000Z`;
  const renderAttachment = (id: string, heights?: Array<[number, number]>) => ({
    type: "file" as const,
    id,
    name: "Chart.html",
    mimeType: "text/html",
    sizeBytes: 2048,
    htmlRender: { title: "Chart", height: 420, ...(heights ? { heights } : {}) },
  });
  const userEntry = {
    id: "user-entry",
    kind: "message" as const,
    createdAt: at(0),
    message: {
      id: MessageId.make("user-1"),
      role: "user" as const,
      text: "Chart it",
      turnId: null,
      createdAt: at(0),
      streaming: false,
    },
  };
  const assistantEntry = (
    id: string,
    second: number,
    text: string,
    extra: Partial<{ attachments: ChatAttachment[]; streaming: boolean }> = {},
  ) => ({
    id: `${id}-entry`,
    kind: "message" as const,
    createdAt: at(second),
    message: {
      id: MessageId.make(id),
      role: "assistant" as const,
      text,
      turnId,
      createdAt: at(second),
      completedAt: at(second),
      streaming: false,
      ...extra,
    },
  });
  const renderEntry = (second = 3, attachments: ChatAttachment[] = [renderAttachment("chart")]) =>
    assistantEntry("render", second, " ", { attachments });
  const workEntry = (id: string, second: number) => ({
    id: `${id}-entry`,
    kind: "work" as const,
    createdAt: at(second),
    entry: makeWorkEntry({ id, createdAt: at(second), turnId }),
  });
  const turnEntries = () => [
    userEntry,
    assistantEntry("commentary", 1, "Checking."),
    workEntry("work-before", 2),
    renderEntry(),
    workEntry("work-after", 4),
    assistantEntry("final", 5, "Here it is."),
  ];
  const settled = { turnId, state: "completed" as const, startedAt: at(0), completedAt: at(6) };
  const rowsFor = (
    timelineEntries: TimelineEntry[],
    options: { expanded?: boolean; running?: boolean } = {},
  ) =>
    deriveMessagesTimelineRows({
      timelineEntries,
      latestTurn: options.running
        ? { turnId, state: "running", startedAt: at(0), completedAt: null }
        : settled,
      runningTurnId: options.running ? turnId : null,
      turnFoldExpandedById: options.expanded ? { "turn-fold:settled:turn-render": true } : {},
      isWorking: options.running === true,
      activeTurnStartedAt: options.running ? at(0) : null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });

  it("shows a render above the reply when its settled turn folds", () => {
    const rows = rowsFor(turnEntries());
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "html-render", "message"]);
    expect(rows[2]).toEqual(
      expect.objectContaining({
        kind: "html-render",
        id: "html-render:render:chart",
        messageId: "render",
        htmlRender: { title: "Chart", height: 420 },
      }),
    );
    // The render never takes the reply's place or its copy button.
    const reply = rows[3];
    expect(reply?.kind === "message" ? reply.message.id : null).toBe("final");
    expect(reply?.kind === "message" ? reply.showAssistantCopyButton : null).toBe(true);
    expect(rows[1]).toEqual(expect.objectContaining({ label: "Worked 6s" }));
  });

  it("keeps the render above a reply the provider opened before publishing it", () => {
    // Codex keeps its reply's placeholder from the turn's start.
    const rows = rowsFor([
      userEntry,
      assistantEntry("commentary", 1, "Rendering it."),
      assistantEntry("final", 1, "Here it is."),
      workEntry("work-before", 2),
      renderEntry(),
    ]);
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "html-render", "message"]);
    const reply = rows[3];
    expect(reply?.kind === "message" ? reply.message.id : null).toBe("final");
  });

  it("moves a changed-files card keyed on the render onto the reply below it", () => {
    const summary = { turnId, files: [] } as unknown as TurnDiffSummary;
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        userEntry,
        workEntry("work-before", 1),
        assistantEntry("final", 2, "Here it is."),
        renderEntry(3),
      ],
      latestTurn: settled,
      runningTurnId: null,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map([[MessageId.make("render"), summary]]),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "html-render", "message"]);
    const render = rows[2];
    const reply = rows[3];
    expect(render?.kind === "html-render" ? render.assistantTurnDiffSummary : null).toBe(undefined);
    expect(reply?.kind === "message" ? reply.assistantTurnDiffSummary : null).toBe(summary);
  });

  it("drops a blank reply after a render instead of showing an empty response", () => {
    const summary = { turnId, files: [] } as unknown as TurnDiffSummary;
    const entries = [
      userEntry,
      assistantEntry("commentary", 1, "Rendering it."),
      assistantEntry("final", 1, ""),
      workEntry("work-before", 2),
      renderEntry(),
    ];
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      latestTurn: settled,
      runningTurnId: null,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map([[MessageId.make("final"), summary]]),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rows.map((row) => row.kind)).toEqual(["message", "turn-fold", "html-render"]);
    // The changed-files card keyed on the blank reply moves onto the page.
    const render = rows[2];
    expect(render?.kind === "html-render" ? render.assistantTurnDiffSummary : null).toBe(summary);

    // Without a render, a blank reply still says so.
    const plain = rowsFor([userEntry, assistantEntry("final", 1, "")]);
    expect(plain.map((row) => row.kind)).toEqual(["message", "message"]);
  });

  it.each([
    ["the page, then the blank reply", [userEntry, renderEntry(2), assistantEntry("final", 3, "")]],
    [
      "a blank placeholder opened before the page",
      [userEntry, assistantEntry("final", 1, ""), renderEntry(2)],
    ],
  ])("lands a link to the blank reply on the page standing in for it (%s)", (_shape, entries) => {
    // Forking is not offered here: the page stands in for the reply all the same.
    const rows = rowsFor(entries);
    expect(rows.map((row) => row.kind)).toEqual(["message", "html-render"]);
    expect(findMessagesTimelineRowIndex(rows, MessageId.make("final"))).toBe(1);
    expect(findMessagesTimelineRowIndex(rows, MessageId.make("render"))).toBe(1);
    expect(findMessagesTimelineRowIndex(rows, MessageId.make("user-1"))).toBe(0);
    expect(findMessagesTimelineRowIndex(rows, MessageId.make("elsewhere"))).toBe(-1);
  });

  it("splits an expanded turn's chapters around the render", () => {
    const rows = rowsFor(turnEntries(), { expanded: true });
    expect(rows.map((row) => row.kind)).toEqual([
      "message",
      "turn-fold",
      "chapter",
      "html-render",
      "chapter",
      "message",
    ]);
    expect(rows.map((row) => row.id)).toContain("chapter:commentary");
    expect(rows.map((row) => row.id)).toContain("chapter:work-after");
  });

  it("shows the render between a running turn's chapters", () => {
    const rows = rowsFor(turnEntries().slice(0, 5), { running: true });
    expect(rows.map((row) => row.kind)).toEqual([
      "message",
      "turn-fold",
      "chapter",
      "html-render",
      "chapter",
    ]);
    expect(rows.at(-1)).toEqual(expect.objectContaining({ kind: "chapter", status: "active" }));
  });

  it("never folds the reply away for a render published after it, and keeps the page above it", () => {
    const rows = rowsFor([
      userEntry,
      workEntry("work-before", 1),
      assistantEntry("final", 2, "Here it is."),
      renderEntry(3),
    ]);
    expect(rows.map((row) => row.id)).toEqual([
      "user-entry",
      "turn-fold:settled:turn-render",
      "html-render:render:chart",
      "final-entry",
    ]);
    const reply = rows[3];
    expect(reply?.kind === "message" ? reply.showAssistantCopyButton : null).toBe(true);
  });

  it("shows a render-only turn with one row per page and no empty reply", () => {
    const rows = rowsFor([
      userEntry,
      workEntry("work-before", 1),
      renderEntry(2, [renderAttachment("first"), renderAttachment("second")]),
    ]);
    expect(rows.map((row) => row.id)).toEqual([
      "user-entry",
      "turn-fold:settled:turn-render",
      "html-render:render:first",
      "html-render:render:second",
    ]);
    expect(rows.some((row) => row.kind === "message" && row.message.role === "assistant")).toBe(
      false,
    );
  });

  it("keeps the reply's elapsed time counting from the prompt, not the render", () => {
    const rows = rowsFor([userEntry, renderEntry(3), assistantEntry("final", 5, "Done.")]);
    const reply = rows.find((row) => row.kind === "message" && row.message.id === "final");
    expect(reply?.kind === "message" ? reply.durationStart : null).toBe(at(0));
  });

  it("carries a changed-files card keyed on the render message onto its last page", () => {
    const summary = {
      turnId,
      completedAt: at(6),
      assistantMessageId: MessageId.make("render"),
      checkpointTurnCount: 3,
      checkpointRef: "refs/ryco/checkpoint-3",
      files: [{ path: "chart.html", additions: 40, deletions: 0 }],
    } as unknown as TurnDiffSummary;
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        userEntry,
        renderEntry(2, [renderAttachment("first"), renderAttachment("second")]),
      ],
      latestTurn: settled,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map([[MessageId.make("render"), summary]]),
      revertTurnCountByUserMessageId: new Map(),
      undoTurnCountByTurnId: new Map([[turnId, 2]]),
    });
    const renders = rows.filter((row) => row.kind === "html-render");
    expect(renders.map((row) => row.assistantTurnDiffSummary)).toEqual([undefined, summary]);
    expect(renders.map((row) => row.assistantUndoTurnCount)).toEqual([undefined, 2]);
  });

  it("leaves a message with text, or a non-render file, as a message row", () => {
    const rows = rowsFor([
      userEntry,
      assistantEntry("mixed", 2, "See the chart.", { attachments: [renderAttachment("chart")] }),
      assistantEntry("plain", 3, " ", {
        attachments: [{ ...renderAttachment("plain"), mimeType: "text/plain" }],
      }),
      assistantEntry("streaming", 4, "", {
        attachments: [renderAttachment("live")],
        streaming: true,
      }),
    ]);
    expect(rows.some((row) => row.kind === "html-render")).toBe(false);
  });

  it("lists the turn's pages on its reply, never on a page-only turn or an earlier message", () => {
    const rows = rowsFor(
      [
        userEntry,
        assistantEntry("commentary", 1, "Checking."),
        renderEntry(2, [renderAttachment("first"), renderAttachment("second")]),
        assistantEntry("final", 5, "Here it is."),
      ],
      { expanded: true },
    );
    const reply = rows.find((row) => row.kind === "message" && row.message.id === "final");
    expect(reply?.kind === "message" ? reply.turnHtmlRenders : null).toEqual([
      {
        messageId: "render",
        attachment: renderAttachment("first"),
        htmlRender: { title: "Chart", height: 420 },
        version: 1,
      },
      {
        messageId: "render",
        attachment: renderAttachment("second"),
        htmlRender: { title: "Chart", height: 420 },
        version: 2,
      },
    ]);
    expect(
      rows.filter((row) => row.kind === "message" && row.turnHtmlRenders !== undefined),
    ).toEqual([reply]);

    // Only the reply lists them, even where an earlier message of the turn
    // shows as its own row (a turn left with a streaming message never folds).
    const unfolded = rowsFor([
      userEntry,
      assistantEntry("commentary", 1, "Checking.", { streaming: true }),
      renderEntry(2),
      assistantEntry("final", 5, "Here it is."),
    ]);
    expect(unfolded.map((row) => row.id)).toEqual([
      "user-entry",
      "commentary-entry",
      "html-render:render:chart",
      "final-entry",
    ]);
    expect(
      unfolded.flatMap((row) =>
        row.kind === "message" && row.turnHtmlRenders !== undefined ? [row.id] : [],
      ),
    ).toEqual(["final-entry"]);

    // A page-only turn ends with its page; there is no reply to list it.
    const pageOnly = rowsFor([userEntry, workEntry("work-before", 1), renderEntry(2)]);
    expect(pageOnly.some((row) => row.kind === "message" && row.turnHtmlRenders)).toBe(false);
    // Nor does a blank reply that the page stands in for.
    const blankReply = rowsFor([userEntry, renderEntry(2), assistantEntry("final", 3, "")]);
    expect(blankReply.map((row) => row.kind)).toEqual(["message", "html-render"]);
    // A turn without pages lists none.
    const plain = rowsFor([userEntry, assistantEntry("final", 1, "Done.")]);
    expect(plain.some((row) => row.kind === "message" && row.turnHtmlRenders)).toBe(false);
  });

  it("validates a page's metadata once, not on every derive", () => {
    const validate = vi.mocked(htmlRenderOfAttachment);
    const page = renderEntry(3, [
      {
        ...renderAttachment("chart"),
        htmlRender: {
          title: "Chart",
          height: 420,
          thumbnails: { dark: `data:image/webp;base64,${"A".repeat(40_000)}` },
        },
      },
    ]);
    const entries = turnEntries().map((entry) => (entry.id === "render-entry" ? page : entry));
    const readsOfPage = () =>
      validate.mock.calls.filter(([attachment]) => attachment === page.message.attachments?.[0])
        .length;

    rowsFor(entries);
    const firstDerive = readsOfPage();
    expect(firstDerive).toBe(1);
    // The reply streams on: every delta derives again, with the page unchanged.
    for (const text of ["Here it is,", "Here it is, with more."]) {
      rowsFor(
        entries.map((entry) =>
          entry.id === "final-entry" ? assistantEntry("final", 5, text) : entry,
        ),
      );
    }
    expect(readsOfPage()).toBe(firstDerive);
  });

  it("keeps the reply row, and its page cards, across rebuilds with equal pages", () => {
    const entries = turnEntries();
    const initial = computeStableMessagesTimelineRows(rowsFor(entries), {
      byId: new Map(),
      result: [],
    });
    const reply = initial.result.find((row) => row.id === "final-entry");
    expect(reply?.kind === "message" ? reply.turnHtmlRenders?.length : null).toBe(1);
    // Every rebuild re-derives the list; an equal one keeps the row.
    const rebuilt = computeStableMessagesTimelineRows(
      rowsFor(entries.map((entry) => (entry.id === "render-entry" ? renderEntry() : entry))),
      initial,
    );
    expect(rebuilt.result.find((row) => row.id === "final-entry")).toBe(reply);

    const retitled = computeStableMessagesTimelineRows(
      rowsFor(
        entries.map((entry) =>
          entry.id === "render-entry"
            ? renderEntry(3, [
                {
                  ...renderAttachment("chart"),
                  htmlRender: {
                    title: "Chart",
                    height: 420,
                    thumbnails: { dark: "data:image/webp;base64,AAAA" },
                  },
                },
              ])
            : entry,
        ),
      ),
      initial,
    );
    const updated = retitled.result.find((row) => row.id === "final-entry");
    expect(updated).not.toBe(reply);
    expect(
      updated?.kind === "message" ? updated.turnHtmlRenders?.[0]?.htmlRender.thumbnails : null,
    ).toEqual({ dark: "data:image/webp;base64,AAAA" });
  });

  it("keeps an equal render row, and its mounted frame, across rebuilds", () => {
    const entries = turnEntries();
    const initial = computeStableMessagesTimelineRows(rowsFor(entries), {
      byId: new Map(),
      result: [],
    });
    const rebuilt = computeStableMessagesTimelineRows(
      rowsFor(
        entries.map((entry) =>
          entry.id === "render-entry" ? renderEntry(3, [renderAttachment("chart")]) : entry,
        ),
      ),
      initial,
    );
    expect(rebuilt).toBe(initial);

    const remeasured = computeStableMessagesTimelineRows(
      rowsFor(
        entries.map((entry) =>
          entry.id === "render-entry"
            ? renderEntry(3, [renderAttachment("chart", [[760, 300]])])
            : entry,
        ),
      ),
      initial,
    );
    const before = initial.result.find((row) => row.kind === "html-render");
    const after = remeasured.result.find((row) => row.kind === "html-render");
    expect(after).not.toBe(before);
    expect(after?.kind === "html-render" ? after.htmlRender.heights : null).toEqual([[760, 300]]);
  });
});

describe("first-send worktree launch rows", () => {
  const userEntry = {
    id: "user-entry",
    kind: "message" as const,
    createdAt: "2026-01-01T00:00:00Z",
    message: {
      id: "user-1" as never,
      role: "user" as const,
      text: "Set up the feature",
      turnId: null,
      createdAt: "2026-01-01T00:00:00Z",
      streaming: false,
    },
  };

  it("keeps the working row up to report a failed setup", () => {
    const base = {
      timelineEntries: [userEntry],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    };
    expect(deriveMessagesTimelineRows(base).map((row) => row.kind)).toEqual(["message"]);
    expect(
      deriveMessagesTimelineRows({ ...base, showSetupRow: true }).map((row) => row.kind),
    ).toEqual(["message", "working"]);
  });

  it("counts the launched turn from the send, through its setup", () => {
    const turnId = TurnId.make("turn-1");
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        userEntry,
        {
          id: "assistant-thought-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:12Z",
          message: {
            id: "assistant-thought" as never,
            role: "assistant",
            text: "Looking around.",
            turnId,
            createdAt: "2026-01-01T00:00:12Z",
            completedAt: "2026-01-01T00:00:13Z",
            streaming: false,
          },
        },
        {
          id: "assistant-final-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:20Z",
          message: {
            id: "assistant-final" as never,
            role: "assistant",
            text: "Done.",
            turnId,
            createdAt: "2026-01-01T00:00:20Z",
            completedAt: "2026-01-01T00:00:30Z",
            streaming: false,
          },
        },
      ],
      latestTurn: {
        turnId,
        state: "completed",
        startedAt: "2026-01-01T00:00:10Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
      isWorking: false,
      activeTurnStartedAt: null,
      launchTurnDurationStart: "2026-01-01T00:00:00Z",
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    const fold = rows.find((row) => row.kind === "turn-fold");
    expect(fold?.kind === "turn-fold" ? fold.durationStart : null).toBe("2026-01-01T00:00:00Z");
    expect(fold?.kind === "turn-fold" ? fold.label : null).toBe("Worked 30s");
  });
});
