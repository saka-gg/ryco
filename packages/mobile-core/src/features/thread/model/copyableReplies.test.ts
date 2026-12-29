import type { ChatMessage, Thread } from "@ryco/client-runtime/state/threads";
import { MessageId, TurnId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { copyableReplyIds } from "./copyableReplies.ts";

const message = (
  id: string,
  role: ChatMessage["role"],
  turn: string | null,
  text = id,
): ChatMessage => ({
  id: MessageId.make(id),
  role,
  text,
  turnId: turn === null ? null : TurnId.make(turn),
  createdAt: "2026-01-01T00:00:00.000Z",
  streaming: false,
});
const latest = (turnId: string, state: NonNullable<Thread["latestTurn"]>["state"]) =>
  ({ turnId: TurnId.make(turnId), state }) as Thread["latestTurn"];
const ids = (
  messages: ReadonlyArray<ChatMessage>,
  latestTurn: Thread["latestTurn"] = latest("t1", "completed"),
  session: Thread["session"] = null,
) => [...copyableReplyIds({ messages, latestTurn, session })];
const sessionOf = (status: NonNullable<Thread["session"]>["status"], activeTurnId?: string) =>
  ({ status, activeTurnId }) as Thread["session"];

const NOTES = [
  message("ask", "user", null),
  message("note-1", "assistant", "t1"),
  message("note-2", "assistant", "t1"),
  message("final", "assistant", "t1"),
];

describe("which replies show a copy button", () => {
  it("is the only reply of a turn, or the last of several", () => {
    expect(ids(NOTES)).toEqual(["final"]);
    expect(ids(NOTES.slice(0, 2))).toEqual(["note-1"]);
  });

  it("is none of a turn that still runs, however many replies arrive", () => {
    for (let count = 1; count <= NOTES.length; count += 1) {
      expect(ids(NOTES.slice(0, count), latest("t1", "running"))).toEqual([]);
    }
  });

  it("is none while the session works on the turn, which each finished reply marks completed", () => {
    const working = sessionOf("running", "t1");
    expect(ids(NOTES.slice(0, 2), latest("t1", "completed"), working)).toEqual([]);
    expect(ids(NOTES, latest("t1", "completed"), sessionOf("ready"))).toEqual(["final"]);
  });

  it("is the reply that was cut off when the machine's session is gone", () => {
    const cut = [...NOTES, { ...message("partial", "assistant", "t1"), streaming: true }];
    for (const status of ["closed", "error"] as const) {
      expect(ids(cut, latest("t1", "running"), sessionOf(status))).toEqual(["partial"]);
    }
    expect(ids(cut, latest("t1", "interrupted"), sessionOf("ready"))).toEqual(["partial"]);
  });

  it.each(["interrupted", "error"] as const)("is the last of a turn that ended %s", (state) => {
    expect(ids(NOTES, latest("t1", state))).toEqual(["final"]);
  });

  it("is the last one with text when the turn ends on an empty reply", () => {
    expect(ids([...NOTES, message("empty", "assistant", "t1", " \n")])).toEqual(["final"]);
  });

  it("stays on the turn before the one that runs, also with a follow-up already sent", () => {
    const next = [
      ...NOTES,
      message("follow-up", "user", null),
      message("note-3", "assistant", "t2"),
    ];
    expect(ids(next, latest("t2", "running"))).toEqual(["final"]);
    expect(ids(next, latest("t2", "completed"))).toEqual(["final", "note-3"]);
  });

  it("counts a turn that was steered in the middle as one", () => {
    const steered = [...NOTES, message("steer", "user", "t1"), message("after", "assistant", "t1")];
    expect(ids(steered, latest("t1", "running"))).toEqual([]);
    expect(ids(steered)).toEqual(["after"]);
  });

  it("takes what stands between two sent messages for a turn when the machine names none", () => {
    const old = [
      message("ask-1", "user", null),
      message("a", "assistant", null),
      message("b", "assistant", null),
      message("ask-2", "user", null),
      message("c", "assistant", null),
    ];
    expect(ids(old, null)).toEqual(["b", "c"]);
    expect(ids(old, latest("t9", "running"))).toEqual(["b"]);
    const steered = old.map((entry) =>
      entry.id === "ask-2" ? { ...entry, dispatchMode: "steer" as const } : entry,
    );
    expect(ids(steered, latest("t9", "running"))).toEqual([]);
    expect(ids(steered, null)).toEqual(["c"]);
  });
});
