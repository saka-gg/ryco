import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EventId,
  ProviderDriverKind,
  type ProviderRuntimeEvent,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import { parsePiRecord, type PiRecord } from "./piJsonl.ts";
import { makePiEventMapper, piUsageSnapshot } from "./piRuntimeEvents.ts";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

/** The records Pi wrote in a recorded transcript (`<<` lines). */
function piOutput(name: string): ReadonlyArray<PiRecord> {
  return readFileSync(path.join(fixtures, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("<< "))
    .flatMap((line): PiRecord[] => {
      const record = parsePiRecord(line.slice(3));
      return record === undefined ? [] : [record];
    });
}

function makeMapper() {
  let n = 0;
  return makePiEventMapper({
    provider: ProviderDriverKind.make("pi"),
    threadId: ThreadId.make("thread-1"),
    itemPrefix: "pi:rt",
    stamp: () => ({ eventId: EventId.make(`e${++n}`), createdAt: "2026-12-09T00:00:00.000Z" }),
    contextWindow: () => 32_000,
  });
}

function mapAll(records: ReadonlyArray<PiRecord>, turnId = TurnId.make("turn-1")) {
  const mapper = makeMapper();
  const events = records.flatMap((record) => mapper.map(record, turnId));
  return { mapper, events };
}

const summary = (event: ProviderRuntimeEvent) => {
  switch (event.type) {
    case "item.started":
    case "item.updated":
    case "item.completed":
      return `${event.type} ${event.payload.itemType} ${event.itemId ?? ""}`;
    case "content.delta":
      return `delta ${event.payload.streamKind} ${JSON.stringify(event.payload.delta)}`;
    default:
      return event.type;
  }
};

describe("makePiEventMapper on recorded Pi transcripts", () => {
  it("maps a plain answer and a thinking answer to items, deltas and usage", () => {
    const { events, mapper } = mapAll(piOutput("basic"));
    expect(events.map(summary)).toEqual([
      "item.started assistant_message pi:rt:m1:c0",
      'delta assistant_text "Hello "',
      'delta assistant_text "you said: say hi"',
      "item.completed assistant_message pi:rt:m1:c0",
      "thread.token-usage.updated",
      "item.started reasoning pi:rt:m2:c0",
      'delta reasoning_text "Let me "',
      'delta reasoning_text "consider."',
      "item.started assistant_message pi:rt:m2:c1",
      'delta assistant_text "Thought about it."',
      "item.completed reasoning pi:rt:m2:c0",
      "item.completed assistant_message pi:rt:m2:c1",
      "thread.token-usage.updated",
    ]);
    expect(mapper.lastStop()).toEqual({ stopReason: "stop", errorMessage: undefined });
    expect(events.every((event) => event.turnId === "turn-1")).toBe(true);
  });

  it("maps an approved bash call with streamed output and a declined write", () => {
    const { events } = mapAll(piOutput("tools"));
    const tools = events.filter(
      (event) =>
        (event.type === "item.started" || event.type === "item.completed") &&
        event.payload.itemType !== "assistant_message",
    );
    expect(tools.map(summary)).toEqual([
      "item.started command_execution call_1",
      "item.completed command_execution call_1",
      "item.started file_change call_w",
      "item.completed file_change call_w",
    ]);
    const output = events.flatMap((event) =>
      event.type === "content.delta" && event.payload.streamKind === "command_output"
        ? [event.payload.delta]
        : [],
    );
    expect(output.join("")).toBe("hi from bash\n");
    const [, bashDone, writeStarted, writeDone] = tools;
    expect(bashDone?.type === "item.completed" && bashDone.payload).toMatchObject({
      status: "completed",
      title: "bash",
      data: {
        kind: "execute",
        rawInput: { command: "echo hi from bash" },
        rawOutput: "hi from bash\n",
      },
    });
    expect(writeStarted?.type === "item.started" && writeStarted.payload.data).toMatchObject({
      kind: "write",
      rawInput: { path: "note.txt" },
    });
    expect(writeDone?.type === "item.completed" && writeDone.payload).toMatchObject({
      status: "failed",
      detail: "Declined in Ryco: write did not run.",
    });
  });

  it("reports an aborted run's stop and ignores the user's steered message", () => {
    const records = piOutput("abort-steer");
    const firstSettled = records.findIndex((record) => record.type === "agent_settled");
    const aborted = mapAll(records.slice(0, firstSettled + 1));
    expect(aborted.mapper.lastStop()?.stopReason).toBe("aborted");

    const rest = records.slice(firstSettled + 1);
    const steered = mapAll(rest);
    // Pi's user messages (the prompt and the steer) are not mapped: one text item per assistant
    // message, nothing else.
    const assistantMessages = rest.filter(
      (record) =>
        record.type === "message_start" &&
        (record.message as { role?: unknown } | undefined)?.role === "assistant",
    ).length;
    const textItems = steered.events.filter(
      (event) => event.type === "item.started" && event.payload.itemType === "assistant_message",
    ).length;
    expect(assistantMessages).toBe(3);
    expect(textItems).toBe(3);
    expect(steered.mapper.lastStop()?.stopReason).toBe("stop");
  });

  it("closes open blocks and running tools when a run ends early", () => {
    const mapper = makeMapper();
    const turnId = TurnId.make("turn-2");
    mapper.map({ type: "message_start", message: { role: "assistant" } }, turnId);
    mapper.map(
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "par" },
      },
      turnId,
    );
    mapper.map(
      { type: "tool_execution_start", toolCallId: "t1", toolName: "mcp_search", args: {} },
      turnId,
    );
    expect(mapper.closeOpenItems(turnId).map(summary)).toEqual([
      "item.completed assistant_message pi:rt:m1:c0",
      "item.completed dynamic_tool_call t1",
    ]);
    expect(mapper.closeOpenItems(turnId)).toEqual([]);
  });

  it("reports a compaction from its start to its result under one id", () => {
    const { events } = mapAll([
      { type: "compaction_start", reason: "threshold" },
      {
        type: "compaction_end",
        reason: "threshold",
        aborted: false,
        willRetry: false,
        result: {
          summary: "## Goal\nShip it",
          firstKeptEntryId: "e9",
          tokensBefore: 28_000,
          estimatedTokensAfter: 4_000,
        },
      },
      { type: "compaction_end", reason: "manual", aborted: false, willRetry: false },
    ]);
    expect(events.map((event) => event.payload)).toEqual([
      { state: "compacting", compaction: { id: "pi:rt:compaction1", trigger: "auto" } },
      {
        state: "compacted",
        compaction: {
          id: "pi:rt:compaction1",
          trigger: "auto",
          tokensBefore: 28_000,
          tokensAfter: 4_000,
          durationMs: 0,
          summary: "## Goal\nShip it",
        },
        detail: { reason: "threshold" },
      },
      {
        state: "compacted",
        compaction: { id: "pi:rt:compaction2", trigger: "manual" },
        detail: { reason: "manual" },
      },
    ]);
  });

  it("says a compaction failed when it was aborted, failed, or its run ended", () => {
    const start = { type: "compaction_start", reason: "manual" };
    const states = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
      events.map((event) =>
        event.type === "thread.state.changed" ? event.payload.state : event.type,
      );
    const aborted = mapAll([start, { type: "compaction_end", reason: "manual", aborted: true }]);
    expect(states(aborted.events)).toEqual(["compacting", "compaction-failed"]);
    const failed = mapAll([
      start,
      { type: "compaction_end", reason: "manual", aborted: false, errorMessage: "No model" },
    ]);
    expect(states(failed.events)).toEqual(["compacting", "compaction-failed", "runtime.warning"]);
    const ended = mapAll([start]);
    expect(states(ended.mapper.closeOpenItems(TurnId.make("turn-1")))).toEqual([
      "compaction-failed",
    ]);
    expect(ended.mapper.closeOpenItems(TurnId.make("turn-1"))).toEqual([]);
  });

  it("maps compaction, retries and extension errors", () => {
    const { events } = mapAll([
      { type: "compaction_end", reason: "threshold", aborted: false, willRetry: false },
      {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "overloaded",
      },
      { type: "auto_retry_end", success: false, attempt: 3, finalError: "still overloaded" },
      { type: "extension_error", extensionPath: "/x/ext.ts", event: "tool_call", error: "boom" },
      { type: "queue_update", steering: [], followUp: [] },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "thread.state.changed",
      "runtime.notice",
      "runtime.warning",
      "runtime.warning",
    ]);
    expect(events[1]?.type === "runtime.notice" && events[1].payload).toEqual({
      message: "Retrying the request (attempt 1 of 3).",
      detail: "overloaded",
    });
  });
});

describe("piUsageSnapshot", () => {
  it("counts cache reads and writes as input, as Ryco's usage does", () => {
    expect(
      piUsageSnapshot(
        { input: 100, output: 20, cacheRead: 400, cacheWrite: 50, reasoning: 5, totalTokens: 570 },
        200_000,
      ),
    ).toMatchObject({
      usedTokens: 570,
      maxTokens: 200_000,
      lastInputTokens: 550,
      lastCachedInputTokens: 400,
      lastOutputTokens: 20,
      lastReasoningOutputTokens: 5,
      processedUsage: { inputTokens: 550, cacheWriteInputTokens: 50, totalTokens: 570 },
    });
  });

  it("reports nothing for an empty or missing usage", () => {
    expect(piUsageSnapshot({ input: 0, output: 0 }, undefined)).toBeUndefined();
    expect(piUsageSnapshot(undefined, undefined)).toBeUndefined();
  });
});
