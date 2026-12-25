import { describe, expect, it } from "vite-plus/test";

import {
  blocksGoal,
  composerBlock,
  composerButtons,
  composerDelivery,
  composerNotices,
  composerStorageProblem,
  type ComposerGateInput,
} from "./composerGate.ts";

const OPEN: ComposerGateInput = {
  phase: "ready",
  readOnly: false,
  unavailable: null,
  filesArriving: null,
  reverting: false,
  adding: [],
  attachments: null,
  hasModel: true,
  handoffAllowed: true,
};
const reason = (input: Partial<ComposerGateInput>) =>
  composerBlock({ ...OPEN, ...input })?.reason ?? null;

describe("why nothing can be sent", () => {
  it("names each reason", () => {
    expect(reason({})).toBeNull();
    expect(reason({ phase: "missing" })).toBe("missing");
    expect(reason({ phase: "loading" })).toBe("loading");
    expect(reason({ readOnly: true })).toBe("read-only");
    expect(reason({ unavailable: "Access was removed." })).toBe("unavailable");
    expect(reason({ filesArriving: "Files are on their way." })).toBe("files-arriving");
    expect(reason({ reverting: true })).toBe("reverting");
    expect(reason({ adding: ["a.txt"], attachments: "Uploading." })).toBe("adding");
    expect(reason({ attachments: "Uploading." })).toBe("attachments");
    expect(reason({ start: { reason: "incomplete", message: "Choose a project first." } })).toBe(
      "incomplete",
    );
    expect(reason({ hasModel: false })).toBe("no-model");
    expect(reason({ handoffAllowed: false })).toBe("handoff");
  });

  it("says what no waiting will change before what will pass", () => {
    expect(reason({ readOnly: true, reverting: true, attachments: "Uploading." })).toBe(
      "read-only",
    );
  });

  it("lets a goal through where only the turn's own content is held", () => {
    const blocked = (input: Partial<ComposerGateInput>) =>
      blocksGoal(composerBlock({ ...OPEN, ...input }));
    expect(blocked({})).toBe(false);
    expect(blocked({ adding: ["a.txt"] })).toBe(false);
    expect(blocked({ attachments: "Uploading." })).toBe(false);
    expect(blocked({ handoffAllowed: false })).toBe(false);
    expect(blocked({ readOnly: true })).toBe(true);
  });
});

describe("the round button", () => {
  const idle = {
    running: false,
    canStop: false,
    stopping: false,
    redirects: false,
    block: null,
    sending: false,
  };
  const working = { ...idle, running: true, canStop: true };
  const on = (kind: string) => ({ kind, enabled: true });
  const off = (kind: string) => ({ kind, enabled: false });

  it("sends, queues, steers or stops", () => {
    expect(composerButtons(idle)).toEqual({
      empty: off("send"),
      message: on("send"),
      goal: on("send"),
    });
    expect(composerButtons(working)).toMatchObject({ empty: on("stop"), message: on("queue") });
    expect(composerButtons({ ...working, redirects: true }).message).toEqual(on("steer"));
  });

  it("rests while there is nothing to do, or something is in the way", () => {
    expect(composerButtons({ ...working, stopping: true }).empty).toEqual(off("stop"));
    expect(composerButtons({ ...idle, sending: true })).toMatchObject({
      message: off("send"),
      goal: off("send"),
    });
    const block = composerBlock({ ...OPEN, hasModel: false });
    expect(composerButtons({ ...idle, block })).toMatchObject({
      message: off("send"),
      goal: on("send"),
    });
  });
});

describe("the lines over the composer", () => {
  const notices = (input: Partial<ComposerGateInput>, error: string | null = null) =>
    composerNotices({
      storage: null,
      block: composerBlock({ ...OPEN, ...input }),
      delivery: { note: null },
      error,
    });

  it("says what is in the way, or what went wrong instead", () => {
    expect(notices({})).toEqual([]);
    expect(notices({ unavailable: "Access was removed." })).toEqual([
      { kind: "blocked", text: "Access was removed." },
    ]);
    expect(notices({ unavailable: "Access was removed." }, "Not sent.")).toEqual([
      { kind: "error", text: "Not sent." },
    ]);
    const kept = { block: null, delivery: { note: "Kept." }, error: null };
    expect(composerNotices({ ...kept, storage: null })).toEqual([{ kind: "note", text: "Kept." }]);
  });

  it("says what the phone cannot read first, whatever else there is to say", () => {
    const block = composerBlock({ ...OPEN, readOnly: true });
    const delivery = { note: "Kept." };
    const kinds = (error: string | null) =>
      composerNotices({ storage: "Unreadable.", block, delivery, error }).map(({ kind }) => kind);
    expect(kinds(null)).toEqual(["storage", "note", "blocked"]);
    expect(kinds("Not sent.")).toEqual(["storage", "note", "error"]);
  });

  it("only notes what passes by itself, and leaves the rest to the conversation", () => {
    expect(notices({ adding: ["a.txt"] })).toEqual([{ kind: "note", text: "Adding 'a.txt'…" }]);
    expect(notices({ phase: "loading" })).toEqual([]);
    expect(notices({ phase: "missing" })).toEqual([]);
    const start = (reason: "settings" | "incomplete" | "no-machine") =>
      notices({ start: { reason, message: reason } });
    expect(start("settings")).toEqual([]);
    expect(start("incomplete")).toEqual([{ kind: "note", text: "incomplete" }]);
    expect(start("no-machine")).toEqual([{ kind: "blocked", text: "no-machine" }]);
  });
});

describe("what this phone cannot read of earlier launches", () => {
  it("names what is missing, and nothing while all of it is there", () => {
    const problem = (drafts: boolean, messages: boolean) =>
      composerStorageProblem({ drafts, messages });
    expect(problem(false, false)).toBeNull();
    expect(problem(true, false)).toMatch(/^Your drafts on this iPhone/u);
    expect(problem(false, true)).toMatch(/^Your waiting messages on/u);
    expect(problem(true, true)).toMatch(/^Your drafts and waiting messages on/u);
  });
});

describe("what becomes of a message", () => {
  const at = { socketConnected: true, connected: true, waits: false, machine: "Studio" };

  it("goes out, waits for the turn, or waits for the machine and says so", () => {
    expect(composerDelivery(at)).toEqual({ route: "now", note: null });
    expect(composerDelivery({ ...at, waits: true })).toEqual({ route: "queue", note: null });
    const catchingUp = composerDelivery({ ...at, connected: false });
    expect(catchingUp.route).toBe("later");
    expect(catchingUp.note).toContain("Catching up with Studio");
    const away = composerDelivery({ ...at, socketConnected: false, connected: false });
    expect(away.route).toBe("later");
    expect(away.note).toContain("Not connected");
  });
});
