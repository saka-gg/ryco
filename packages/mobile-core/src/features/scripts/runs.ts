import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { terminalRunningSubprocessFromEvent } from "@ryco/client-runtime/state/terminal";
import { selectEnvironmentShellLive, useStore } from "@ryco/client-runtime/state/threads";
import type {
  EnvironmentApi,
  EnvironmentId,
  TerminalCursor,
  TerminalEvent,
  TerminalSessionSnapshot,
  ThreadId,
} from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import type { PhoneCore } from "../../runtime.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import {
  SCRIPT_TERMINAL_COLS,
  SCRIPT_TERMINAL_ROWS,
  type ScriptRunRequest,
} from "./model/projectScriptsModel.ts";
import { runScriptInTerminal } from "./model/runScriptInTerminal.ts";
import { createTerminalText, type TerminalTextLine } from "./model/terminalText.ts";

/** A chat's terminals this phone started; as many as the Expo app opens. */
export const MAX_SCRIPT_RUNS = 8;
/** The shell's prompt has to stay this long before the command counts as over. */
const PROMPT_SETTLED_MS = 400;
const CONTROL_C = "\u0003";

type TerminalApi = EnvironmentApi["terminal"];

/** `lost`: the terminal is gone from the machine, so nobody knows how the command ended. */
export type ScriptRunPhase = "starting" | "running" | "finished" | "failed" | "lost";

export interface ScriptRun {
  /** The terminal's id on the machine. */
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly command: string;
  readonly phase: ScriptRunPhase;
  /** What the machine said when it failed. */
  readonly error: string | null;
  /** The shell itself ended, with this code. */
  readonly exitCode: number | null;
  /** Control-C was sent and the command still runs. */
  readonly stopping: boolean;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  readonly lines: ReadonlyArray<TerminalTextLine>;
  readonly isCut: boolean;
}

const cwdFields = (request: ScriptRunRequest) => ({
  cwd: request.cwd,
  ...(request.worktreePath === null ? {} : { worktreePath: request.worktreePath }),
  env: request.env,
  cols: SCRIPT_TERMINAL_COLS,
  rows: SCRIPT_TERMINAL_ROWS,
});

/** A phone that may only read is connected too. */
export const isMachineOnline = (state: string | undefined) =>
  state === "connected" || state === "read-only";

/** The machine takes a terminal from this phone now. A terminal can be asked for only then. */
export const takesTerminals = (
  core: PhoneCore,
  machine: { readonly environmentId: EnvironmentId; readonly mutationReady?: boolean | undefined },
): boolean =>
  machine.mutationReady === true &&
  readNodeMethodCapability(
    core.composer.services.apis.readConnection(machine.environmentId),
    machine.environmentId,
    WS_METHODS.terminalOpen,
  ).allowed;

const isAlive = ({ phase }: ScriptRun) => phase === "starting" || phase === "running";

/**
 * The commands this phone started, each in a terminal of its own on the chat's machine. They live
 * here and not in a screen: closing it, or losing the connection, ends nothing.
 */
function createScriptRuns(core: PhoneCore) {
  const { apis, newId } = core.composer.services;
  const environments = homeEnvironmentsSource(core);
  const { supervisor } = core.registry.driver;
  const terminals = core.terminals.store;
  const runs = new Map<string, ReturnType<typeof startRun>>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  const readTerminal = (environmentId: EnvironmentId): TerminalApi | null =>
    apis.read(environmentId)?.terminal ?? null;

  function startRun(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly name: string;
    readonly command: string;
    readonly request: ScriptRunRequest;
  }) {
    const { environmentId, threadId, request } = input;
    const id = `mobile-${newId()}`;
    const ref = { threadId, terminalId: id };
    let run: ScriptRun = {
      id,
      environmentId,
      threadId,
      name: input.name,
      command: input.command,
      phase: "starting",
      error: null,
      exitCode: null,
      stopping: false,
      startedAtMs: Date.now(),
      endedAtMs: null,
      lines: [],
      isCut: false,
    };
    let api: TerminalApi | null = null;
    let detach: () => void = () => {};
    let closed = false;
    /** The command was typed: what comes now is its. */
    let typed = false;
    /** The shell says when its line editor reads, so its prompt tells when the command is over. */
    let hasPrompt = false;
    let atPrompt = false;
    let busy = false;
    let wasBusy = false;
    let settled: ReturnType<typeof setTimeout> | null = null;
    let cursor: TerminalCursor | null = null;
    let inputEpoch: string | null = null;
    /** Output that arrived while the machine was asked for what was missed. */
    let held: TerminalEvent[] | null = null;
    let wasReachable = true;

    const text = createTerminalText((reading) => {
      if (!typed) return;
      if (!reading) {
        if (!hasPrompt) text.clear();
        hasPrompt = true;
        atPrompt = false;
        text.unmute();
      } else if (hasPrompt) {
        atPrompt = true;
        // The prompt stands on this line already.
        text.dropLine();
        text.mute();
      }
    });

    const update = (change: Partial<ScriptRun>) => {
      run = { ...run, ...change };
      changed();
    };
    /** The lines are made when somebody reads them, not for each piece of output. */
    let isTextStale = false;
    const showText = () => {
      isTextStale = true;
      changed();
    };
    const read = () => {
      if (isTextStale) {
        isTextStale = false;
        run = { ...run, lines: text.read(), isCut: text.isCut() };
      }
      return run;
    };
    const disarm = () => {
      if (settled !== null) clearTimeout(settled);
      settled = null;
    };
    const end = (phase: ScriptRunPhase, change: Partial<ScriptRun> = {}) => {
      disarm();
      update({ phase, stopping: false, endedAtMs: Date.now(), ...change });
    };

    /** Looks again whether the command is over, once nothing new came for a moment. */
    const judge = () => {
      disarm();
      if (!typed || run.phase === "failed" || run.phase === "lost") return;
      const isOver = !busy && (hasPrompt ? atPrompt : wasBusy);
      if (isOver) {
        if (run.phase === "running") {
          settled = setTimeout(() => end("finished"), PROMPT_SETTLED_MS);
        }
        // A program with a line editor of its own only looked like the prompt.
      } else if (run.phase === "finished" && busy) {
        update({ phase: "running", endedAtMs: null });
      }
    };

    const take = (event: TerminalEvent) => {
      if (event.cursor !== undefined) {
        const seen =
          cursor?.generation === event.cursor.generation &&
          event.cursor.sequence <= cursor.sequence;
        if (seen && event.type === "output") return;
        // Another generation is another life of the machine: `reattach` finds out.
        if (cursor === null || cursor.generation === event.cursor.generation) {
          if (!seen) cursor = event.cursor;
        }
      }
      switch (event.type) {
        case "output":
          text.write(event.data);
          if (typed) showText();
          break;
        case "exited":
          end("finished", { exitCode: event.exitCode });
          return;
        case "error":
          end("failed", { error: event.message });
          return;
        case "cleared":
          text.clear();
          showText();
          break;
        case "restarted":
          end("lost");
          return;
        default:
      }
      const isBusy = terminalRunningSubprocessFromEvent(event);
      if (isBusy !== null && typed) {
        busy = isBusy;
        wasBusy ||= isBusy;
      }
      judge();
    };

    /** Listens on the connection of now; the one of before is gone. */
    const attach = (next: TerminalApi) => {
      detach();
      api = next;
      const release = next.attachOutput?.(ref) ?? (() => undefined);
      const stop = next.onEvent((event) => {
        if (event.threadId !== threadId || event.terminalId !== id || closed) return;
        if (held !== null) held.push(event);
        else take(event);
      });
      detach = () => {
        stop();
        release();
        detach = () => {};
      };
    };

    const opened = (snapshot: TerminalSessionSnapshot) => {
      cursor = snapshot.cursor ?? null;
      inputEpoch = snapshot.inputEpoch ?? null;
    };

    /** Catches up after the connection was gone. */
    const reattach = async (next: TerminalApi) => {
      if (closed || run.phase !== "running" || held !== null) return;
      if (next !== api) attach(next);
      held = [];
      try {
        const snapshot = await next.open({
          ...ref,
          ...cwdFields(request),
          attachOutput: true,
          ...(cursor === null ? {} : { sinceCursor: cursor }),
        });
        if (closed) return;
        const isSame =
          (inputEpoch === null || snapshot.inputEpoch === inputEpoch) &&
          (cursor === null || snapshot.cursor?.generation === cursor.generation);
        if (!isSame) {
          // The shell ended while nobody listened, and asking started a new one.
          held = null;
          await next.close({ ...ref, deleteHistory: false }).catch(() => undefined);
          end("lost");
          return;
        }
        if (snapshot.historySince === undefined) {
          text.clear();
          text.unmute();
          hasPrompt = false;
          atPrompt = false;
        }
        text.write(snapshot.history);
        opened(snapshot);
        showText();
      } catch {
        // The connection went again; the next one asks again.
        wasReachable = false;
      } finally {
        // Without cursors nobody can tell which of it the history holds already.
        const missed = (held ?? []).filter(
          (event) => event.type !== "output" || event.cursor !== undefined,
        );
        held = null;
        for (const event of missed) take(event);
        judge();
      }
    };

    const start = async () => {
      const terminal = readTerminal(environmentId);
      if (terminal === null) throw new Error("The machine is not connected.");
      attach(terminal);
      await runScriptInTerminal({
        api: {
          onEvent: terminal.onEvent,
          close: terminal.close,
          open: async (open) => {
            const snapshot = await terminal.open(open);
            opened(snapshot);
            return snapshot;
          },
          write: async (write) => {
            if (closed) throw new Error("Closed before it started.");
            text.clear();
            typed = true;
            if (run.phase === "starting") update({ phase: "running" });
            await terminal.write(write);
          },
        },
        threadId,
        terminalId: id,
        request,
      });
    };
    void start().catch((cause: unknown) => {
      detach();
      if (closed) return;
      typed = false;
      end("failed", { error: cause instanceof Error ? cause.message : null });
    });

    return {
      read,
      /** The machine's connection may have changed. */
      connectionChanged: (isReachable: boolean) => {
        const next = readTerminal(environmentId);
        const isBack = isReachable && next !== null && (!wasReachable || next !== api);
        wasReachable = isReachable && next !== null;
        if (isBack && next !== null) void reattach(next);
      },
      /** Control-C, as a person at the terminal would. */
      stop: async () => {
        if (api === null || run.phase !== "running") return;
        await api.write({ ...ref, data: CONTROL_C });
        if (run.phase === "running") update({ stopping: true });
      },
      /** Ends the shell and whatever runs in it, and forgets the run. */
      close: async () => {
        const terminal = readTerminal(environmentId);
        if (terminal === null && isAlive(run)) throw new Error("The machine is not connected.");
        if (run.phase !== "failed" && run.phase !== "lost") {
          await terminal?.close({ ...ref, deleteHistory: true });
        }
        forget();
      },
      forget,
    };

    function forget() {
      closed = true;
      disarm();
      detach();
      runs.delete(id);
      if (runs.size === 0) {
        stopWatching?.();
        stopWatching = null;
      }
      changed();
    }
  }

  /** Closed on the terminal's own screen, a machine says nothing: the phone's list tells. */
  const forgetClosed = (
    state: ReturnType<typeof terminals.getState>,
    previous: ReturnType<typeof terminals.getState>,
  ) => {
    if (state.terminalStateByThreadKey === previous.terminalStateByThreadKey) return;
    for (const run of [...runs.values()]) {
      const { id, environmentId, threadId } = run.read();
      const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      const has = ({ terminalStateByThreadKey }: typeof state) =>
        terminalStateByThreadKey[key]?.terminalIds.includes(id) === true;
      if (has(previous) && !has(state)) run.forget();
    }
  };

  let stopWatching: (() => void) | null = null;
  /** Follows the connections for as long as there is a run. */
  const watch = () => {
    stopWatching ??= subscribeAll(
      [
        environments.subscribe,
        supervisor.subscribe,
        // A socket can reopen before its first live shell. Recheck only when a running
        // script's machine switches between a saved list and a live one.
        (changed) =>
          useStore.subscribe((state, previous) => {
            for (const run of runs.values()) {
              const { environmentId } = run.read();
              if (
                selectEnvironmentShellLive(state, environmentId) !==
                selectEnvironmentShellLive(previous, environmentId)
              ) {
                changed();
                return;
              }
            }
          }),
        () => terminals.subscribe(forgetClosed),
      ],
      () => {
        const ready = new Set(
          environments
            .read()
            .filter(
              (machine) =>
                isMachineOnline(machine.connectionState) && takesTerminals(core, machine),
            )
            .map(({ environmentId }) => environmentId),
        );
        for (const run of [...runs.values()]) {
          run.connectionChanged(ready.has(run.read().environmentId));
        }
      },
    );
  };

  registerEnvironmentDevicePurge((environmentId) => {
    for (const run of [...runs.values()]) {
      if (run.read().environmentId === environmentId) run.forget();
    }
  });

  return {
    /** Newest first. */
    of: (environmentId: EnvironmentId, threadId: ThreadId): ReadonlyArray<ScriptRun> => {
      const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      return [...runs.values()]
        .map((run) => run.read())
        .filter((run) => scopedThreadKey(scopeThreadRef(run.environmentId, run.threadId)) === key)
        .reverse();
    },
    find: (id: string) => runs.get(id),
    start: (input: Parameters<typeof startRun>[0]): string => {
      const run = startRun(input);
      const { id } = run.read();
      runs.set(id, run);
      watch();
      changed();
      return id;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ScriptRuns = ReturnType<typeof createScriptRuns>;

const runsOf = new WeakMap<PhoneCore, ScriptRuns>();

export function scriptRuns(core: PhoneCore): ScriptRuns {
  let runs = runsOf.get(core);
  if (runs === undefined) {
    runs = createScriptRuns(core);
    runsOf.set(core, runs);
  }
  return runs;
}
