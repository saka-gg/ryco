/**
 * What an agent at work writes to its thread, for `measure-reconnect-catch-up.ts`: mostly tool
 * calls, background tasks, reasoning and usage reports, hardly any reply text.
 *
 * The shape was measured on one machine's real event log (the 7 days before 2026-12-25, 20
 * threads, mainly Claude), as counts, sizes and field names only; every text here comes from the
 * bench corpus. A gap starts right after an event of a thread that is being worked on, once per
 * minute of activity, and ends a fixed time later. `events` is the mean mix of the gaps whose
 * replay size lay between the 40th and 60th percentile; `replayKib` is the median replay, with
 * the previews and the slim event form the phone asks for.
 *
 * What decides how well it compresses is kept: a tool's command stands in its two updates and in
 * its result, and a task's title in its start and its end.
 *
 * @module reconnectWorkHistory
 */

/** Event counts by kind. A tool is a start, `toolUpdates / tools` updates and a completion. */
interface WorkMix {
  readonly tools: number;
  readonly toolUpdates: number;
  readonly tasks: number;
  readonly taskProgress: number;
  readonly reasoning: number;
  readonly contextUsage: number;
  readonly subagents: number;
  readonly subagentUpdates: number;
  readonly agentMessages: number;
  readonly warnings: number;
  readonly replyParts: number;
  readonly sessions: number;
}

export interface WorkGap {
  readonly minutes: number;
  readonly replayKib: number;
  readonly events: WorkMix;
}

const gap = (
  minutes: number,
  replayKib: number,
  // In the order of `WorkMix`.
  mix: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ],
): WorkGap => ({
  minutes,
  replayKib,
  events: {
    tools: mix[0],
    toolUpdates: mix[1],
    tasks: mix[2],
    taskProgress: mix[3],
    reasoning: mix[4],
    contextUsage: mix[5],
    subagents: mix[6],
    subagentUpdates: mix[7],
    agentMessages: mix[8],
    warnings: mix[9],
    replyParts: mix[10],
    sessions: mix[11],
  },
});

export const WORK_GAPS: ReadonlyArray<WorkGap> = [
  gap(1, 31, [2.1, 3.5, 1.1, 0.1, 1.8, 1.7, 0.1, 0.3, 0.1, 0.2, 0.8, 1.7]),
  gap(5, 128, [8.3, 14.6, 5.1, 1.2, 6.6, 6.4, 0.4, 0.9, 0.5, 0.7, 3.2, 6.1]),
  gap(15, 307, [19.2, 33.6, 16.2, 3.5, 14.5, 14.3, 1.1, 4.3, 1.2, 1.4, 6.9, 13.4]),
  gap(30, 554, [32.8, 61.7, 34.3, 8.5, 23.8, 23.4, 2.3, 9.8, 2.4, 2.5, 9.5, 24.8]),
  gap(60, 967, [52.5, 92.9, 64, 17.8, 43.4, 41.3, 3.5, 20.1, 3.6, 3.8, 17.4, 40.1]),
];

export function workGap(minutes: number): WorkGap {
  const found = WORK_GAPS.find((candidate) => candidate.minutes === minutes);
  if (found === undefined) {
    throw new Error(`No measured gap of ${minutes} minutes`);
  }
  return found;
}

/** Stored payload bytes at the 10th, 25th, 50th, 75th, 90th and 97th percentile. */
type SizeTable = readonly [number, number, number, number, number, number];
const PERCENTILES = [0.1, 0.25, 0.5, 0.75, 0.9, 0.97];
const SIZES = {
  toolUpdated: [346, 563, 777, 1_393, 4_053, 14_487],
  /** The result inside a tool's completion. */
  toolResult: [388, 1_022, 3_575, 12_513, 15_617, 15_969],
  taskStarted: [364, 387, 684, 2_283, 5_220, 13_126],
  taskProgress: [367, 374, 384, 437, 1_249, 1_400],
  reasoning: [197, 381, 529, 912, 1_594, 6_149],
  subagent: [391, 954, 3_356, 8_639, 18_157, 33_558],
  agentMessage: [570, 2_024, 3_737, 9_046, 18_066, 24_617],
  /** Text only. */
  replyPart: [40, 90, 150, 230, 560, 2_200],
} as const satisfies Record<string, SizeTable>;

function sizeAt(table: SizeTable, percentile: number): number {
  const above = PERCENTILES.findIndex((candidate) => candidate >= percentile);
  if (above === 0) return table[0];
  if (above === -1) return table[5];
  const [low, high] = [PERCENTILES[above - 1]!, PERCENTILES[above]!];
  const [small, large] = [table[above - 1]!, table[above]!];
  return small + ((percentile - low) / (high - low)) * (large - small);
}

/** The mean size of each of `count` equal bands of percentiles: few events keep the long tail. */
function bandSizes(table: SizeTable, count: number): number[] {
  const samples = 20;
  return Array.from({ length: count }, (_, band) => {
    let sum = 0;
    for (let sample = 0; sample < samples; sample += 1) {
      sum += sizeAt(table, (band + (sample + 0.5) / samples) / count);
    }
    return Math.round(sum / samples);
  });
}

export interface WorkSource {
  readonly int: (min: number, max: number) => number;
  /** A corpus slice of this many characters. */
  readonly text: (length: number) => string;
  /** A new id, unique in the thread. */
  readonly id: (kind: string) => string;
  readonly threadId: string;
}

export interface WorkActivity {
  readonly id: string;
  readonly tone: "info" | "tool" | "error";
  readonly kind: string;
  readonly summary: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** One event, in thread order. */
export type WorkItem =
  | { readonly type: "activity"; readonly activity: WorkActivity }
  /** Part of an assistant reply; the last part completes the message, with no text of its own. */
  | { readonly type: "reply"; readonly messageId: string; readonly text: string }
  | { readonly type: "reply-done"; readonly messageId: string }
  | { readonly type: "session" };

/**
 * The events of one measured gap. Sizes are spread evenly over their percentiles instead of
 * drawn, so one gap stands for the typical one and not for a lucky draw; the order is drawn.
 */
export function planWork(gap: WorkGap, source: WorkSource): ReadonlyArray<WorkItem> {
  const { events } = gap;
  const shuffled = <T>(items: T[]): T[] => {
    for (let index = items.length - 1; index > 0; index -= 1) {
      const other = source.int(0, index);
      [items[index], items[other]] = [items[other]!, items[index]!];
    }
    return items;
  };
  const sizes = (table: SizeTable, count: number) => shuffled(bandSizes(table, Math.round(count)));
  /** The payload with as much text as brings its JSON to about `bytes`. */
  const filled = <T>(bytes: number, build: (text: string) => T): T => {
    const room = bytes - JSON.stringify(build("")).length;
    if (room <= 0) return build("");
    const text = source.text(room);
    // Escapes make the JSON longer than the text.
    return build(text.slice(0, Math.floor((room * room) / (JSON.stringify(text).length - 2))));
  };
  const activity = (
    kind: string,
    summary: string,
    payload: Record<string, unknown>,
    options: { readonly id?: string; readonly tone?: WorkActivity["tone"] } = {},
  ): WorkItem => ({
    type: "activity",
    activity: {
      id: options.id ?? source.id("activity"),
      tone: options.tone ?? "info",
      kind,
      summary,
      payload,
    },
  });

  /** Events that belong together, such as one tool's. */
  const groups: WorkItem[][] = [];

  const updates = sizes(SIZES.toolUpdated, events.tools);
  const results = sizes(SIZES.toolResult, events.tools);
  const twice = Math.round(events.toolUpdates) - updates.length;
  for (const [index, updateBytes] of updates.entries()) {
    const itemId = source.id("toolu");
    const refs = { providerItemId: itemId, providerRefs: { providerItemId: itemId } };
    const updated = filled(updateBytes, (command) => ({
      itemType: "command_execution",
      status: "inProgress",
      detail: command.slice(0, 160),
      ...refs,
      data: { command },
    }));
    const { command } = updated.data;
    const tool = { tone: "tool" } as const;
    groups.push([
      activity(
        "tool.started",
        "Command run started",
        { itemType: "command_execution", status: "inProgress", ...refs, data: {} },
        tool,
      ),
      ...Array.from({ length: index < twice ? 2 : 1 }, () =>
        activity("tool.updated", "Command run", updated, tool),
      ),
      activity(
        "tool.completed",
        "Command run",
        {
          itemType: "command_execution",
          status: "completed",
          detail: updated.detail,
          ...refs,
          data: {
            toolName: "Bash",
            input: { command },
            result: filled(results[index]!, (content) => ({
              type: "tool_result",
              tool_use_id: itemId,
              content,
              is_error: false,
            })),
          },
        },
        tool,
      ),
    ]);
  }

  for (const bytes of sizes(SIZES.taskStarted, events.tasks)) {
    const taskId = source.id("task");
    const started = filled(bytes, (title) => ({
      taskId,
      taskType: "local_bash",
      agentKind: "background",
      title,
      detail: title.slice(0, 120),
      toolUseId: source.threadId,
      runtimeSessionId: "bench-runtime-session-0000000000000",
    }));
    groups.push([
      activity("task.started", "Task started", started),
      activity("task.completed", "Task completed", {
        ...started,
        status: "completed",
        summary: started.detail,
      }),
    ]);
  }

  for (const bytes of sizes(SIZES.taskProgress, events.taskProgress)) {
    groups.push([
      activity(
        "task.progress",
        "Task progress",
        filled(bytes, (detail) => ({
          taskId: source.id("task"),
          runtimeSessionId: "bench-runtime-session-0000000000000",
          detail,
          typedUsage: { totalTokens: source.int(1_000, 90_000), toolUses: source.int(1, 40) },
        })),
        { id: `task-progress:${source.threadId}:${source.id("task")}` },
      ),
    ]);
  }

  for (const bytes of sizes(SIZES.reasoning, events.reasoning)) {
    const itemId = source.id("reasoning");
    groups.push([
      activity(
        "reasoning",
        "Reasoning",
        filled(bytes, (text) => ({
          itemType: "reasoning",
          providerItemId: itemId,
          text,
          streaming: false,
          startedAt: "2026-11-01T09:00:00.000Z",
          updatedAt: "2026-11-01T09:00:05.000Z",
        })),
        { id: `reasoning:${source.threadId}:${itemId}` },
      ),
    ]);
  }

  // About six reports rewrite one gauge: a replay sends each, a window only the last.
  let gauge = "";
  const usage: WorkItem[] = [];
  for (let index = 0; index < Math.round(events.contextUsage); index += 1) {
    if (index % 6 === 0) {
      gauge = `claude-context-usage:${source.threadId}:${source.id("gauge")}`;
    }
    usage.push(
      activity(
        "context-window.updated",
        "Context window updated",
        {
          usedTokens: source.int(40_000, 380_000),
          maxTokens: 400_000,
          statisticsModel: "claude-opus-5-6",
          statisticsProvider: "claudeAgent",
          processedUsage: { sessionId: source.threadId, totalTokens: source.int(40_000, 999_999) },
          claudeCache: {
            modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [] },
            cwd: "/workspace/reconnect-bench/checkouts/a-worktree-with-an-ordinary-long-name",
            runtimeSessionId: "bench-runtime-session-0000000000000",
            messageId: source.id("message"),
            observedAt: "2026-11-01T09:00:00.000Z",
            model: "claude-opus-5-6",
            source: "assistant-usage",
            providerInstanceId: "claudeAgent",
            mainLoopTotals: {
              inputTokens: source.int(1, 99_999),
              cacheReadTokens: source.int(1, 9_999_999),
              cacheWriteTokens: source.int(1, 999_999),
            },
          },
        },
        { id: gauge },
      ),
    );
  }
  groups.push(...usage.map((item) => [item]));

  const subagentUpdates = Math.round(events.subagentUpdates);
  for (const bytes of sizes(SIZES.subagent, events.subagents)) {
    const started = filled(bytes, (prompt) => ({
      itemType: "collab_agent_tool_call",
      status: "inProgress",
      subagent: { id: source.id("subagent"), name: "worker", prompt },
    }));
    groups.push([
      activity("subagent.started", "Subagent started", started),
      activity("subagent.completed", "Subagent completed", { ...started, status: "completed" }),
    ]);
  }
  for (let index = 0; index < subagentUpdates; index += 1) {
    groups.push([
      activity(
        "subagent.updated",
        "Subagent updated",
        filled(545, (detail) => ({
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          subagent: { id: source.id("subagent"), name: "worker" },
          usage: { totalTokens: source.int(1_000, 90_000) },
          detail,
        })),
      ),
    ]);
  }
  for (const bytes of sizes(SIZES.agentMessage, events.agentMessages)) {
    const itemId = source.id("message");
    groups.push([
      activity(
        "agent.message",
        "Agent message",
        filled(bytes, (text) => ({
          itemType: "assistant_message",
          providerItemId: itemId,
          subagentId: source.threadId,
          text,
          streaming: false,
        })),
        { id: `agent-message:${source.threadId}:${itemId}` },
      ),
    ]);
  }
  for (let index = 0; index < Math.round(events.warnings); index += 1) {
    const warning = filled(316, (message) => ({ message }));
    groups.push([activity("runtime.warning", "Runtime warning", warning)]);
  }

  // Every third reply comes in two parts.
  const parts = sizes(SIZES.replyPart, events.replyParts);
  for (let reply = 0; parts.length > 0; reply += 1) {
    const messageId = source.id("assistant");
    groups.push([
      ...parts.splice(0, reply % 3 === 2 ? 2 : 1).map((length): WorkItem => ({
        type: "reply",
        messageId,
        text: source.text(length),
      })),
      { type: "reply-done", messageId },
    ]);
  }
  for (let index = 0; index < Math.round(events.sessions); index += 1) {
    groups.push([{ type: "session" }]);
  }

  // A group stays together, as a tool's events do: its repeats are near enough to compress.
  const items = shuffled(groups).flat();
  // Gauge reports are one series: they keep their own order.
  let gaugeIndex = 0;
  return items.map((item) =>
    item.type === "activity" && item.activity.kind === "context-window.updated"
      ? usage[gaugeIndex++]!
      : item,
  );
}
