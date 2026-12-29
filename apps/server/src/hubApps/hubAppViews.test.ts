import type { OrchestrationThreadShell } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadStatus } from "./hubAppViews.ts";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 27, 9, 0, seconds)).toISOString();
const nowMs = Date.parse(at(1));

type Shell = Pick<OrchestrationThreadShell, "latestUserMessageAt" | "archivedAt"> & {
  readonly session: { readonly status: string; readonly updatedAt: string } | null;
  readonly latestTurn: {
    readonly state: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  } | null;
};

/** What the status reads of a thread whose message came at second 0. */
const status = (thread: Partial<Shell>, now = nowMs) =>
  threadStatus(
    {
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      archivedAt: null,
      latestUserMessageAt: at(0),
      session: null,
      latestTurn: null,
      ...thread,
    } as unknown as OrchestrationThreadShell,
    now,
  ).status;

const session = (state: string, seconds = 0) => ({
  status: state,
  updatedAt: at(seconds),
  activeTurnId: null,
});

describe("threadStatus", () => {
  it("counts a message as work until a turn takes it up", () => {
    expect(status({})).toBe("working");
    // A session reports ready before its first turn begins.
    expect(status({ session: session("ready", 1) })).toBe("working");
    const earlier = { state: "completed", startedAt: at(-9), completedAt: at(-5) };
    expect(status({ session: session("ready", 1), latestTurn: earlier })).toBe("working");
  });

  it("is idle once the turn that took it up ended", () => {
    const turn = { state: "completed", startedAt: at(0), completedAt: at(1) };
    expect(status({ session: session("ready", 1), latestTurn: turn })).toBe("idle");
    // A message steered into a turn that already ran ends with it.
    expect(
      status({ session: session("ready", 1), latestTurn: { ...turn, startedAt: at(-9) } }),
    ).toBe("idle");
  });

  it("does not wait for a turn that cannot come", () => {
    expect(status({ session: session("error", 1) })).toBe("failed");
    expect(status({ session: session("stopped", 1) })).toBe("idle");
    expect(status({ session: session("interrupted", 1) })).toBe("idle");
    expect(status({ session: session("ready") }, Date.parse(at(121)))).toBe("idle");
    expect(status({ archivedAt: at(1) })).toBe("idle");
  });
});
