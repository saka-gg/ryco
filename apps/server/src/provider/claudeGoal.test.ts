import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadGoal } from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import {
  claudeCheckMatchesGoal,
  parseClaudeGoalReply,
  planClaudeGoalAlignment,
  readClaudeCommandNames,
  readClaudeGoalFrame,
  withClaudeGoalProgress,
} from "./claudeGoal.ts";

const frame = (value: Record<string, unknown>) => value as unknown as SDKMessage;

const goal = (overrides: Partial<ThreadGoal> = {}): ThreadGoal => ({
  objective: "tests pass",
  status: "active",
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
  ...overrides,
});

describe("parseClaudeGoalReply", () => {
  it("reads every reply of /goal", () => {
    expect(parseClaudeGoalReply("Goal set: tests pass")).toEqual({
      objective: "tests pass",
      checks: 0,
    });
    expect(parseClaudeGoalReply("Goal active: tests pass (not yet evaluated)")).toEqual({
      objective: "tests pass",
      checks: 0,
    });
    expect(
      parseClaudeGoalReply("Goal active: tests pass (12 turns)\nLast check: 2 still fail."),
    ).toEqual({ objective: "tests pass", checks: 12, lastCheck: "2 still fail." });
    expect(parseClaudeGoalReply("Goal active: a (b) c (1 turn)")).toEqual({
      objective: "a (b) c",
      checks: 1,
    });
    expect(parseClaudeGoalReply("No goal set. Usage: `/goal <condition>`")).toBeNull();
    expect(parseClaudeGoalReply("Goal cleared: tests pass")).toBeNull();
    expect(parseClaudeGoalReply("Goal condition is limited to 4000 characters")).toBeUndefined();
  });
});

describe("readClaudeGoalFrame", () => {
  it("recognizes /goal replies by their command or, without it, their synthetic text", () => {
    expect(
      readClaudeGoalFrame(
        frame({
          type: "assistant",
          parent_tool_use_id: null,
          local_command_run: { command: "goal", args: "" },
          message: { model: "<synthetic>", content: [{ type: "text", text: "No goal set" }] },
        }),
      ),
    ).toEqual({ kind: "reply", text: "No goal set", goal: null });
    expect(
      readClaudeGoalFrame(
        frame({
          type: "assistant",
          parent_tool_use_id: null,
          message: { model: "<synthetic>", content: [{ type: "text", text: "Goal set: x" }] },
        }),
      ),
    ).toMatchObject({ kind: "reply", goal: { objective: "x" } });
    // Claude's own words are never a reply, nor is a subagent's.
    expect(
      readClaudeGoalFrame(
        frame({
          type: "assistant",
          parent_tool_use_id: null,
          message: { model: "claude-opus-5-5", content: [{ type: "text", text: "Goal set: x" }] },
        }),
      ),
    ).toBeUndefined();
    expect(
      readClaudeGoalFrame(
        frame({
          type: "assistant",
          parent_tool_use_id: "tool-1",
          local_command_run: { command: "goal" },
          message: { model: "<synthetic>", content: [{ type: "text", text: "Goal set: x" }] },
        }),
      ),
    ).toBeUndefined();
  });

  it("reads a check's feedback, a dropped goal and the check cap", () => {
    const feedback = readClaudeGoalFrame(
      frame({
        type: "user",
        parent_tool_use_id: null,
        isSynthetic: true,
        message: {
          role: "user",
          content: [{ type: "text", text: "Stop hook feedback:\n[tests pass]: 2 still fail." }],
        },
      }),
    );
    expect(feedback).toEqual({ kind: "check", objective: "tests pass", reason: "2 still fail." });
    expect(
      readClaudeGoalFrame(
        frame({
          type: "system",
          subtype: "informational",
          content: "Goal cleared after an unrecoverable error (billing): …",
        }),
      ),
    ).toMatchObject({ kind: "dropped" });
    expect(
      readClaudeGoalFrame(
        frame({ type: "system", subtype: "notification", key: "stop-hook-block-cap", text: "" }),
      ),
    ).toEqual({ kind: "check-cap" });
    expect(
      readClaudeGoalFrame(frame({ type: "system", subtype: "notification", key: "other" })),
    ).toBeUndefined();
  });

  it("matches a check to a goal whose objective contains the separator", () => {
    const objective = "log says [ok]: done";
    const check = readClaudeGoalFrame(
      frame({
        type: "user",
        parent_tool_use_id: null,
        isSynthetic: true,
        message: { role: "user", content: `Stop hook feedback:\n[${objective}]: not yet` },
      }),
    );
    expect(check?.kind).toBe("check");
    if (check?.kind !== "check") return;
    expect(claudeCheckMatchesGoal(check, objective)).toEqual({ reason: "not yet" });
    expect(claudeCheckMatchesGoal(check, "another goal")).toBeUndefined();
  });
});

describe("planClaudeGoalAlignment", () => {
  const held = { objective: "tests pass", checks: 2 };

  it("sends nothing when Claude already holds the goal Ryco pursues", () => {
    expect(planClaudeGoalAlignment({ desired: goal(), native: held, goalTurn: true })).toEqual({
      kind: "none",
    });
    expect(planClaudeGoalAlignment({ desired: undefined, native: held, goalTurn: false })).toEqual({
      kind: "none",
    });
  });

  it("clears Claude's goal once Ryco stopped pursuing it", () => {
    for (const desired of [null, goal({ status: "paused" }), goal({ status: "complete" })]) {
      expect(planClaudeGoalAlignment({ desired, native: held, goalTurn: false })).toEqual({
        kind: "clear",
      });
    }
    expect(
      planClaudeGoalAlignment({
        desired: goal({ status: "paused" }),
        native: null,
        goalTurn: false,
      }),
    ).toEqual({ kind: "none" });
  });

  it("sets the goal as the goal turn's prompt, or after a person's message", () => {
    const desired = goal({ objective: "new goal" });
    expect(planClaudeGoalAlignment({ desired, native: held, goalTurn: true })).toEqual({
      kind: "set-as-prompt",
      objective: "new goal",
    });
    expect(planClaudeGoalAlignment({ desired, native: null, goalTurn: false })).toEqual({
      kind: "set-after-prompt",
      objective: "new goal",
    });
  });
});

describe("withClaudeGoalProgress", () => {
  it("carries Claude's checks for the same goal and drops delivery state", () => {
    const pending = goal({
      synchronization: { requestId: "r", state: "pending", action: "set" },
    });
    expect(
      withClaudeGoalProgress(pending, { objective: "tests pass", checks: 3, lastCheck: "no" }),
    ).toEqual({ ...goal(), checks: 3, lastCheck: "no" });
    expect(
      withClaudeGoalProgress(goal({ objective: "other" }), { objective: "tests pass", checks: 3 }),
    ).toEqual({ ...goal({ objective: "other" }), checks: 0 });
  });
});

describe("readClaudeCommandNames", () => {
  it("reads the names an initialize response lists", () => {
    expect(readClaudeCommandNames({ commands: [{ name: "goal" }, { name: 3 }] })).toEqual(["goal"]);
    expect(readClaudeCommandNames({})).toBeUndefined();
    expect(readClaudeCommandNames(null)).toBeUndefined();
  });
});
