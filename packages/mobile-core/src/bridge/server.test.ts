import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../test/support/eventually.ts";
import { createBridgeClient } from "../../test/support/fakeHost.ts";
import { command, defineFeature, Empty, list, topic } from "./define.ts";
import { CommandFailure, implementFeature, type CommandContext } from "./implement.ts";
import { createBridgeServer } from "./server.ts";

const contract = defineFeature("notes", {
  topics: {
    all: topic({
      params: Schema.Struct({ limit: Schema.Int }),
      state: Schema.Struct({ total: Schema.Int }),
      lists: {
        rows: list(Schema.Struct({ id: Schema.String, text: Schema.String }), {
          appendable: ["text"],
        }),
      },
    }),
  },
  commands: {
    add: command({
      payload: Schema.Struct({
        id: Schema.String,
        tags: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      }),
      result: Schema.Struct({ total: Schema.Int }),
      errors: ["full"],
    }),
    wait: command({ payload: Empty, result: Empty }),
  },
});

/** Content nobody may find in a log. */
const PRIVATE = "a private message";

function setup() {
  const frames: Array<() => void> = [];
  const logError = vi.fn();
  const stop = vi.fn();
  const listeners = new Set<() => void>();
  let rows: ReadonlyArray<{ readonly id: string; readonly text: string }> = [];
  let waiting: CommandContext["signal"] | null = null;
  const setRows = (next: typeof rows) => {
    rows = next;
    for (const listener of listeners) listener();
  };
  let broken: "open" | "read" | null = null;
  const client = createBridgeClient();
  const server = createBridgeServer({
    features: [
      implementFeature(contract, {
        topics: {
          all: ({ limit }) => ({
            read: () => {
              if (broken === "read") throw new Error("secret detail");
              return { state: { total: rows.length }, lists: { rows: rows.slice(0, limit) } };
            },
            subscribe: (listener) => {
              if (broken === "open") throw new CommandFailure("offline", "Not connected.");
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
                stop();
              };
            },
          }),
        },
        commands: {
          add: ({ id }) => {
            if (id === "bug") throw new Error("secret detail");
            if (id === "schema-bug") Schema.decodeUnknownSync(Schema.Int)(PRIVATE);
            if (rows.length === 2) throw new CommandFailure("full", "No room.");
            setRows([...rows, { id, text: "" }]);
            return { total: rows.length };
          },
          wait: (_payload, { signal }) => {
            waiting = signal;
            return new Promise(() => undefined);
          },
        },
      }),
    ],
    send: client.send,
    scheduleFrame: (callback) => frames.push(callback),
    onSignal: vi.fn(),
    onServiceReply: vi.fn(),
    epoch: "one",
    contracts: { notes: "abc" },
    logError,
    validateOutput: true,
  });
  client.connect(server.receive);
  return {
    client,
    server,
    frame: () => {
      for (const callback of frames.splice(0)) callback();
    },
    logError,
    setBroken: (next: typeof broken) => {
      broken = next;
    },
    setRows,
    stop,
    waiting: () => waiting,
  };
}

let bridge: ReturnType<typeof setup>;
beforeEach(() => {
  bridge = setup();
});
afterEach(() => bridge.server.dispose());

describe("subscriptions", () => {
  it("answers with a snapshot, then one delta per frame", () => {
    bridge.setRows([{ id: "a", text: "He" }]);
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    expect(bridge.client.find("snapshot", id)).toEqual({
      seq: 0,
      state: { total: 1 },
      lists: { rows: [{ id: "a", text: "He" }] },
    });
    bridge.setRows([{ id: "a", text: "Hel" }]);
    bridge.setRows([{ id: "a", text: "Hello" }]);
    bridge.frame();
    expect(bridge.client.received.at(-1)).toEqual({
      kind: "delta",
      id,
      body: { seq: 1, lists: { rows: { append: [{ id: "a", field: "text", text: "llo" }] } } },
    });
  });

  it("says nothing when a change does not reach the subscription", () => {
    const id = bridge.client.subscribe("notes.all", { limit: 0 });
    bridge.setRows([]);
    bridge.frame();
    expect(bridge.client.received.filter((message) => message.id === id)).toHaveLength(1);
  });

  it("answers a resync with the current value and numbers on from there", () => {
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    bridge.setRows([{ id: "a", text: "" }]);
    // The frame has not run: the snapshot already holds the row and the frame adds nothing.
    bridge.client.post({ type: "resync", id });
    expect(bridge.client.value(id)).toMatchObject({ seq: 1, lists: { rows: [{ id: "a" }] } });
    bridge.frame();
    expect(bridge.client.value(id).seq).toBe(1);
    bridge.setRows([]);
    bridge.frame();
    expect(bridge.client.value(id)).toMatchObject({ seq: 2, lists: { rows: [] } });
  });

  it("stops the source once and sends nothing after an unsubscribe", () => {
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    bridge.setRows([{ id: "a", text: "" }]);
    bridge.client.post({ type: "unsubscribe", id });
    bridge.client.post({ type: "unsubscribe", id });
    bridge.frame();
    expect(bridge.stop).toHaveBeenCalledTimes(1);
    expect(bridge.client.received).toHaveLength(1);
  });

  it("fails an unknown topic, bad parameters and a value outside the contract", () => {
    const unknown = bridge.client.subscribe("notes.some", {});
    const unreadable = bridge.client.subscribe("notes.all", { limit: "ten" });
    for (const id of [unknown, unreadable]) {
      expect(bridge.client.find("failed", id)?.error.code).toBe("invalid-request");
      bridge.client.post({ type: "resync", id });
      expect(bridge.client.received.at(-1)).toMatchObject({ kind: "failed", id });
    }
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    bridge.setRows([
      { id: "a", text: "" },
      { id: "a", text: "" },
    ]);
    bridge.frame();
    expect(bridge.client.find("failed", id)?.error.code).toBe("internal");
    // Fixed, and shown again.
    bridge.setRows([{ id: "a", text: "" }]);
    bridge.frame();
    expect(bridge.client.value(id)).toMatchObject({ seq: 1, lists: { rows: [{ id: "a" }] } });
    expect(bridge.stop).not.toHaveBeenCalled();
  });

  const kinds = (id: number) =>
    bridge.client.received.filter((message) => message.id === id).map(({ kind }) => kind);

  it("reports a failed read once and shows the next value that can be read", () => {
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    bridge.setBroken("read");
    for (const text of ["1", "2", "3"]) {
      bridge.setRows([{ id: "a", text }]);
      bridge.frame();
    }
    expect(kinds(id)).toEqual(["snapshot", "failed"]);
    expect(bridge.client.find("failed", id)?.error.message).not.toContain("secret");
    expect(bridge.logError).toHaveBeenCalledTimes(1);
    bridge.setBroken(null);
    bridge.setRows([{ id: "a", text: "4" }]);
    bridge.frame();
    expect(kinds(id)).toEqual(["snapshot", "failed", "snapshot"]);
    expect(bridge.client.value(id)).toMatchObject({ seq: 1, lists: { rows: [{ text: "4" }] } });
    bridge.setRows([{ id: "a", text: "45" }]);
    bridge.frame();
    expect(bridge.client.received.at(-1)?.body).toMatchObject({ seq: 2 });
  });

  it("answers every retry, also for a source that could not be opened", () => {
    bridge.setBroken("open");
    const id = bridge.client.subscribe("notes.all", { limit: 10 });
    bridge.client.post({ type: "resync", id });
    expect(kinds(id)).toEqual(["failed", "failed"]);
    expect(bridge.client.find("failed", id)?.error).toEqual({
      code: "offline",
      message: "Not connected.",
    });
    bridge.setBroken("read");
    bridge.client.post({ type: "resync", id });
    bridge.setBroken(null);
    bridge.client.post({ type: "resync", id });
    expect(kinds(id)).toEqual(["failed", "failed", "failed", "snapshot"]);
    // Opened once, although it was tried again after it had opened.
    bridge.setRows([{ id: "a", text: "" }]);
    bridge.frame();
    expect(kinds(id).at(-1)).toBe("delta");
    bridge.client.post({ type: "unsubscribe", id });
    expect(bridge.stop).toHaveBeenCalledTimes(1);
  });
});

describe("commands", () => {
  it("answers a result, a declared failure and a hidden bug", async () => {
    await expect(bridge.client.run("notes.add", { id: "a" })).resolves.toEqual({
      value: { total: 1 },
    });
    await bridge.client.run("notes.add", { id: "b" });
    await expect(bridge.client.run("notes.add", { id: "c" })).resolves.toEqual({
      error: { code: "full", message: "No room." },
    });
    const { error } = await bridge.client.run("notes.add", { id: "bug" });
    expect(error?.code).toBe("internal");
    expect(error?.message).not.toContain("secret");
    expect(bridge.logError).toHaveBeenCalledTimes(1);
  });

  it("answers a cancel at once and aborts the handler", () => {
    bridge.client.post({ type: "command", id: 90, name: "notes.wait", payload: {} });
    bridge.client.post({ type: "cancel", id: 90 });
    expect(bridge.client.find("error", 90)?.error.code).toBe("cancelled");
    expect(bridge.waiting()?.aborted).toBe(true);
  });

  it("refuses unknown commands and unreadable payloads", async () => {
    expect((await bridge.client.run("notes.drop", {})).error?.code).toBe("invalid-request");
    expect((await bridge.client.run("notes.add", {})).error?.code).toBe("invalid-request");
  });
});

describe("the log", () => {
  const written = (value: unknown): string =>
    value instanceof Error
      ? `${value.stack}${value.cause === undefined ? "" : written(value.cause)}`
      : String(value);
  const logged = () => bridge.logError.mock.calls.flat().map(written).join("\n");

  it.each([
    ["a payload", { type: "command", id: 90, name: "notes.add", payload: { id: [PRIVATE] } }, "id"],
    [
      "parameters",
      { type: "subscribe", id: 90, topic: "notes.all", params: { limit: PRIVATE } },
      "limit",
    ],
    [
      "a record in a payload",
      { type: "command", id: 90, name: "notes.add", payload: { id: "a", tags: { [PRIVATE]: 1 } } },
      "tags",
    ],
    ["a message", { type: "command", id: PRIVATE, name: "notes.add", payload: PRIVATE }, "id"],
    [
      "a handler's value",
      { type: "command", id: 90, name: "notes.add", payload: { id: "schema-bug" } },
      "Int|Number",
    ],
  ])("names the field of %s it cannot read and never its value", async (_what, message, field) => {
    bridge.client.post(message);
    await eventually(() => expect(bridge.logError).toHaveBeenCalledTimes(1));
    expect(logged()).toMatch(new RegExp(field, "u"));
    expect(logged()).not.toContain(PRIVATE);
    expect(JSON.stringify(bridge.client.received)).not.toContain(PRIVATE);
  });

  it("does not quote a message that is not JSON", () => {
    bridge.server.receive(`{"payload":"${PRIVATE}`);
    expect(bridge.logError).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(PRIVATE);
  });
});

it("announces the protocol, its epoch and its contracts first", () => {
  bridge.server.start();
  expect(bridge.client.received).toEqual([
    { kind: "ready", id: 0, body: { protocol: 1, epoch: "one", contracts: { notes: "abc" } } },
  ]);
});
