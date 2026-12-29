import { TerminalEvent } from "@ryco/contracts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  activity,
  at,
  ENVIRONMENT,
  HERE,
  startThreadHost,
  THREAD,
} from "../../../test/support/threadHost.ts";
import { createFakeNotifications } from "../../../test/support/fakeNotifications.ts";
import type { terminalContract } from "./contract.ts";
import { terminalFeature } from "./feature.ts";
import { terminalHistoryMirrors } from "./model/terminalHistoryMirrors.ts";

const decodeEvent = Schema.decodeUnknownSync(TerminalEvent);
type Screen = (typeof terminalContract)["topics"]["screen"];

const snapshot = (fields: Record<string, unknown> = {}) => ({
  threadId: THREAD,
  terminalId: "default",
  cwd: "/work/ryco",
  worktreePath: null,
  status: "running",
  pid: 7,
  history: "$ ",
  exitCode: null,
  exitSignal: null,
  updatedAt: at(1),
  cursor: { generation: "g1", sequence: 5 },
  ...fields,
});

let host: ReturnType<typeof startThreadHost>;

beforeEach(() => {
  terminalHistoryMirrors.prune(() => false);
  host = startThreadHost(createFakeNotifications(), (core) => [terminalFeature(core)]);
  host.machine.terminal.open.mockImplementation(async (input) => snapshot(input));
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.restoreAllMocks();
});

const run = (command: string, payload: Record<string, unknown> = {}) =>
  host.bridge.run(`terminal.${command}`, payload);
const event = (fields: Record<string, unknown>) =>
  host.core.terminals.applyEvent(
    decodeEvent({ threadId: THREAD, terminalId: "default", createdAt: at(3), ...fields }),
    ENVIRONMENT,
  );
const print = (sequence: number, data: string) =>
  event({ type: "output", cursor: { generation: "g1", sequence }, data });

const handOff = (target: string) =>
  activity("action", "user-action.requested", {
    requestId: `user-action-${"e".repeat(32)}`,
    surface: "terminal",
    need: "sign-in",
    message: "Sign in.",
    target,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

function openScreen() {
  const id = host.bridge.subscribe("terminal.screen", HERE);
  const read = () => host.bridge.value<Screen>(id);
  const session = () => read().state.session;
  return {
    read,
    session,
    close: () => host.bridge.post({ type: "unsubscribe", id }),
    until: (check: () => void) => host.bridge.until(check),
    run: (command: string, payload: Record<string, unknown> = {}) =>
      run(command, { session: session(), ...payload }),
    output: () => read().lists.output.map(({ kind, data }) => [kind, data]),
    /** Reads what is there, as the emulators do. */
    async drain() {
      const last = read().lists.output.at(-1);
      if (last) await run("progress", { session: session(), number: last.number });
      await host.settle();
    },
  };
}

async function startedScreen() {
  const screen = openScreen();
  await screen.run("resize", { columns: 48, rows: 30 });
  await screen.run("start");
  await screen.until(() => expect(screen.output()).toEqual([["replace", "$ "]]));
  await screen.drain();
  await screen.until(() => expect(screen.read().state.writable).toBe(true));
  return screen;
}

describe("a chat's terminal", () => {
  it("starts only when asked to", async () => {
    const screen = openScreen();
    await screen.run("resize", { columns: 48, rows: 30 });
    await host.settle();
    expect(screen.read().state).toMatchObject({
      terminalId: null,
      placeholder: { start: "Start terminal" },
      writable: false,
    });
    expect(host.machine.terminal.open).not.toHaveBeenCalled();
  });

  it("shows its scrollback, then what it prints", async () => {
    const screen = await startedScreen();
    expect(screen.read().state).toMatchObject({
      terminalId: "default",
      placeholder: null,
      loading: null,
      notice: null,
    });
    print(6, "ls\r\n");
    await screen.until(() => expect(screen.output()).toEqual([["write", "ls\r\n"]]));
    print(7, "README.md\r\n");
    await host.settle();
    await screen.drain();
    await screen.drain();
    expect(screen.output()).toEqual([]);
  });

  it("sends what is typed, at the size the terminal is drawn at", async () => {
    const screen = await startedScreen();
    await screen.run("type", { terminalId: "default", data: "ls\r" });
    await vi.waitFor(() =>
      expect(host.machine.terminal.write).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: THREAD, terminalId: "default", data: "ls\r" }),
      ),
    );
    await screen.run("resize", { columns: 60, rows: 20 });
    await vi.waitFor(() =>
      expect(host.machine.terminal.resize).toHaveBeenCalledWith(
        expect.objectContaining({ cols: 60, rows: 20 }),
      ),
    );
  });

  it("can be typed into again after a look into another app", async () => {
    const screen = await startedScreen();
    await screen.run("type", { terminalId: "default", data: "before" });
    host.lifecycle("background");
    await screen.until(() => expect(screen.read().state.writable).toBe(false));
    host.lifecycle("foreground");
    await screen.until(() => expect(screen.output()).toEqual([["replace", "$ "]]));
    await screen.drain();
    await screen.until(() => expect(screen.read().state.writable).toBe(true));
    await screen.run("type", { terminalId: "default", data: "\r" });
    await vi.waitFor(() =>
      expect(host.machine.terminal.write).toHaveBeenLastCalledWith(
        expect.objectContaining({ terminalId: "default", data: "\r" }),
      ),
    );
  });

  it("asks a machine that is back what became of the shell before it takes input", async () => {
    const screen = await startedScreen();
    host.setSocketOpen(false);
    await screen.until(() => expect(screen.read().state.writable).toBe(false));
    host.machine.terminal.open.mockImplementation(async (input) =>
      snapshot({
        ...input,
        history: "a new shell $ ",
        cursor: { generation: "g2", sequence: 1 },
      }),
    );
    host.setSocketOpen(true);
    await screen.until(() => expect(screen.output()).toEqual([["replace", "a new shell $ "]]));
    expect(screen.read().state.writable).toBe(false);
    await screen.drain();
    await screen.until(() => expect(screen.read().state.writable).toBe(true));
    expect(host.machine.terminal.open).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the same connection", () => host.setSocketOpen(false), () => host.setSocketOpen(true)],
    [
      "another connection",
      () => host.goOffline(),
      () => {
        host.setConnected(true);
        host.sync();
      },
    ],
  ])("leaves a shell that ended as it is when %s is back", async (_, leave, comeBack) => {
    const screen = await startedScreen();
    event({ type: "exited", exitCode: 0, exitSignal: null });
    await screen.until(() => expect(screen.read().state.notice?.restart).toBeTruthy());
    leave();
    await screen.until(() => expect(screen.read().state.notice?.restart).toBeNull());
    comeBack();
    await screen.until(() => expect(screen.read().state.notice?.restart).toBeTruthy());
    await host.settle();
    expect(host.machine.terminal.open).toHaveBeenCalledTimes(1);
    expect(screen.output()).toEqual([]);
  });

  it("asks before it pastes several lines", async () => {
    const screen = await startedScreen();
    const paste = { terminalId: "default", text: "make\nmake install\n", bracketed: false };
    const asked = await screen.run("paste", { ...paste, confirmed: false });
    expect(asked.value).toMatchObject({
      question: { title: "Paste 2 lines?", message: expect.stringContaining("make install") },
    });
    expect(host.machine.terminal.write).not.toHaveBeenCalled();
    const answer = await screen.run("paste", { ...paste, confirmed: true });
    expect(answer.value).toEqual({ question: null });
    await vi.waitFor(() => expect(host.machine.terminal.write).toHaveBeenCalled());
  });

  it("does not repeat a clipboard that is pasted where a password goes", async () => {
    const screen = await startedScreen();
    print(6, "\r\n[sudo] password for ada: ");
    await screen.until(() => expect(screen.read().state.secretInput).toBe(true));
    const asked = await screen.run("paste", {
      terminalId: "default",
      text: "hunter2\n",
      bracketed: false,
      confirmed: false,
    });
    expect(JSON.stringify(asked.value)).not.toContain("hunter2");
  });

  it("shows the kept output at once when it opens again, also offline", async () => {
    const first = await startedScreen();
    first.close();
    host.goOffline();
    const again = openScreen();
    await again.run("resize", { columns: 48, rows: 30 });
    await again.until(() => expect(again.output()).toEqual([["replace", "$ "]]));
    await again.drain();
    expect(again.read().state).toMatchObject({
      writable: false,
      placeholder: null,
      notice: { text: expect.stringContaining("Studio"), restart: null },
    });
    await again.run("type", { terminalId: "default", data: "rm -rf .\r" });
    await host.settle();
    expect(host.machine.terminal.write).not.toHaveBeenCalled();
  });

  it("only shows a guest what there is", async () => {
    const screen = await startedScreen();
    host.setConnected(true, "client");
    await screen.until(() => expect(screen.read().state.writable).toBe(false));
    await screen.run("type", { terminalId: "default", data: "x" });
    await host.settle();
    expect(host.machine.terminal.write).not.toHaveBeenCalled();
  });

  it("marks the terminal an agent handed over", async () => {
    const screen = await startedScreen();
    host.sync({
      activities: [handOff("default")],
    });
    await screen.until(() =>
      expect(screen.read().state).toMatchObject({ handedOver: true, secretInput: true }),
    );
    expect(screen.read().lists.terminals).toMatchObject([{ state: "waiting", isShown: true }]);
  });

  it("says that a shell ended and starts it again", async () => {
    const screen = await startedScreen();
    event({
      type: "exited",
      cursor: { generation: "g1", sequence: 6 },
      exitCode: 3,
      exitSignal: null,
    });
    await screen.until(() =>
      expect(screen.read().state.notice).toMatchObject({
        text: expect.stringContaining("3"),
        restart: "Restart",
      }),
    );
    host.machine.terminal.restart.mockResolvedValue(
      snapshot({ history: "fresh", cursor: { generation: "g2", sequence: 1 } }),
    );
    await screen.run("restart");
    await screen.until(() => expect(screen.output()).toContainEqual(["replace", "fresh"]));
  });

  it("starts the emulators over when it is reloaded", async () => {
    const screen = await startedScreen();
    const before = screen.session();
    await screen.run("reload");
    await host.settle();
    if (screen.session() !== before) await screen.run("resize", { columns: 48, rows: 30 });
    await screen.until(() =>
      expect(screen.output()).toContainEqual(["replace", expect.any(String)]),
    );
    // What an emulator of the last session still sends goes nowhere.
    if (screen.session() !== before) {
      await run("type", { session: before, terminalId: "default", data: "x" });
      await host.settle();
      expect(host.machine.terminal.write).not.toHaveBeenCalled();
    }
  });

  it("shows a handed-over terminal it never heard of before", async () => {
    await run("show", { ...HERE, terminalId: "agent-1" });
    const screen = openScreen();
    await screen.run("resize", { columns: 48, rows: 30 });
    host.sync({ activities: [handOff("agent-1")] });
    await screen.until(() =>
      expect(screen.read().state).toMatchObject({ terminalId: "agent-1", handedOver: true }),
    );
    await vi.waitFor(() =>
      expect(host.machine.terminal.open).toHaveBeenCalledWith(
        expect.objectContaining({ terminalId: "agent-1", cwd: "/work/ryco" }),
      ),
    );
  });

  it("starts nothing beside a handed-over terminal", async () => {
    host.sync({ activities: [handOff("agent-1")] });
    const screen = openScreen();
    await screen.run("resize", { columns: 48, rows: 30 });
    await screen.until(() =>
      expect(screen.read().state).toMatchObject({ terminalId: "agent-1", handedOver: true }),
    );
    await vi.waitFor(() => expect(host.machine.terminal.open).toHaveBeenCalled());
    await host.settle();
    expect(screen.read().lists.terminals).toHaveLength(1);
    expect(host.machine.terminal.open.mock.calls.map(([input]) => input.terminalId)).toEqual([
      "agent-1",
    ]);
  });

  it("leaves a handed-over terminal closed that was closed here", async () => {
    host.sync({ activities: [handOff("agent-1")] });
    const screen = openScreen();
    await screen.run("resize", { columns: 48, rows: 30 });
    await screen.until(() => expect(screen.read().state.canChange).toBe(true));
    await screen.run("close", { terminalId: "agent-1", deleteOutput: false });
    await screen.until(() => expect(screen.read().lists.terminals).toHaveLength(0));
    host.sync({ activities: [handOff("agent-1"), handOff("agent-1")] });
    await host.settle();
    expect(screen.read().lists.terminals).toHaveLength(0);

    await run("show", { ...HERE, terminalId: "agent-1" });
    host.sync({ activities: [handOff("agent-1")] });
    await screen.until(() => expect(screen.read().state.terminalId).toBe("agent-1"));
  });

  it("starts no terminal for a link that names an unknown one", async () => {
    await run("show", { ...HERE, terminalId: "nowhere" });
    const screen = openScreen();
    await screen.run("resize", { columns: 48, rows: 30 });
    await host.settle();
    expect(screen.read().state.terminalId).toBeNull();
    expect(host.machine.terminal.open).not.toHaveBeenCalled();
  });

  it("remembers the text size within its limits", async () => {
    const screen = openScreen();
    await run("setFontSize", { size: 99 });
    await screen.until(() =>
      expect(screen.read().state.fontSize).toBe(screen.read().state.maxFontSize),
    );
  });

  it("forgets what a removed machine printed", async () => {
    await startedScreen();
    print(6, "secret");
    host.core.terminals.forgetEnvironment(ENVIRONMENT);
    const state = host.core.terminals.store.getState();
    expect(state.terminalEventEntriesByKey).toEqual({});
    expect(JSON.stringify(terminalHistoryMirrors)).not.toContain("secret");
  });
});
