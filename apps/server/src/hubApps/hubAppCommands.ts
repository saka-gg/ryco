/**
 * A connected app's commands (`docs/hub-apps.md`, "Commands"). Running one is an Agent Control request
 * like any change, so it is approved where the app or the device asks for that, and a retry finds it
 * instead of running it again. What it prints is read from its terminal, never kept in the request.
 *
 * @module hubApps/hubAppCommands
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlProposal,
  type ThreadId,
} from "@ryco/contracts";
import type {
  HubAppCommand,
  HubAppCommandsReadInput,
  HubAppCommandsRunInput,
  HubAppCommandsStopInput,
} from "@ryco/contracts/hub-app-calls";
import { HUB_APP_COMMAND_OUTPUT_MAX_CHARS } from "@ryco/contracts/hub-app-calls";
import { projectScriptCwd } from "@ryco/shared/projectScripts";
import { Effect, Option } from "effect";

import {
  APP_COMMAND_MAX_MS,
  appCommandsIn,
  type AppCommandView,
} from "../agentControl/appCommands.ts";
import {
  waitUntil,
  wakeOnSubscription,
  type WaitWakeSource,
} from "../agentControl/eventDrivenWait.ts";
import { clipLines } from "../terminal/agent/render.ts";
import {
  findRequest,
  followRequest,
  isTerminal,
  refuseArchived,
  submitRequest,
  toRequest,
} from "./hubAppChanges.ts";
import { failCall, requestIdReused } from "./hubAppFailure.ts";
import { boundedWaitMs, requireThread, type HubAppRequestContext } from "./hubAppRequest.ts";
import { redactText } from "./hubAppViews.ts";

const RUN_WAIT_SECONDS = 30;
/** How long a stop waits for the command to end. */
const STOP_WAIT_SECONDS = 8;
const OUTPUT_CHARS = 20_000;
/** A prompt makes no sound: a running command is looked at this often while an app waits for it. */
const LOOK_EVERY_MS = 1_000;

const NO_TERMINALS = "This device cannot run commands for apps.";

const requireAllowed = ({ deps, integration }: HubAppRequestContext) =>
  Effect.gen(function* () {
    const { commands } = (yield* deps.getSettings).hubApps;
    if (commands === "off") {
      return yield* failCall(
        "refused",
        "Apps may not run commands on this device. Its owner can allow it in Ryco on the device, under Settings → Connected apps → Commands.",
      );
    }
    if (!integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalRunCommands)) {
      return yield* failCall(
        "refused",
        'This app may not run commands. To allow it, turn on "Run commands" for this app on the Hub, under Apps.',
      );
    }
  });

/** Whether the app could run its command again: then it may also see what it printed. */
const mayRead = (context: HubAppRequestContext, { plan }: AgentControlProposal) =>
  Effect.gen(function* () {
    if (plan.kind !== "runCommand") return false;
    yield* requireAllowed(context);
    yield* requireThread(context, plan.threadId);
    return true;
  }).pipe(Effect.catchTag("HubAppFailure", () => Effect.succeed(false)));

const commandsOf = ({ deps }: HubAppRequestContext) =>
  deps.terminals === undefined ? failCall("failed", NO_TERMINALS) : appCommandsIn(deps.terminals);

/** Where the thread's own terminals open. */
const folderOf = ({ deps }: HubAppRequestContext, threadId: ThreadId) =>
  Effect.flatMap(
    deps.projections.getThreadCheckpointContext(threadId),
    Option.match({
      onNone: () => failCall("refused", "This thread has no folder to run a command in."),
      onSome: ({ workspaceRoot, worktreePath }) =>
        Effect.succeed(projectScriptCwd({ project: { cwd: workspaceRoot }, worktreePath })),
    }),
  );

const MINUTES = APP_COMMAND_MAX_MS / 60_000;

const describe = (
  view: AppCommandView,
  waitsFor: HubAppCommand["waitsFor"],
): Pick<HubAppCommand, "state" | "message"> => {
  if (view.status === "running") {
    return {
      state: "running",
      message:
        waitsFor === "password"
          ? "It waits for a password or another hidden entry. Only its person can type it, in the command's terminal in Ryco; never ask for it here."
          : waitsFor === "input"
            ? "It seems to wait for an answer. Its person can type it in the command's terminal in Ryco, or stop the command and run it so that it asks nothing."
            : "It still runs. Read it again for the rest, or stop it.",
    };
  }
  if (view.status === "closed") {
    return {
      state: "lost",
      message:
        "Its person closed or restarted its terminal while it ran, which ended it. It was not run again.",
    };
  }
  const why =
    view.stoppedFor === "time"
      ? `It was stopped after ${MINUTES} minutes, the longest a command may take.`
      : view.stoppedFor === "access"
        ? "It was stopped because this app may no longer run commands here."
        : view.stoppedFor === "app"
          ? "It was stopped."
          : null;
  const how =
    view.exitCode === null
      ? "It ended without an exit code."
      : `It ended with exit code ${view.exitCode}.`;
  return { state: "done", message: why === null ? how : `${why} ${how}` };
};

/** How the command of `proposal` stands, with the part of its output that was asked for. */
const answer = (
  context: HubAppRequestContext,
  proposal: AgentControlProposal,
  input: Pick<HubAppCommandsReadInput, "fromLine" | "maxChars">,
) =>
  Effect.gen(function* () {
    if (proposal.status !== "completed") {
      const { state, message, thread } = yield* toRequest(context, proposal);
      return {
        requestId: proposal.requestId,
        state: state === "done" ? "lost" : state,
        message,
        thread,
      } satisfies HubAppCommand;
    }
    const commands = yield* commandsOf(context);
    const { thread } = yield* toRequest(context, proposal);
    const found = yield* commands.look(proposal.proposalId);
    if (Option.isNone(found)) {
      return {
        requestId: proposal.requestId,
        state: "lost",
        message:
          "It ran, but Ryco no longer knows how it ended or what it printed: it restarted since, or this was too long ago. It was not run again.",
        thread,
      } satisfies HubAppCommand;
    }
    const view = found.value;
    // What it printed is for an app that could run it now: access may have gone since.
    if (!(yield* mayRead(context, proposal))) {
      const { state, message } = describe(view, undefined);
      return {
        requestId: proposal.requestId,
        state,
        message: `${message} What it printed is not shown: this app may no longer run commands there.`,
        thread: null,
      } satisfies HubAppCommand;
    }
    const output = yield* commands.read(proposal.proposalId);
    const waitsFor = output.waitsFor ?? undefined;
    // Redacted as a whole: a secret may span lines.
    const text = redactText(output.lines.join("\n"));
    const clip = clipLines(text === "" ? [] : text.split("\n"), {
      maxChars: Math.min(input.maxChars ?? OUTPUT_CHARS, HUB_APP_COMMAND_OUTPUT_MAX_CHARS),
      fromLine: input.fromLine,
    });
    return {
      requestId: proposal.requestId,
      ...describe(view, waitsFor),
      thread,
      ...(view.status === "ended" ? { exitCode: view.exitCode } : {}),
      ...(waitsFor === undefined ? {} : { waitsFor }),
      output: {
        text: clip.text,
        firstLine: clip.first,
        lastLine: clip.last,
        totalLines: clip.total,
        startLost: output.startLost,
      },
    } satisfies HubAppCommand;
  });

/** Until the command ended, or waits for someone to type. */
const waitForEnd = (
  context: HubAppRequestContext,
  proposal: AgentControlProposal,
  seconds: number,
) =>
  Effect.gen(function* () {
    if (seconds === 0 || proposal.status !== "completed") return;
    const { deps, integration } = context;
    const commands = yield* commandsOf(context);
    const ended: WaitWakeSource = {
      start: (wake) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            commands.subscribe((id, over) => {
              if (over && id === proposal.proposalId) Effect.runSync(wake);
            }),
          ),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
    };
    yield* waitUntil({
      sources: [
        ended,
        wakeOnSubscription(
          deps.integrations.subscribeChanges,
          (changed) => changed === integration.integrationId,
        ),
      ],
      timeoutMs: yield* boundedWaitMs(context, seconds * 1_000),
      recheckMs: LOOK_EVERY_MS,
      check: Effect.gen(function* () {
        yield* deps.integrations.revalidate(integration.integrationId);
        const view = yield* commands.look(proposal.proposalId);
        const over = Option.isNone(view) || view.value.status !== "running";
        return {
          done: over || (yield* commands.read(proposal.proposalId)).waitsFor !== null,
          value: undefined,
        };
      }),
    });
  });

/** The app's own run with this id. */
const requireRun = (context: HubAppRequestContext, requestId: string) =>
  Effect.gen(function* () {
    const found = yield* findRequest(context, requestId);
    return Option.isSome(found) && found.value.plan.kind === "runCommand"
      ? found.value
      : yield* failCall("not-found", "This app ran no command with that requestId on this device.");
  });

export const runCommand = (context: HubAppRequestContext, input: HubAppCommandsRunInput) =>
  Effect.gen(function* () {
    const wait = input.timeoutSeconds ?? RUN_WAIT_SECONDS;
    const earlier = yield* findRequest(context, input.requestId);
    let proposal: AgentControlProposal;
    if (Option.isSome(earlier)) {
      const { plan } = earlier.value;
      if (
        plan.kind !== "runCommand" ||
        plan.threadId !== input.threadId ||
        plan.command !== input.command
      ) {
        return yield* Effect.fail(requestIdReused);
      }
      proposal = earlier.value;
    } else {
      yield* requireAllowed(context);
      const thread = yield* requireThread(context, input.threadId);
      yield* refuseArchived(thread);
      yield* commandsOf(context);
      proposal = yield* submitRequest(context, input.requestId, {
        kind: "runCommand",
        threadId: thread.id,
        command: input.command,
        cwd: yield* folderOf(context, thread.id),
      });
    }
    const started = yield* followRequest(
      context,
      proposal,
      proposal.status === "pending-user-approval" ? 0 : wait * 1_000,
    );
    yield* waitForEnd(context, started, wait);
    return yield* answer(context, started, input);
  });

export const readCommand = (context: HubAppRequestContext, input: HubAppCommandsReadInput) =>
  Effect.gen(function* () {
    const wait = input.timeoutSeconds ?? 0;
    const proposal = yield* requireRun(context, input.requestId);
    const started = yield* followRequest(context, proposal, wait * 1_000);
    yield* waitForEnd(context, started, wait);
    return yield* answer(context, started, input);
  });

/** Stopping takes nothing that is not given back: no approval, and again is the same. */
export const stopCommand = (context: HubAppRequestContext, input: HubAppCommandsStopInput) =>
  Effect.gen(function* () {
    const proposal = yield* requireRun(context, input.requestId);
    if (isTerminal(proposal) && proposal.status === "completed") {
      const commands = yield* commandsOf(context);
      yield* commands.stop(proposal.proposalId, "app");
      yield* waitForEnd(context, proposal, STOP_WAIT_SECONDS);
    }
    return yield* answer(context, proposal, {});
  });
