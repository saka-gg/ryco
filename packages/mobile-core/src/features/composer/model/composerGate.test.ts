import { describe, expect, it } from "vite-plus/test";

import {
  blocksGoal,
  composerBlock,
  composerButtons,
  composerDelivery,
  composerStorageProblem,
  type ComposerGateInput,
} from "./composerGate.ts";

const OPEN: ComposerGateInput = {
  phase: "ready",
  readOnly: false,
  unavailable: null,
  filesArriving: null,
  reverting: false,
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
    expect(reason({ attachments: "Uploading." })).toBe("attachments");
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
    expect(blocked({ attachments: "Uploading." })).toBe(false);
    expect(blocked({ handoffAllowed: false })).toBe(false);
    expect(blocked({ readOnly: true })).toBe(true);
  });
});

describe("the round button", () => {
  it("sends, queues, steers or stops", () => {
    expect(composerButtons({ running: false, canStop: false, redirects: false })).toEqual({
      empty: "send",
      filled: "send",
    });
    expect(composerButtons({ running: true, canStop: true, redirects: false })).toEqual({
      empty: "stop",
      filled: "queue",
    });
    expect(composerButtons({ running: true, canStop: true, redirects: true }).filled).toBe("steer");
  });
});

describe("what this phone cannot read of earlier launches", () => {
  it("names what is missing, and nothing while all of it is there", () => {
    const problem = (drafts: boolean, messages: boolean) =>
      composerStorageProblem({ drafts, messages });
    expect(problem(false, false)).toBeNull();
    expect(problem(true, false)).toMatchObject({
      missing: "drafts",
      message: expect.stringMatching(/^Your drafts on this iPhone/u),
    });
    expect(problem(false, true)).toMatchObject({
      missing: "messages",
      message: expect.stringMatching(/^Your waiting messages on/u),
    });
    expect(problem(true, true)).toMatchObject({
      missing: "both",
      message: expect.stringMatching(/^Your drafts and waiting messages on/u),
    });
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
