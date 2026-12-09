import { describe, expect, it } from "vitest";

import { ProviderInstanceId } from "@ryco/contracts";

import { PI_APPROVAL_MARKER } from "./piExtension.ts";
import {
  parsePiExtensionUiRequest,
  piApprovalResponse,
  piQuestionResponse,
} from "./piExtensionUi.ts";
import { encodePiRecord, makePiJsonlFramer, parsePiRecord } from "./piJsonl.ts";
import {
  piModelsFromCatalog,
  piModelThinkingLevels,
  piThinkingLevelFromSelection,
  resolvePiModelSlug,
} from "./piModels.ts";
import {
  makePiResumeCursor,
  parsePiResumeCursor,
  piFirstNewEntry,
  piForkMessageEntryIds,
  PI_RESUME_MAX_TURNS,
  piRollbackEntry,
  piSessionArgs,
} from "./piSession.ts";

describe("Pi JSONL framing", () => {
  it("splits on LF only, keeps U+2028 inside records and strips a CR", () => {
    const framer = makePiJsonlFramer();
    const record = { type: "message_update", text: "a b c" };
    const encoded = encodePiRecord(record);
    const first = framer.push(encoded.slice(0, 10));
    const second = framer.push(`${encoded.slice(10)}{"type":"x"}\r\n\n`);
    expect(first.lines).toEqual([]);
    expect(second.lines.map(parsePiRecord)).toEqual([record, { type: "x" }]);
  });

  it("drops an oversized record and keeps the next one", () => {
    const framer = makePiJsonlFramer(16);
    const chunk = framer.push(`{"type":"${"x".repeat(40)}"}\n{"type":"ok"}\n`);
    expect(chunk.droppedLengths).toEqual([51]);
    expect(chunk.lines).toEqual(['{"type":"ok"}']);
  });

  it("returns an unterminated last record on flush", () => {
    const framer = makePiJsonlFramer();
    expect(framer.push('{"type":"end"}').lines).toEqual([]);
    expect(framer.flush().lines).toEqual(['{"type":"end"}']);
  });

  it("ignores lines that are not JSON objects", () => {
    expect(parsePiRecord("[1,2]")).toBeUndefined();
    expect(parsePiRecord("not json")).toBeUndefined();
  });
});

describe("Pi models", () => {
  const catalog = {
    models: [
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        provider: "anthropic",
        reasoning: true,
        contextWindow: 1_000_000,
        thinkingLevelMap: { minimal: null, xhigh: "xhigh", max: "max" },
      },
      { id: "meta/llama-4", provider: "open/router", reasoning: false },
      { id: "dall-e", provider: "openai", type: "image" },
      { id: "claude-opus-5-5", provider: "anthropic" },
    ],
  };

  it("lists chat models as provider/id slugs with their thinking levels", () => {
    const models = piModelsFromCatalog(catalog);
    expect(models.map((model) => model.slug)).toEqual([
      "anthropic/claude-opus-5-5",
      "open/router/meta/llama-4",
    ]);
    expect(models[0]?.maxContextTokens).toBe(1_000_000);
    expect(models[0]?.subProvider).toBe("anthropic");
    const thinking = models[0]?.capabilities?.optionDescriptors?.[0];
    expect(thinking?.type === "select" && thinking.options.map((option) => option.id)).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(models[1]?.capabilities?.optionDescriptors).toEqual([]);
  });

  it("offers no thinking levels for a model without reasoning", () => {
    expect(piModelThinkingLevels({ reasoning: false })).toEqual([]);
  });

  it("splits a slug through the reported pairs before the first slash", () => {
    const reported = [{ provider: "open/router", modelId: "meta/llama-4" }];
    expect(resolvePiModelSlug("open/router/meta/llama-4", reported)).toEqual(reported[0]);
    expect(resolvePiModelSlug("anthropic/claude-x")).toEqual({
      provider: "anthropic",
      modelId: "claude-x",
    });
    expect(resolvePiModelSlug("default")).toBeUndefined();
    expect(resolvePiModelSlug("no-provider")).toBeUndefined();
  });

  it("reads the thinking level of a selection", () => {
    const instanceId = ProviderInstanceId.make("pi");
    expect(
      piThinkingLevelFromSelection({
        instanceId,
        model: "anthropic/claude-x",
        options: [{ id: "thinking", value: "high" }],
      }),
    ).toBe("high");
    expect(
      piThinkingLevelFromSelection({
        instanceId,
        model: "anthropic/claude-x",
        options: [{ id: "thinking", value: "turbo" }],
      }),
    ).toBeUndefined();
  });
});

describe("Pi session cursor", () => {
  it("round-trips and caps the turns it keeps", () => {
    const turns = Array.from(
      { length: PI_RESUME_MAX_TURNS + 5 },
      (_, index) => [`t${index}`, `e${index}`] as const,
    );
    const cursor = makePiResumeCursor({ sessionFile: "/s/a.jsonl", sessionId: "abc", turns });
    expect(cursor.turns.length).toBe(PI_RESUME_MAX_TURNS);
    expect(cursor.turns[0]).toEqual(["t5", "e5"]);
    expect(parsePiResumeCursor(JSON.parse(JSON.stringify(cursor)))).toEqual(cursor);
  });

  it("rejects other versions and cursors without a session file", () => {
    expect(parsePiResumeCursor({ schemaVersion: 2, sessionFile: "/s" })).toBeUndefined();
    expect(parsePiResumeCursor({ schemaVersion: 1, sessionFile: " " })).toBeUndefined();
    expect(
      parsePiResumeCursor({ schemaVersion: 1, sessionFile: "/s", turns: [["t1"], ["t2", "e2"]] }),
    ).toEqual({ schemaVersion: 1, sessionFile: "/s", turns: [["t2", "e2"]] });
  });

  it("forks at the earliest dropped turn with a known entry", () => {
    const turns = [
      ["t1", "e1"],
      ["t2", "e2"],
      ["t4", "e4"],
    ] as const;
    expect(piRollbackEntry({ turns }, ["t3", "t4"])).toEqual({
      entryId: "e4",
      keptTurns: [
        ["t1", "e1"],
        ["t2", "e2"],
      ],
    });
    expect(piRollbackEntry({ turns }, ["t5"])).toBeUndefined();
  });

  it("finds a turn's first new user entry from get_fork_messages", () => {
    const before = piForkMessageEntryIds({ messages: [{ entryId: "a", text: "x" }] });
    const after = piForkMessageEntryIds({
      messages: [
        { entryId: "a", text: "x" },
        { entryId: "b", text: "y" },
        { entryId: "c", text: "steered" },
      ],
    });
    expect(piFirstNewEntry(before, after)).toBe("b");
    expect(piFirstNewEntry(after, after)).toBeUndefined();
  });

  it("passes the extension, session file and system prompt to pi", () => {
    expect(
      piSessionArgs({
        extensionPath: "/ext.mjs",
        sessionFile: "/s/a.jsonl",
        appendSystemPrompt: "Be brief.",
      }),
    ).toEqual([
      "--mode",
      "rpc",
      "--extension",
      "/ext.mjs",
      "--session",
      "/s/a.jsonl",
      "--append-system-prompt",
      "Be brief.",
    ]);
  });
});

describe("Pi extension UI", () => {
  const approvalMessage = JSON.stringify({
    marker: PI_APPROVAL_MARKER,
    toolName: "bash",
    toolCallId: "call_1",
    input: '{"command":"ls"}',
  });

  it("recognizes Ryco's approval dialogs by their marker", () => {
    expect(
      parsePiExtensionUiRequest({
        type: "extension_ui_request",
        id: "u1",
        method: "confirm",
        title: "Allow bash?",
        message: approvalMessage,
      }),
    ).toEqual({
      _tag: "approval",
      id: "u1",
      approval: { toolName: "bash", toolCallId: "call_1", input: '{"command":"ls"}' },
    });
    expect(piApprovalResponse("u1", false)).toEqual({
      type: "extension_ui_response",
      id: "u1",
      confirmed: false,
    });
  });

  it("asks other confirms as a yes/no question", () => {
    const request = parsePiExtensionUiRequest({
      type: "extension_ui_request",
      id: "u2",
      method: "confirm",
      title: "Delete the branch?",
      message: "It has unpushed commits.",
    });
    expect(request?._tag).toBe("question");
    if (request?._tag !== "question") return;
    expect(request.question.question).toBe("Delete the branch?\n\nIt has unpushed commits.");
    expect(piQuestionResponse(request, { answer: "Yes" })).toEqual({
      type: "extension_ui_response",
      id: "u2",
      confirmed: true,
    });
    expect(piQuestionResponse(request, {})).toEqual({
      type: "extension_ui_response",
      id: "u2",
      cancelled: true,
    });
  });

  it("answers select with an offered option only, and input with any text", () => {
    const select = parsePiExtensionUiRequest({
      type: "extension_ui_request",
      id: "u3",
      method: "select",
      title: "Pick",
      options: ["red", "blue", "red"],
    });
    if (select?._tag !== "question") throw new Error("expected a question");
    expect(select.options).toEqual(["red", "blue"]);
    expect(piQuestionResponse(select, { answer: ["blue"] })).toMatchObject({ value: "blue" });
    expect(piQuestionResponse(select, { answer: "green" })).toMatchObject({ cancelled: true });

    const input = parsePiExtensionUiRequest({
      type: "extension_ui_request",
      id: "u4",
      method: "input",
      title: "Name?",
      placeholder: "a name",
    });
    if (input?._tag !== "question") throw new Error("expected a question");
    expect(input.question.options).toEqual([]);
    expect(piQuestionResponse(input, { answer: "Ada" })).toMatchObject({ value: "Ada" });
  });

  it("shows notifications and ignores display-only requests", () => {
    expect(
      parsePiExtensionUiRequest({
        type: "extension_ui_request",
        id: "u5",
        method: "notify",
        message: "Saved",
        notifyType: "info",
      }),
    ).toEqual({ _tag: "notice", level: "info", message: "Saved" });
    expect(
      parsePiExtensionUiRequest({ type: "extension_ui_request", id: "u6", method: "setStatus" }),
    ).toEqual({ _tag: "ignored" });
  });
});
