import type { TerminalEvent } from "@ryco/contracts";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { project, startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { scriptsContract } from "./contract.ts";
import { scriptsFeature } from "./feature.ts";

const CHAT = { environmentId: STUDIO, threadId: "chat" };
const PROMPT = "me ~ % \u001b[?2004h";
const cursor = (sequence: number, generation = "g1") => ({ generation, sequence });

/** A shell on the machine: it echoes what is typed and prints what the test says. */
function fakeTerminal() {
  const listeners = new Set<(event: TerminalEvent) => void>();
  let sequence = 0;
  let terminalId = "";
  const emit = (event: Record<string, unknown>) => {
    sequence += 1;
    const full = {
      threadId: "chat",
      terminalId,
      createdAt: "",
      cursor: cursor(sequence),
      ...event,
    };
    for (const listener of [...listeners]) listener(full as TerminalEvent);
  };
  const terminal = {
    open: vi.fn(async (input: { terminalId: string }): Promise<Record<string, unknown>> => {
      terminalId = input.terminalId;
      return { history: PROMPT, cursor: cursor(sequence), inputEpoch: "epoch-1" };
    }),
    write: vi.fn(async (input: { data: string }) => {
      if (input.data !== "\u0003") emit({ type: "output", data: "ls\r\n\u001b[?2004l" });
    }),
    close: vi.fn(async () => undefined),
    onEvent: (listener: (event: TerminalEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attachOutput: vi.fn(() => () => undefined),
  };
  return { terminal, emit, listeners, print: (data: string) => emit({ type: "output", data }) };
}

let shell: ReturnType<typeof fakeTerminal>;
let host: Awaited<ReturnType<typeof start>>;

async function start(role: "owner" | "client" = "owner") {
  const started = await startMachinesHost(scriptsContract, scriptsFeature, {
    api: { terminal: shell.terminal },
  });
  started.addMachine(STUDIO, "Mac Studio", role);
  acceptShell(started);
  return started;
}

function acceptShell(machine: Awaited<ReturnType<typeof start>>) {
  machine.sync([thread("chat", { worktreePath: "/work/trees/login" })], {
    projects: [
      project("ryco", "ryco", {
        scripts: [
          { id: "t", name: "Test", command: "bun test", icon: "test", runOnWorktreeCreate: false },
          { id: "i", name: "Setup", command: "bun i", icon: "build", runOnWorktreeCreate: true },
        ],
      }),
    ],
  });
}

beforeEach(async () => {
  shell = fakeTerminal();
  host = await start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
});

const run = async (payload: Record<string, unknown>) =>
  host.run("run", { ...CHAT, scriptId: null, command: null, ...payload });
async function started(payload: Record<string, unknown> = { scriptId: "t" }) {
  const { runId } = ((await run(payload)) as { value: { runId: string } }).value;
  const output = host.open("output", { ...CHAT, runId });
  await eventually(() => expect(output.read().state.tone).toBe("working"));
  await eventually(() => expect(shell.terminal.write).toHaveBeenCalled());
  await settle();
  return { runId, output, lines: () => output.read().lists.lines.map((line) => line.text) };
}

describe("a project's scripts", () => {
  it("lists them and says where they run", () => {
    const { state, lists } = host.open("page", CHAT).read();
    expect(state).toMatchObject({ missing: null, blocked: null, canRun: true, noScripts: null });
    expect(state.place).toContain("worktree");
    expect(lists.scripts.map(({ name, detail }) => [name, detail])).toEqual([
      ["Test", "bun test"],
      ["Setup", "bun i · also runs on new worktrees"],
    ]);
  });

  it("shows what a script prints, without the shell's own lines, until it is done", async () => {
    const page = host.open("page", CHAT);
    const { output, lines } = await started();
    expect(shell.terminal.open).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/work/trees/login",
        env: { RYCO_PROJECT_ROOT: "/work/ryco", RYCO_WORKTREE_PATH: "/work/trees/login" },
      }),
    );
    expect(shell.terminal.write).toHaveBeenCalledWith(
      expect.objectContaining({ data: "bun test\r" }),
    );
    shell.print("\u001b[32m3 passed\u001b[0m\r\n");
    await settle();
    expect(lines()).toEqual(["3 passed"]);
    expect(output.read().state).toMatchObject({ canStop: true, canClose: false });
    expect(page.read().lists.runs).toMatchObject([{ name: "Test", tone: "working" }]);

    shell.print(PROMPT);
    await eventually(() => expect(output.read().state.status).toMatch(/^Finished/));
    expect(lines()).toEqual(["3 passed"]);
    expect(output.read().state).toMatchObject({ tone: "ended", canStop: false, canClose: true });
  });

  it("does not take a running program's own prompt for the end", async () => {
    const { output } = await started({ command: "node" });
    shell.emit({ type: "activity", hasRunningSubprocess: true });
    vi.useFakeTimers();
    try {
      shell.print(`> \u001b[?2004h`);
      await vi.advanceTimersByTimeAsync(2_000);
    } finally {
      vi.useRealTimers();
    }
    expect(output.read().state.tone).toBe("working");
  });

  it("stops with Control-C first and closes the terminal only when that did not help", async () => {
    const { runId, output } = await started();
    await host.run("stop", { ...CHAT, runId });
    expect(shell.terminal.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: "\u0003" }),
    );
    await settle();
    expect(output.read().state).toMatchObject({ canStop: false, canForce: true });
    await host.run("close", { ...CHAT, runId });
    expect(shell.terminal.close).toHaveBeenCalledWith(
      expect.objectContaining({ terminalId: runId, deleteHistory: true }),
    );
    await settle();
    expect(output.read().state.missing).not.toBeNull();
    expect(shell.listeners.size).toBe(0);
  });

  it("leads to its terminal, and forgets a run whose terminal was closed there", async () => {
    const { runId, output } = await started();
    expect(output.read().state.terminalId).toBe(runId);
    const terminals = host.core.terminals.store.getState();
    const chat = scopeThreadRef(EnvironmentId.make(STUDIO), ThreadId.make("chat"));
    terminals.ensureTerminal(chat, runId, { active: true });
    terminals.setTerminalActivity(chat, runId, true);
    await settle();
    expect(output.read().state.missing).toBeNull();
    terminals.closeTerminal(chat, runId);
    await settle();
    expect(output.read().state).toMatchObject({ terminalId: null });
    expect(output.read().state.missing).not.toBeNull();
    expect(shell.terminal.close).not.toHaveBeenCalled();
  });

  it("catches up on what was printed while the machine was away", async () => {
    const { output, lines } = await started();
    shell.print("one\r\n");
    host.goOffline(STUDIO);
    await settle();
    expect(output.read().state.notice).toContain("Not connected");
    expect(output.read().state.canStop).toBe(false);
    shell.terminal.open.mockResolvedValueOnce({
      history: "two\r\n",
      historySince: cursor(2),
      cursor: cursor(5),
      inputEpoch: "epoch-1",
    });
    shell.terminal.open.mockClear();
    host.setConnected(STUDIO, true);
    await settle();
    expect(shell.terminal.open).not.toHaveBeenCalled();
    acceptShell(host);
    // Do not wait for an unrelated launch timer to notice the live snapshot.
    expect(shell.terminal.open).toHaveBeenCalledOnce();
    await eventually(() => expect(lines()).toEqual(["one", "two"]));
    expect(shell.terminal.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ sinceCursor: cursor(2), attachOutput: true }),
    );
    expect(output.read().state).toMatchObject({ notice: null, tone: "working" });
  });

  it("asks for its terminal only once the machine takes one", async () => {
    const { output } = await started();
    host.goOffline(STUDIO);
    await settle();
    shell.terminal.open.mockClear();
    host.setConnected(STUDIO, true);
    await settle();
    expect(shell.terminal.open).not.toHaveBeenCalled();
    expect(output.read().state.canStop).toBe(false);
    host.setConnected(STUDIO, true, "client");
    acceptShell(host);
    await settle();
    expect(shell.terminal.open).not.toHaveBeenCalled();
    expect(output.read().state.canStop).toBe(false);
    host.setConnected(STUDIO, true);
    acceptShell(host);
    await eventually(() => expect(shell.terminal.open).toHaveBeenCalledOnce());
  });

  it("says that a terminal was gone, and leaves none behind that asking started", async () => {
    const { output, lines } = await started();
    shell.print("one\r\n");
    host.goOffline(STUDIO);
    await settle();
    shell.terminal.open.mockResolvedValueOnce({
      history: `one\r\n${PROMPT}`,
      cursor: cursor(1, "g2"),
      inputEpoch: "epoch-2",
    });
    host.setConnected(STUDIO, true);
    acceptShell(host);
    await eventually(() => expect(output.read().state.status).toBe("Ended"));
    expect(lines()).toEqual(["one"]);
    expect(shell.terminal.close).toHaveBeenCalledWith(
      expect.objectContaining({ deleteHistory: false }),
    );
  });

  it("says why a terminal did not open", async () => {
    shell.terminal.open.mockRejectedValueOnce(new Error("Terminal cwd does not exist: /gone"));
    const { value } = (await run({ command: "ls" })) as { value: { runId: string } };
    const output = host.open("output", { ...CHAT, runId: value.runId });
    await eventually(() =>
      expect(output.read().state).toMatchObject({
        status: "Did not start",
        tone: "failed",
        notice: "Terminal cwd does not exist: /gone",
      }),
    );
  });

  it("starts nothing blank, offline or for a guest", async () => {
    expect(await run({ command: "  " })).toMatchObject({ error: { code: "failed" } });
    host.goOffline(STUDIO);
    await settle();
    expect(host.open("page", CHAT).read().state).toMatchObject({ canRun: false });
    expect(await run({ scriptId: "t" })).toMatchObject({ error: { code: "failed" } });
    host.dispose();
    host = await start("client");
    expect(host.open("page", CHAT).read().state.blocked).toContain("may not open a terminal");
    expect(shell.terminal.open).not.toHaveBeenCalled();
  });

  it("forgets a machine's output with the machine", async () => {
    const { output } = await started();
    await purgeEnvironmentDeviceData(STUDIO);
    await settle();
    expect(output.read().state.missing).not.toBeNull();
  });
});
