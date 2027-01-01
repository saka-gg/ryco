/**
 * The commands connected apps run on this node (`docs/hub-apps.md`, "Commands"): each in a terminal of
 * its own in the thread it was asked for, where the person sees it, can type into it and can close it.
 *
 * This keeps what the terminal does not: whose command it is, when it ended and what it printed by
 * then, since a terminal goes when the person closes it. All of it lives in memory. A restart of the
 * node ends every command, and what they printed is gone; nothing ever runs one again.
 *
 * One per terminal manager, loaded with the first command.
 *
 * @module agentControl/appCommands
 */
import type {
  AgentControlIntegrationId,
  AgentControlProposalId,
  TerminalRef,
  ThreadId,
} from "@ryco/contracts";
import { appOfTerminal, appTerminalId } from "@ryco/shared/appTerminal";
import { Effect, Option, Semaphore } from "effect";

import { assessActivity } from "../terminal/agent/activity.ts";
import { TerminalMirror } from "../terminal/agent/mirror.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";

export const APP_COMMANDS_RUNNING_MAX = 4;
export const APP_COMMANDS_RUNNING_PER_APP_MAX = 2;
/** A command that should go on longer belongs into the person's own terminal. */
export const APP_COMMAND_MAX_MS = 30 * 60_000;
/** How often a running command's app is checked: it may have lost its access meanwhile. */
export const APP_COMMAND_CHECK_MS = 5_000;
/** Ended terminals an app leaves in a thread; older ones are closed when it starts another. */
const TERMINALS_KEPT = 3;
/** Ended commands kept to be read, the newest of all apps. */
const ENDED_KEPT = 20;
/** What the terminal manager keeps of a terminal at most; at it, the beginning may be gone. */
const HISTORY_LINES_KEPT = 5_000;
const HISTORY_CHARS_KEPT = 1_000_000;
const COLS = 120;
const ROWS = 30;

export type AppCommandStop = "app" | "time" | "access";

export interface AppCommandView {
  readonly ref: TerminalRef;
  readonly integrationId: AgentControlIntegrationId;
  /** `closed`: someone closed or restarted its terminal while it ran. */
  readonly status: "running" | "ended" | "closed";
  readonly exitCode: number | null;
  readonly stoppedFor: AppCommandStop | null;
}

interface AppCommand extends AppCommandView {
  status: AppCommandView["status"];
  exitCode: number | null;
  stoppedFor: AppCommandStop | null;
  /**
   * The start of its terminal's process (`inputEpoch`), null until it is known. Restarting the
   * terminal begins the person's own shell under the same id, which is not the app's to read.
   */
  epoch: string | null;
  lastOutputAt: number;
  /** What it had printed when it ended. */
  history: string;
}

export interface AppCommandOutput {
  readonly lines: ReadonlyArray<string>;
  readonly startLost: boolean;
  readonly waitsFor: "password" | "input" | null;
}

export interface AppCommands {
  /** Starts it; fails, with words for the app, when it may not or cannot. */
  readonly start: (input: {
    readonly id: AgentControlProposalId;
    readonly integrationId: AgentControlIntegrationId;
    readonly appName: string;
    readonly threadId: ThreadId;
    readonly command: string;
    readonly cwd: string;
    readonly worktreePath: string | null;
    readonly env: Record<string, string>;
  }) => Effect.Effect<void, Error>;
  /** None for one this process did not start, or forgot. */
  readonly look: (id: AgentControlProposalId) => Effect.Effect<Option.Option<AppCommandView>>;
  readonly read: (id: AgentControlProposalId) => Effect.Effect<AppCommandOutput>;
  readonly stop: (id: AgentControlProposalId, why: AppCommandStop) => Effect.Effect<void>;
  /** Calls `listener` with each command that printed something or ended. */
  readonly subscribe: (
    listener: (id: AgentControlProposalId, ended: boolean) => void,
  ) => () => void;
}

const UNAVAILABLE = "This device cannot run commands for apps.";

const make = (terminals: TerminalManagerShape): Effect.Effect<AppCommands> =>
  Effect.gen(function* () {
    const commands = new Map<AgentControlProposalId, AppCommand>();
    /** One start at a time: each counts the ones before it, and names its terminal after theirs. */
    const starting = yield* Semaphore.make(1);
    const listeners = new Set<(id: AgentControlProposalId, ended: boolean) => void>();
    const { startCommand, endCommand, inspect, readInputMode } = terminals;

    const running = () => [...commands.values()].filter(({ status }) => status === "running");
    const tell = (id: AgentControlProposalId, ended: boolean) => {
      for (const listener of listeners) listener(id, ended);
    };
    const forgetOld = () => {
      const ended = [...commands].filter(([, { status }]) => status !== "running");
      for (const [id] of ended.slice(0, Math.max(0, ended.length - ENDED_KEPT))) {
        commands.delete(id);
      }
    };
    /** What its terminal printed, while it is still the command's. */
    const historyOf = ({ ref, epoch }: AppCommand) =>
      inspect === undefined
        ? Effect.succeed(Option.none<string>())
        : Effect.map(inspect(ref), (found) =>
            found.pipe(
              Option.filter(({ snapshot }) => epoch === null || snapshot.inputEpoch === epoch),
              Option.map(({ snapshot }) => snapshot.history),
            ),
          );
    const close = (id: AgentControlProposalId, command: AppCommand) => {
      if (command.status !== "running") return;
      command.status = "closed";
      tell(id, true);
      forgetOld();
    };

    yield* terminals.subscribe((event) =>
      Effect.suspend(() => {
        if (
          event.type !== "output" &&
          event.type !== "exited" &&
          event.type !== "error" &&
          event.type !== "restarted"
        ) {
          return Effect.void;
        }
        for (const [id, command] of commands) {
          if (
            command.status !== "running" ||
            command.ref.terminalId !== event.terminalId ||
            command.ref.threadId !== event.threadId
          ) {
            continue;
          }
          if (event.type === "output") {
            command.lastOutputAt = Date.now();
            tell(id, false);
            return Effect.void;
          }
          if (event.type === "restarted") {
            close(id, command);
            return Effect.void;
          }
          // Kept now: whoever watches it closes the terminal right after.
          return Effect.map(historyOf(command), (history) => {
            if (Option.isNone(history)) return close(id, command);
            command.history = history.value.slice(-HISTORY_CHARS_KEPT);
            command.exitCode = event.type === "exited" ? event.exitCode : null;
            command.status = "ended";
            tell(id, true);
            forgetOld();
          });
        }
        return Effect.void;
      }),
    );

    /** Closes the app's older ended terminals in the thread, so they do not pile up. */
    const tidy = (threadId: ThreadId, appName: string) =>
      Effect.gen(function* () {
        const ended = (yield* terminals.listSessions)
          .filter(
            (session) =>
              session.threadId === threadId &&
              (session.status === "exited" || session.status === "error") &&
              appOfTerminal(session.terminalId)?.name ===
                appOfTerminal(appTerminalId(1, appName))?.name,
          )
          .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
        yield* Effect.forEach(
          ended.slice(TERMINALS_KEPT),
          ({ terminalId }) => terminals.close({ threadId, terminalId, deleteHistory: true }),
          { discard: true },
        );
      }).pipe(Effect.ignore);

    const look: AppCommands["look"] = (id) =>
      Effect.gen(function* () {
        const command = commands.get(id);
        if (command === undefined) return Option.none();
        // Closing a terminal ends its process without a word.
        if (command.status === "running" && Option.isNone(yield* historyOf(command))) {
          close(id, command);
        }
        return Option.some({ ...command });
      });

    const start: AppCommands["start"] = (input) =>
      Effect.gen(function* () {
        if (startCommand === undefined || endCommand === undefined || inspect === undefined) {
          return yield* Effect.fail(new Error(UNAVAILABLE));
        }
        if (commands.has(input.id)) return;
        // One whose terminal was just closed has ended, though nothing said so yet.
        yield* Effect.forEach([...commands.keys()], look, { discard: true });
        const now = running();
        if (
          now.filter(({ integrationId }) => integrationId === input.integrationId).length >=
          APP_COMMANDS_RUNNING_PER_APP_MAX
        ) {
          return yield* Effect.fail(
            new Error(
              `This app already runs ${APP_COMMANDS_RUNNING_PER_APP_MAX} commands on this device. Wait for one to end, or stop one.`,
            ),
          );
        }
        if (now.length >= APP_COMMANDS_RUNNING_MAX) {
          return yield* Effect.fail(
            new Error(
              "Apps already run as many commands as this device takes at once. Try again when one ended.",
            ),
          );
        }
        // Never a name an earlier command had, or its record would take this one's events.
        const taken = [
          ...(yield* terminals.listSessions),
          ...[...commands.values()].map(({ ref }) => ref),
        ]
          .filter(({ threadId }) => threadId === input.threadId)
          .map(({ terminalId }) => appOfTerminal(terminalId)?.number ?? 0);
        const ref = {
          threadId: input.threadId,
          terminalId: appTerminalId(Math.max(0, ...taken) + 1, input.appName),
        };
        // Before it starts: it may end before the start answers.
        commands.set(input.id, {
          ref,
          integrationId: input.integrationId,
          status: "running",
          exitCode: null,
          stoppedFor: null,
          epoch: null,
          lastOutputAt: Date.now(),
          history: "",
        });
        const started = yield* startCommand({
          ref,
          command: input.command,
          cwd: input.cwd,
          worktreePath: input.worktreePath,
          env: input.env,
        }).pipe(
          Effect.mapError((error) => new Error(`The terminal could not start: ${error.message}`)),
          Effect.onError(() => Effect.sync(() => commands.delete(input.id))),
        );
        const command = commands.get(input.id);
        if (command !== undefined) command.epoch = started.inputEpoch ?? null;
        yield* tidy(input.threadId, input.appName);
      }).pipe(starting.withPermits(1));

    const read: AppCommands["read"] = (id) =>
      Effect.gen(function* () {
        const command = commands.get(id);
        if (command === undefined) return { lines: [], startLost: false, waitsFor: null };
        const now = command.status === "running" ? yield* historyOf(command) : Option.none();
        const live = Option.isSome(now);
        const history = live ? now.value.slice(-HISTORY_CHARS_KEPT) : command.history;
        const mirror = new TerminalMirror({
          cols: COLS,
          rows: ROWS,
          scrollback: HISTORY_LINES_KEPT,
        });
        try {
          mirror.replay(history, false);
          yield* Effect.promise(() => mirror.flush());
          const { lines } = mirror.linesBetween(undefined, undefined);
          const startLost =
            mirror.skips > 0 ||
            history.length >= HISTORY_CHARS_KEPT ||
            history.split("\n").length >= HISTORY_LINES_KEPT;
          if (!live) return { lines, startLost, waitsFor: null };
          const mode =
            readInputMode === undefined ? Option.none() : yield* readInputMode(command.ref);
          const activity = assessActivity({
            running: true,
            quietMs: Date.now() - command.lastOutputAt,
            ...mirror.cursorLine(),
            tail: mirror.tail(8),
            alternate: mirror.alternate,
            inputMode: Option.getOrUndefined(mode),
          });
          return {
            lines,
            startLost,
            waitsFor:
              activity.kind !== "waiting-for-input" ? null : activity.secret ? "password" : "input",
          };
        } finally {
          mirror.dispose();
        }
      });

    const stop: AppCommands["stop"] = (id, why) =>
      Effect.suspend(() => {
        const command = commands.get(id);
        if (command === undefined || command.status !== "running" || endCommand === undefined) {
          return Effect.void;
        }
        command.stoppedFor ??= why;
        return endCommand(command.ref);
      });

    return {
      start,
      look,
      read,
      stop,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  });

const made = new WeakMap<TerminalManagerShape, Effect.Effect<AppCommands>>();

/** The commands that run in `terminals`, the same ones for whoever asks. */
export const appCommandsIn = (terminals: TerminalManagerShape): Effect.Effect<AppCommands> =>
  Effect.suspend(() => {
    const known = made.get(terminals);
    if (known !== undefined) return known;
    return Effect.flatMap(Effect.cached(make(terminals)), (cached) => {
      const first = made.get(terminals) ?? cached;
      made.set(terminals, first);
      return first;
    });
  });
