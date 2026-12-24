import {
  DEFAULT_INTERACTION_MODE,
  type ChatFileAttachment,
  type ChatMessage,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import {
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createThreadTimelineBuilder } from "@ryco/mobile-core/features/thread/model/threadTimelineModel";
import {
  buildThreadTimelineRows,
  createThreadTimelineRowKeeper,
  type ActivityFold,
  type ActivityRow,
  type TimelineEntryRow,
} from "@ryco/mobile-core/features/thread/model/threadActivityFold";
import {
  createThreadListRowAnnotator,
  type ThreadListRowFlags,
} from "@ryco/mobile-core/features/thread/model/threadTimelineList";

const TURNS = 40;
const TOOLS = 8;

function iso(second: number): string {
  return new Date(Date.UTC(2026, 11, 9, 10, 0, second)).toISOString();
}

function chatMessage(
  id: string,
  role: ChatMessage["role"],
  text: string,
  turnId: string,
  createdAt: string,
  streaming = false,
): ChatMessage {
  return { id: MessageId.make(id), role, text, turnId: TurnId.make(turnId), streaming, createdAt };
}

/** A thread of settled turns, then a running turn with tool calls and a streaming reply. */
function streamingThread(): Thread {
  const messages: ChatMessage[] = [];
  let second = 0;
  for (let turn = 0; turn < TURNS; turn += 1) {
    const turnId = `turn-${turn}`;
    messages.push(chatMessage(`user-${turn}`, "user", `Question ${turn}`, turnId, iso(++second)));
    messages.push(
      chatMessage(`reply-${turn}`, "assistant", `Answer ${turn}\n\n- one`, turnId, iso(++second)),
    );
  }
  const runningTurnId = `turn-${TURNS}`;
  messages.push(
    chatMessage(`user-${TURNS}`, "user", "Run the tests", runningTurnId, iso(++second)),
  );
  const activities: Thread["activities"] = Array.from({ length: TOOLS }, (_, index) => ({
    id: EventId.make(`tool-${index}`),
    kind: "tool.completed",
    tone: "tool",
    summary: "Ran command",
    turnId: TurnId.make(runningTurnId),
    createdAt: iso(++second),
    payload: { itemType: "command_execution", detail: `bun run check ${index}` },
  }));
  messages.push(
    chatMessage(`reply-${TURNS}`, "assistant", "Streaming", runningTurnId, iso(++second), true),
  );
  return {
    id: ThreadId.make("thread-1"),
    environmentId: EnvironmentId.make("environment-local"),
    codexThreadId: null,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    session: null,
    messages,
    turnDiffSummaries: [],
    activities,
    proposedPlans: [],
    error: null,
    createdAt: iso(0),
    archivedAt: null,
    latestTurn: {
      turnId: TurnId.make(runningTurnId),
      state: "running",
      requestedAt: iso(second),
      startedAt: iso(second),
      completedAt: null,
      assistantMessageId: null,
    },
    branch: null,
    worktreePath: null,
  };
}

/** The streaming reply after one more text delta; every other message keeps its object. */
function withDelta(thread: Thread, delta: string): Thread {
  const messages = [...thread.messages];
  const last = messages.at(-1)!;
  messages[messages.length - 1] = { ...last, text: `${last.text}${delta}` };
  return { ...thread, messages };
}

const FLAGS: ThreadListRowFlags = {
  forkableMessageIds: new Set(),
  highlightedMessageId: null,
};

describe("thread feed row identity while a reply streams", () => {
  it("changes only the streaming reply's row per text delta", () => {
    const buildTimeline = createThreadTimelineBuilder();
    const keepRows = createThreadTimelineRowKeeper();
    const annotate = createThreadListRowAnnotator();
    const runningTurnId = `turn-${TURNS}`;
    let clock = 10_000;
    // The feed samples the clock on every build (`ThreadFeedList`).
    const rowsOf = (thread: Thread) =>
      annotate(
        keepRows(
          buildThreadTimelineRows({
            entries: buildTimeline(thread)!.timeline,
            runningTurnId,
            expandedFoldIds: new Set(),
            now: iso((clock += 1)),
          }),
        ),
        FLAGS,
      );
    let thread = streamingThread();
    let previous = rowsOf(thread);
    expect(previous.some((row) => row.kind === "activity-fold")).toBe(true);
    let changed = 0;
    const DELTAS = 20;
    for (let delta = 0; delta < DELTAS; delta += 1) {
      thread = withDelta(thread, ` word${delta}`);
      const next = rowsOf(thread);
      expect(next.length).toBe(previous.length);
      changed += next.filter((row, index) => row !== previous[index]).length;
      previous = next;
    }
    console.info(
      `[row-identity] rows=${previous.length} deltas=${DELTAS} changed rows=${changed} (${changed / DELTAS} per delta)`,
    );
    // Measured before the keeper: all 83 rows, every delta.
    expect(changed).toBe(DELTAS);
    expect(previous.at(-1)).toMatchObject({ id: `reply-${TURNS}` });
  });
});

describe("createThreadTimelineRowKeeper", () => {
  const T = iso(1);
  const messageEntry = (id: string, text: string): TimelineEntryRow["entry"] => ({
    kind: "message",
    id: MessageId.make(id),
    createdAt: T,
    message: chatMessage(id, "assistant", text, "t", T),
  });
  const PAGE: ChatFileAttachment = {
    type: "file",
    id: "p",
    name: "p.html",
    mimeType: "text/html",
    sizeBytes: 1,
  };
  /** A reply row; its pages are new objects on every call, as each build makes them. */
  const entryRow = (
    entry: TimelineEntryRow["entry"],
    pageTitles?: ReadonlyArray<string>,
  ): TimelineEntryRow => ({
    kind: "entry",
    id: entry.id,
    entry,
    ...(pageTitles === undefined
      ? {}
      : {
          turnHtmlRenders: pageTitles.map((title) => ({
            attachment: PAGE,
            htmlRender: { title, height: 320 },
            messageId: MessageId.make("m"),
          })),
        }),
  });
  const step = (id: string, output: string): ActivityRow => ({
    id,
    heading: "Ran tests",
    detail: null,
    command: "bun run test",
    output,
    outputPreviewActivityId: null,
    outputPreviewBytes: null,
    exitCode: null,
    changedFiles: [],
    tone: "tool",
    completed: false,
  });
  const fold = (
    steps: ReadonlyArray<ActivityRow>,
    label = "Working…",
    id = "fold:t:a",
  ): ActivityFold => ({
    kind: "activity-fold",
    id,
    turnId: "t",
    status: "running",
    label,
    durationLabel: null,
    rows: steps,
    expanded: true,
    liveThought: { text: "Thinking", beforeRowId: null },
  });

  it("returns the previous array when nothing changed, and new objects for changed rows", () => {
    const keep = createThreadTimelineRowKeeper();
    const a = messageEntry("a", "one");
    const first = keep([entryRow(a), fold([step("s1", "x")])]);
    expect(keep([entryRow(a), fold([step("s1", "x")])])).toBe(first);

    const changed = entryRow(messageEntry("a", "one two"));
    const next = keep([changed, fold([step("s1", "x")], "Worked")]);
    expect(next[0]).toBe(changed);
    expect(next[1]).not.toBe(first[1]);
    expect(next[1]).toMatchObject({ label: "Worked" });
  });

  it("keeps a fold's unchanged steps when one step changes", () => {
    const keep = createThreadTimelineRowKeeper();
    const [before] = keep([fold([step("s1", "x"), step("s2", "y")])]);
    const [after] = keep([fold([step("s1", "x"), step("s2", "y and more"), step("s3", "")])]);
    if (before?.kind !== "activity-fold" || after?.kind !== "activity-fold") {
      throw new Error("expected folds");
    }
    expect(after).not.toBe(before);
    expect(after.rows[0]).toBe(before.rows[0]);
    expect(after.rows[1]).not.toBe(before.rows[1]);
    expect(after.rows.map((row) => row.output)).toEqual(["x", "y and more", ""]);
  });

  it("compares a reply's pages by value and a row's kind before its content", () => {
    const keep = createThreadTimelineRowKeeper();
    const a = messageEntry("a", "one");
    const first = keep([entryRow(a, ["Page"])]);
    expect(keep([entryRow(a, ["Page"])])).toBe(first);
    expect(keep([entryRow(a, ["New"])])[0]).not.toBe(first[0]);
    expect(keep([fold([], "Working…", "a")])[0]?.kind).toBe("activity-fold");
  });
});
