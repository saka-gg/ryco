import { ThreadId } from "@ryco/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { OrchestrationCommandInvariantError } from "./Errors.ts";
import {
  applyGeneratedThreadTitle,
  buildThreadTitleConversation,
  canReplaceThreadTitle,
  TITLE_CONTEXT_MESSAGE_CHARS,
} from "./threadTitleGeneration.ts";

describe("buildThreadTitleConversation", () => {
  it("is null without a message that has text", () => {
    expect(buildThreadTitleConversation([])).toBeNull();
    expect(buildThreadTitleConversation(["  ", ""])).toBeNull();
  });

  it("reads a single message like a first turn", () => {
    expect(buildThreadTitleConversation(["  Fix login  "])).toEqual({
      message: "Fix login",
      conversation: false,
    });
  });

  it("keeps the first message and the latest three, oldest first, on one line each", () => {
    const result = buildThreadTitleConversation([
      "Fix login",
      "second",
      "third",
      "fourth\n  with a break",
      "fifth",
    ]);
    expect(result).toEqual({
      message: [
        "First message:",
        "Fix login",
        "",
        "Latest messages, oldest first (3):",
        "- third",
        "- fourth with a break",
        "- fifth",
      ].join("\n"),
      conversation: true,
    });
  });

  it("cuts each message to the context limit", () => {
    const long = "x".repeat(TITLE_CONTEXT_MESSAGE_CHARS + 50);
    const result = buildThreadTitleConversation([long]);
    expect(result?.message).toHaveLength(TITLE_CONTEXT_MESSAGE_CHARS);
  });
});

describe("canReplaceThreadTitle", () => {
  it("replaces only the default title or the client's provisional one", () => {
    expect(canReplaceThreadTitle("New thread")).toBe(true);
    expect(canReplaceThreadTitle("Fix login", "Fix login")).toBe(true);
    expect(canReplaceThreadTitle("Renamed", "Fix login")).toBe(false);
    expect(canReplaceThreadTitle("Renamed")).toBe(false);
  });
});

describe("applyGeneratedThreadTitle", () => {
  const threadId = ThreadId.make("thread-title-apply");

  it("writes the title guarded by the title it read", async () => {
    const dispatched: unknown[] = [];
    const applied = await Effect.runPromise(
      applyGeneratedThreadTitle(
        {
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1 };
            }),
        },
        { threadId, title: "Fix login redirect", expectedTitle: "New thread" },
      ),
    );
    expect(applied).toBe(true);
    expect(dispatched).toEqual([
      expect.objectContaining({
        type: "thread.meta.update",
        threadId,
        title: "Fix login redirect",
        expectedTitle: "New thread",
      }),
    ]);
  });

  it("reports a rename that got there first instead of failing", async () => {
    const renamed = new OrchestrationCommandInvariantError({
      commandType: "thread.meta.update",
      detail: "renamed",
      failedPrecondition: "expectedTitle",
    });
    const applied = await Effect.runPromise(
      applyGeneratedThreadTitle(
        { dispatch: () => Effect.fail(renamed) },
        { threadId, title: "Fix login redirect", expectedTitle: "New thread" },
      ),
    );
    expect(applied).toBe(false);
  });

  it("still fails on any other dispatch error", async () => {
    const other = new OrchestrationCommandInvariantError({
      commandType: "thread.meta.update",
      detail: "gone",
    });
    const exit = await Effect.runPromiseExit(
      applyGeneratedThreadTitle(
        { dispatch: () => Effect.fail(other) },
        { threadId, title: "Fix login redirect", expectedTitle: "New thread" },
      ),
    );
    expect(exit._tag).toBe("Failure");
  });
});
