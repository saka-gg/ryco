/**
 * Pi's RPC session events as Ryco runtime events. Pure: the adapter feeds records in order and
 * stamps nothing itself; turn start and end, approvals and questions stay with the adapter.
 *
 * - Each text and thinking block of an assistant message is its own item (`assistant_message`,
 *   `reasoning`), keyed by the message's sequence number and the block's `contentIndex`, as Pi
 *   interleaves them (a thinking block can end after the next text block started).
 * - Tool executions are tool items keyed by Pi's `toolCallId`; bash output streams as
 *   `command_output` deltas, cut from Pi's cumulative partial results.
 * - Usage comes from each finished assistant message.
 * - User, tool-result and custom messages are not mapped: Ryco shows its own user message, and a
 *   steered message reaches the timeline through Ryco.
 *
 * Per-session state is bounded: open blocks of the current message and running tool calls.
 *
 * @module piRuntimeEvents
 */
import {
  type EventId,
  RuntimeItemId,
  type ProviderDriverKind,
  type ProviderRuntimeEvent,
  type RuntimeContextCompaction,
  type ThreadId,
  type ThreadTokenUsageSnapshot,
  type ToolLifecycleItemType,
  type TurnId,
} from "@ryco/contracts";

import {
  compactionAmount,
  compactionDurationMs,
  compactionSummaryText,
} from "../contextCompactionReport.ts";
import type { PiRecord } from "./piJsonl.ts";

export interface PiEventStamp {
  readonly eventId: EventId;
  readonly createdAt: string;
}

/** Longest tool output kept on a completed tool item. */
export const PI_TOOL_OUTPUT_MAX_CHARS = 20_000;

/** How the last assistant message of a run ended, for the turn's outcome. */
export interface PiAssistantStop {
  readonly stopReason: string | undefined;
  readonly errorMessage: string | undefined;
}

export interface PiEventMapperOptions {
  readonly provider: ProviderDriverKind;
  readonly threadId: ThreadId;
  /** Distinguishes this process's item ids from another session's of the same thread. */
  readonly itemPrefix: string;
  readonly stamp: () => PiEventStamp;
  /** The current model's context window, for the usage gauge. */
  readonly contextWindow: () => number | undefined;
}

export interface PiEventMapper {
  /** Runtime events for one record, attributed to `turnId`. */
  readonly map: (
    record: PiRecord,
    turnId: TurnId | undefined,
  ) => ReadonlyArray<ProviderRuntimeEvent>;
  /** The stop of the newest finished assistant message since the last `resetStop`. */
  readonly lastStop: () => PiAssistantStop | undefined;
  readonly resetStop: () => void;
  /** Completes whatever is still open (an aborted stream, a dead process). */
  readonly closeOpenItems: (turnId: TurnId | undefined) => ReadonlyArray<ProviderRuntimeEvent>;
}

type BlockKind = "text" | "thinking";

interface OpenBlock {
  readonly itemId: string;
  readonly kind: BlockKind;
}

interface RunningTool {
  readonly itemType: ToolLifecycleItemType;
  readonly title: string;
  readonly data: Record<string, unknown>;
  /** Characters of streamed output already sent. */
  streamed: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Pi compacts when asked (`manual`), past its threshold, or after an overflow. */
function piCompactionTrigger(reason: unknown): Pick<RuntimeContextCompaction, "trigger"> {
  if (reason === "manual") return { trigger: "manual" };
  return reason === "threshold" || reason === "overflow" ? { trigger: "auto" } : {};
}

/** Pi's built-in tools by what they do; other tools (extensions, MCP) are dynamic. */
function toolKind(toolName: string): { itemType: ToolLifecycleItemType; kind?: string } {
  switch (toolName) {
    case "bash":
      return { itemType: "command_execution", kind: "execute" };
    case "edit":
      return { itemType: "file_change", kind: "edit" };
    case "write":
      return { itemType: "file_change", kind: "write" };
    case "read":
      return { itemType: "dynamic_tool_call", kind: "read" };
    case "grep":
    case "find":
    case "ls":
      return { itemType: "dynamic_tool_call", kind: "search" };
    default:
      return { itemType: "dynamic_tool_call" };
  }
}

/** The text of a tool result (`{content: [{type: "text", text}]}`); images are left out. */
export function piToolResultText(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  return result.content
    .flatMap((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("");
}

function truncate(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}\n… (${text.length - max} more characters)`
    : text;
}

/** Ryco's usage snapshot for an assistant message's `usage`. */
export function piUsageSnapshot(
  usage: unknown,
  contextWindow: number | undefined,
): ThreadTokenUsageSnapshot | undefined {
  if (!isRecord(usage)) return undefined;
  const input = nonNegativeInt(usage.input);
  const output = nonNegativeInt(usage.output);
  const cacheRead = nonNegativeInt(usage.cacheRead);
  const cacheWrite = nonNegativeInt(usage.cacheWrite);
  const reasoning = nonNegativeInt(usage.reasoning);
  // Pi's `input` excludes cache reads and writes; Ryco's input tokens include them.
  const inputTokens = input + cacheRead + cacheWrite;
  const totalTokens = nonNegativeInt(usage.totalTokens) || inputTokens + output;
  if (totalTokens === 0) return undefined;
  // The request's whole prompt plus its answer is what the context holds now.
  const usedTokens = inputTokens + output;
  return {
    usedTokens,
    ...(contextWindow !== undefined && contextWindow > 0 ? { maxTokens: contextWindow } : {}),
    lastUsedTokens: usedTokens,
    lastInputTokens: inputTokens,
    lastCachedInputTokens: cacheRead,
    lastOutputTokens: output,
    lastReasoningOutputTokens: reasoning,
    processedUsage: {
      scope: "request",
      inputTokens,
      cachedInputTokens: cacheRead,
      ...(usage.cacheWrite !== undefined ? { cacheWriteInputTokens: cacheWrite } : {}),
      outputTokens: output,
      reasoningOutputTokens: reasoning,
      totalTokens,
    },
    // Pi compacts on its own near the window's end, and runs `compact` when asked.
    compactsAutomatically: true,
    compactsOnRequest: true,
  };
}

export function makePiEventMapper(options: PiEventMapperOptions): PiEventMapper {
  const base = (turnId: TurnId | undefined) => ({
    ...options.stamp(),
    provider: options.provider,
    threadId: options.threadId,
    ...(turnId !== undefined ? { turnId } : {}),
  });

  let messageSeq = 0;
  let inAssistantMessage = false;
  const openBlocks = new Map<number, OpenBlock>();
  const runningTools = new Map<string, RunningTool>();
  let stop: PiAssistantStop | undefined;
  let compactionSeq = 0;
  let openCompaction:
    | { readonly startedAt: string; readonly known: RuntimeContextCompaction }
    | undefined;

  /** The compaction in progress ended without one: aborted, failed, or its run or process ended. */
  const failOpenCompaction = (turnId: TurnId | undefined): ReadonlyArray<ProviderRuntimeEvent> => {
    if (openCompaction === undefined) return [];
    const { known } = openCompaction;
    openCompaction = undefined;
    return [
      {
        type: "thread.state.changed",
        ...base(turnId),
        payload: { state: "compaction-failed", compaction: known },
      },
    ];
  };

  const blockItemId = (contentIndex: number) =>
    `${options.itemPrefix}:m${messageSeq}:c${contentIndex}`;

  const itemTypeOf = (kind: BlockKind) => (kind === "text" ? "assistant_message" : "reasoning");

  const startBlock = (
    turnId: TurnId | undefined,
    contentIndex: number,
    kind: BlockKind,
  ): ReadonlyArray<ProviderRuntimeEvent> => {
    const existing = openBlocks.get(contentIndex);
    if (existing !== undefined && existing.kind === kind) return [];
    const events = existing !== undefined ? completeBlock(turnId, contentIndex) : [];
    const itemId = blockItemId(contentIndex);
    openBlocks.set(contentIndex, { itemId, kind });
    return [
      ...events,
      {
        type: "item.started",
        ...base(turnId),
        itemId: RuntimeItemId.make(itemId),
        payload: { itemType: itemTypeOf(kind), status: "inProgress" },
      },
    ];
  };

  function completeBlock(
    turnId: TurnId | undefined,
    contentIndex: number,
  ): ReadonlyArray<ProviderRuntimeEvent> {
    const block = openBlocks.get(contentIndex);
    if (block === undefined) return [];
    openBlocks.delete(contentIndex);
    return [
      {
        type: "item.completed",
        ...base(turnId),
        itemId: RuntimeItemId.make(block.itemId),
        payload: { itemType: itemTypeOf(block.kind), status: "completed" },
      },
    ];
  }

  const delta = (
    turnId: TurnId | undefined,
    contentIndex: number,
    kind: BlockKind,
    text: string,
  ): ReadonlyArray<ProviderRuntimeEvent> => {
    if (text.length === 0) return [];
    const started = startBlock(turnId, contentIndex, kind);
    const block = openBlocks.get(contentIndex);
    if (block === undefined) return started;
    return [
      ...started,
      {
        type: "content.delta",
        ...base(turnId),
        itemId: RuntimeItemId.make(block.itemId),
        payload: {
          streamKind: kind === "text" ? "assistant_text" : "reasoning_text",
          delta: text,
        },
      },
    ];
  };

  const closeBlocks = (turnId: TurnId | undefined): ReadonlyArray<ProviderRuntimeEvent> =>
    [...openBlocks.keys()].flatMap((contentIndex) => completeBlock(turnId, contentIndex));

  const mapAssistantEvent = (
    event: Record<string, unknown>,
    turnId: TurnId | undefined,
  ): ReadonlyArray<ProviderRuntimeEvent> => {
    const contentIndex =
      typeof event.contentIndex === "number" && Number.isInteger(event.contentIndex)
        ? event.contentIndex
        : 0;
    switch (event.type) {
      case "text_start":
        return startBlock(turnId, contentIndex, "text");
      case "text_delta":
        return typeof event.delta === "string"
          ? delta(turnId, contentIndex, "text", event.delta)
          : [];
      case "thinking_start":
        return startBlock(turnId, contentIndex, "thinking");
      case "thinking_delta":
        return typeof event.delta === "string"
          ? delta(turnId, contentIndex, "thinking", event.delta)
          : [];
      case "text_end":
      case "thinking_end":
        return completeBlock(turnId, contentIndex);
      default:
        // Tool-call blocks stream the model's arguments; the tool item starts with its execution.
        return [];
    }
  };

  const toolStarted = (record: PiRecord, turnId: TurnId | undefined) => {
    const toolCallId = nonEmpty(record.toolCallId);
    if (toolCallId === undefined) return [];
    const toolName = nonEmpty(record.toolName) ?? "tool";
    const { itemType, kind } = toolKind(toolName);
    const data: Record<string, unknown> = {
      toolName,
      ...(kind !== undefined ? { kind } : {}),
      ...(record.args !== undefined ? { rawInput: record.args } : {}),
    };
    const tool: RunningTool = { itemType, title: toolName, data, streamed: 0 };
    runningTools.set(toolCallId, tool);
    return [
      {
        type: "item.started",
        ...base(turnId),
        itemId: RuntimeItemId.make(toolCallId),
        payload: { itemType, status: "inProgress", title: toolName, data },
      } satisfies ProviderRuntimeEvent,
    ];
  };

  const toolUpdated = (record: PiRecord, turnId: TurnId | undefined) => {
    const toolCallId = nonEmpty(record.toolCallId);
    const tool = toolCallId === undefined ? undefined : runningTools.get(toolCallId);
    if (toolCallId === undefined || tool === undefined || tool.itemType !== "command_execution") {
      return [];
    }
    // Pi sends the output so far; only what is new goes out.
    const text = piToolResultText(record.partialResult);
    if (text.length < tool.streamed) tool.streamed = 0;
    const fresh = text.slice(tool.streamed);
    if (fresh.length === 0) return [];
    tool.streamed = text.length;
    return [
      {
        type: "content.delta",
        ...base(turnId),
        itemId: RuntimeItemId.make(toolCallId),
        payload: { streamKind: "command_output", delta: fresh },
      } satisfies ProviderRuntimeEvent,
    ];
  };

  const toolEnded = (record: PiRecord, turnId: TurnId | undefined) => {
    const toolCallId = nonEmpty(record.toolCallId);
    if (toolCallId === undefined) return [];
    const toolName = nonEmpty(record.toolName) ?? "tool";
    const tool = runningTools.get(toolCallId) ?? {
      ...toolKind(toolName),
      title: toolName,
      data: { toolName, ...(toolKind(toolName).kind ? { kind: toolKind(toolName).kind } : {}) },
      streamed: 0,
    };
    runningTools.delete(toolCallId);
    const output = piToolResultText(record.result);
    const failed = record.isError === true;
    const detail = nonEmpty(truncate(output, 2_000));
    return [
      {
        type: "item.completed",
        ...base(turnId),
        itemId: RuntimeItemId.make(toolCallId),
        payload: {
          itemType: tool.itemType,
          status: failed ? "failed" : "completed",
          title: tool.title,
          ...(failed && detail !== undefined ? { detail } : {}),
          data: {
            ...tool.data,
            ...(output.length > 0 ? { rawOutput: truncate(output, PI_TOOL_OUTPUT_MAX_CHARS) } : {}),
          },
        },
      } satisfies ProviderRuntimeEvent,
    ];
  };

  const map = (
    record: PiRecord,
    turnId: TurnId | undefined,
  ): ReadonlyArray<ProviderRuntimeEvent> => {
    switch (record.type) {
      case "message_start": {
        const message = isRecord(record.message) ? record.message : undefined;
        if (message?.role !== "assistant") return [];
        const closed = closeBlocks(turnId);
        messageSeq += 1;
        inAssistantMessage = true;
        return closed;
      }
      case "message_update": {
        if (!inAssistantMessage || !isRecord(record.assistantMessageEvent)) return [];
        return mapAssistantEvent(record.assistantMessageEvent, turnId);
      }
      case "message_end": {
        const message = isRecord(record.message) ? record.message : undefined;
        if (message?.role !== "assistant") return [];
        inAssistantMessage = false;
        stop = {
          stopReason: nonEmpty(message.stopReason),
          errorMessage: nonEmpty(message.errorMessage),
        };
        const closed = closeBlocks(turnId);
        const usage = piUsageSnapshot(message.usage, options.contextWindow());
        return usage === undefined
          ? closed
          : [
              ...closed,
              {
                type: "thread.token-usage.updated",
                ...base(turnId),
                payload: { usage },
              },
            ];
      }
      case "tool_execution_start":
        return toolStarted(record, turnId);
      case "tool_execution_update":
        return toolUpdated(record, turnId);
      case "tool_execution_end":
        return toolEnded(record, turnId);
      case "compaction_start": {
        const event = base(turnId);
        compactionSeq += 1;
        openCompaction = {
          startedAt: event.createdAt,
          known: {
            id: `${options.itemPrefix}:compaction${compactionSeq}`,
            ...piCompactionTrigger(record.reason),
          },
        };
        return [
          {
            type: "thread.state.changed",
            ...event,
            payload: { state: "compacting", compaction: openCompaction.known },
          },
        ];
      }
      case "compaction_end": {
        const errorMessage = nonEmpty(record.errorMessage);
        if (record.aborted === true || errorMessage !== undefined) {
          const failed = failOpenCompaction(turnId);
          if (record.aborted === true) return failed;
          return [
            ...failed,
            {
              type: "runtime.warning",
              ...base(turnId),
              payload: { message: "Pi could not compact the conversation.", detail: errorMessage },
            },
          ];
        }
        const event = base(turnId);
        const open = openCompaction;
        openCompaction = undefined;
        if (open === undefined) compactionSeq += 1;
        const result = isRecord(record.result) ? record.result : {};
        const tokensBefore = compactionAmount(result.tokensBefore);
        const tokensAfter = compactionAmount(result.estimatedTokensAfter);
        const summary = compactionSummaryText(result.summary);
        const durationMs =
          open !== undefined ? compactionDurationMs(open.startedAt, event.createdAt) : undefined;
        return [
          {
            type: "thread.state.changed",
            ...event,
            payload: {
              state: "compacted",
              compaction: {
                id: open?.known.id ?? `${options.itemPrefix}:compaction${compactionSeq}`,
                ...piCompactionTrigger(record.reason),
                ...(tokensBefore !== undefined ? { tokensBefore } : {}),
                ...(tokensAfter !== undefined ? { tokensAfter } : {}),
                ...(durationMs !== undefined ? { durationMs } : {}),
                ...(summary !== undefined ? { summary } : {}),
              },
              ...(nonEmpty(record.reason) !== undefined
                ? { detail: { reason: record.reason } }
                : {}),
            },
          },
        ];
      }
      case "auto_retry_start": {
        const attempt = nonNegativeInt(record.attempt);
        const maxAttempts = nonNegativeInt(record.maxAttempts);
        const errorMessage = nonEmpty(record.errorMessage);
        return [
          {
            type: "runtime.notice",
            ...base(turnId),
            payload: {
              message:
                attempt > 0 && maxAttempts > 0
                  ? `Retrying the request (attempt ${attempt} of ${maxAttempts}).`
                  : "Retrying the request.",
              ...(errorMessage !== undefined ? { detail: errorMessage } : {}),
            },
          },
        ];
      }
      case "auto_retry_end": {
        if (record.success === true) return [];
        const finalError = nonEmpty(record.finalError);
        return [
          {
            type: "runtime.warning",
            ...base(turnId),
            payload: {
              message: "Pi gave up retrying the request.",
              ...(finalError !== undefined ? { detail: finalError } : {}),
            },
          },
        ];
      }
      case "extension_error": {
        const extension = nonEmpty(record.extensionPath);
        const error = nonEmpty(record.error);
        return [
          {
            type: "runtime.warning",
            ...base(turnId),
            payload: {
              message:
                extension !== undefined
                  ? `A Pi extension failed: ${extension}`
                  : "A Pi extension failed.",
              ...(error !== undefined ? { detail: error } : {}),
            },
          },
        ];
      }
      default:
        return [];
    }
  };

  const closeOpenItems = (turnId: TurnId | undefined): ReadonlyArray<ProviderRuntimeEvent> => {
    const events: ProviderRuntimeEvent[] = [...closeBlocks(turnId)];
    for (const [toolCallId, tool] of runningTools) {
      events.push({
        type: "item.completed",
        ...base(turnId),
        itemId: RuntimeItemId.make(toolCallId),
        payload: { itemType: tool.itemType, status: "failed", title: tool.title, data: tool.data },
      });
    }
    runningTools.clear();
    inAssistantMessage = false;
    events.push(...failOpenCompaction(turnId));
    return events;
  };

  return {
    map,
    lastStop: () => stop,
    resetStop: () => {
      stop = undefined;
    },
    closeOpenItems,
  };
}
