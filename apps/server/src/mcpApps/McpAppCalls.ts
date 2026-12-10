/**
 * MCP app calls: an app in a thread asking its own MCP server for a tool call or a `ui://`
 * resource (MCP Apps `tools/call`, `resources/read`; docs/mcp-apps.md).
 *
 * The app is named by its snapshot attachment on an assistant message of the thread, which fixes
 * the one server it may reach. The call runs through the thread's live provider session
 * (`ProviderService.mcpAppRequest`), which decides it as it would decide the agent's own call, so
 * an app never gets more than the thread's agent could.
 *
 * Each call is recorded in the thread as one `mcp-app.call` activity, written when it starts and
 * rewritten when it ends. The start's command id derives from the call id, so its receipt is the
 * persisted proof the call was started: a retry after a reconnect joins the running call (or gets
 * its result for a while after), and a retry the node cannot answer that way (it restarted) is
 * refused as `interrupted`, never run twice.
 *
 * A call nobody waits for any more (the frame went away and did not come back within a short
 * grace) is cancelled, as is one the client cancels: an approval it waits for is withdrawn.
 *
 * Loaded on first use (`McpAppCallsDeferred.ts`).
 *
 * @module mcpApps/McpAppCalls
 */
import {
  type ChatFileAttachment,
  CommandId,
  EventId,
  type McpAppOrigin,
  type TurnId,
} from "@ryco/contracts";
import {
  MCP_APP_CALL_ACTIVITY_KIND,
  McpAppCallError,
  type McpAppCallActivityPayload,
} from "@ryco/contracts/mcp-app-call-error";
import type { McpAppCallInput, McpAppCallResult } from "@ryco/contracts/mcp-app-rpc";
import {
  createMcpAppCallLimiter,
  MCP_APP_MAX_CALL_RESULT_BYTES,
  mcpAppJsonByteLength,
} from "@ryco/shared/mcpApp";
import { Cause, Clock, Deferred, Effect, Exit, Fiber, Option, type Scope } from "effect";

import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { OrchestrationCommandReceiptRepositoryShape } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import type { ProjectionThreadMessageRepositoryShape } from "../persistence/Services/ProjectionThreadMessages.ts";
import type { ProviderServiceShape } from "../provider/Services/ProviderService.ts";
import type { McpAppCallsShape } from "./McpAppCallsTag.ts";

/**
 * What the call path works with, handed over by `McpAppCallsDeferred.ts` (which resolves the
 * services at boot), so this module imports none of their tags.
 */
export interface McpAppCallsDependencies {
  readonly scope: Scope.Scope;
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly messages: Pick<ProjectionThreadMessageRepositoryShape, "getByMessageId">;
  readonly receipts: Pick<OrchestrationCommandReceiptRepositoryShape, "getByCommandId">;
  readonly snapshots: Pick<ProjectionSnapshotQueryShape, "getThreadShellById">;
  readonly providers: Pick<ProviderServiceShape, "mcpAppRequest">;
}

/** How long a call nobody waits for keeps running, so a reconnecting frame can join it. */
export const MCP_APP_CALL_ABANDON_GRACE_MS = 15_000;
/** How long a settled call's outcome is kept for a retry that comes after it. */
export const MCP_APP_CALL_OUTCOME_TTL_MS = 5 * 60_000;
const MAX_LIMITED_APPS = 512;
const MAX_DETAIL_CHARS = 4_000;

interface Run {
  readonly outcome: Deferred.Deferred<McpAppCallResult, McpAppCallError>;
  fiber: Fiber.Fiber<void> | undefined;
  waiters: number;
  settled: boolean;
  /** Bumped by each wait that ends, so only the last one's grace timer cancels. */
  abandonGeneration: number;
}

const callError = (reason: McpAppCallError["reason"], message: string) =>
  new McpAppCallError({ reason, message });

const runKey = (threadId: string, callId: string) => `${threadId}\u0000${callId}`;

/** The command (and activity) ids of a call: derived from it, so a call is started once. */
export const mcpAppCallIds = (threadId: string, callId: string) => ({
  activityId: EventId.make(`mcp-app-call:${threadId}:${callId}`),
  started: CommandId.make(`mcp-app-call:${threadId}:${callId}:started`),
  settled: CommandId.make(`mcp-app-call:${threadId}:${callId}:settled`),
});

function cut(text: string): string {
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS - 1)}…` : text;
}

function readAppOrigin(
  attachments: ReadonlyArray<ChatFileAttachment | { readonly type: string }> | undefined,
  attachmentId: string,
): McpAppOrigin | undefined {
  for (const attachment of attachments ?? []) {
    if (attachment.type !== "file") continue;
    const file = attachment as ChatFileAttachment;
    if (file.id === attachmentId && file.mcpApp !== undefined) {
      return { server: file.mcpApp.server, tool: file.mcpApp.tool };
    }
  }
  return undefined;
}

export const make = (dependencies: McpAppCallsDependencies): McpAppCallsShape => {
  const { scope, engine, messages, receipts, snapshots, providers } = dependencies;

  const runs = new Map<string, Run>();
  const limiters = new Map<string, ReturnType<typeof createMcpAppCallLimiter>>();
  const limiterFor = (key: string) => {
    let limiter = limiters.get(key);
    if (limiter === undefined) {
      // Oldest first: a Map iterates in insertion order.
      if (limiters.size >= MAX_LIMITED_APPS) limiters.delete(limiters.keys().next().value!);
      limiter = createMcpAppCallLimiter();
      limiters.set(key, limiter);
    }
    return limiter;
  };

  const record = (input: {
    readonly call: McpAppCallInput;
    readonly app: McpAppOrigin;
    readonly turnId: TurnId | null;
    readonly commandId: CommandId;
    readonly status: McpAppCallActivityPayload["status"];
    readonly reason?: McpAppCallError["reason"];
    readonly toolError?: boolean;
    readonly detail?: string;
  }) =>
    Effect.gen(function* () {
      const { call, app } = input;
      const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      const target = call.request.method === "tools/call" ? call.request.name : call.request.uri;
      const payload: McpAppCallActivityPayload = {
        callId: call.callId,
        app,
        attachmentId: call.attachmentId,
        method: call.request.method,
        target,
        status: input.status,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.toolError ? { toolError: true } : {}),
        ...(input.detail === undefined ? {} : { detail: cut(input.detail) }),
      };
      const verb = call.request.method === "tools/call" ? `called ${target}` : `read ${target}`;
      const outcome =
        input.status === "started"
          ? ""
          : input.status === "completed"
            ? input.toolError
              ? " (the tool reported an error)"
              : ""
            : input.reason === "declined"
              ? " (declined)"
              : " (failed)";
      yield* engine.dispatch({
        type: "thread.activity.append",
        commandId: input.commandId,
        threadId: call.threadId,
        activity: {
          id: mcpAppCallIds(call.threadId, call.callId).activityId,
          tone: input.status === "failed" ? "error" : "tool",
          kind: MCP_APP_CALL_ACTIVITY_KIND,
          summary: cut(`App ${app.tool} (${app.server}) ${verb}${outcome}`),
          payload,
          turnId: input.turnId,
          createdAt,
        },
        createdAt,
      });
    });

  /** The app making the call: its snapshot on an assistant message of this thread. */
  const resolveApp = (call: McpAppCallInput) =>
    messages.getByMessageId({ messageId: call.messageId }).pipe(
      Effect.mapError(() => callError("failed", "The node could not read the thread.")),
      Effect.flatMap((message) => {
        const app = Option.isSome(message)
          ? message.value.threadId === call.threadId && message.value.role === "assistant"
            ? readAppOrigin(message.value.attachments, call.attachmentId)
            : undefined
          : undefined;
        return app === undefined
          ? Effect.fail(callError("refused", "This app is not part of this thread."))
          : Effect.succeed(app);
      }),
    );

  const execute = (call: McpAppCallInput) =>
    Effect.gen(function* () {
      const ids = mcpAppCallIds(call.threadId, call.callId);
      const app = yield* resolveApp(call);
      // Started by an earlier process (or an earlier run this process no longer holds): its
      // outcome is unknown here, and it is not run a second time.
      const previous = yield* receipts
        .getByCommandId({ commandId: ids.started })
        .pipe(Effect.mapError(() => callError("failed", "The node could not read the thread.")));
      if (Option.isSome(previous)) {
        return yield* callError(
          "interrupted",
          "This call was already started and its result is lost. It is not run again.",
        );
      }
      const shell = yield* snapshots
        .getThreadShellById(call.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const turnId = Option.isSome(shell) ? (shell.value.latestTurn?.turnId ?? null) : null;
      const recordAs = (
        status: McpAppCallActivityPayload["status"],
        commandId: CommandId,
        extra?: {
          readonly reason?: McpAppCallError["reason"];
          readonly toolError?: boolean;
          readonly detail?: string;
        },
      ) =>
        record({ call, app, turnId, commandId, status, ...extra }).pipe(
          Effect.mapError(() => callError("failed", "The node could not record the call.")),
        );
      yield* recordAs("started", ids.started, {
        ...(call.request.method === "tools/call"
          ? { detail: JSON.stringify(call.request.arguments) }
          : {}),
      });
      const settle = (exit: Exit.Exit<McpAppCallResult, McpAppCallError>) =>
        (Exit.isSuccess(exit)
          ? recordAs("completed", ids.settled, {
              ...(exit.value.result.isError === true ? { toolError: true } : {}),
            })
          : recordAs("failed", ids.settled, {
              reason: Option.match(Cause.findErrorOption(exit.cause), {
                onNone: () => "declined" as const,
                onSome: (error) => error.reason,
              }),
              detail: Option.match(Cause.findErrorOption(exit.cause), {
                onNone: () => "The call was cancelled.",
                onSome: (error) => error.message,
              }),
            })
        ).pipe(Effect.ignore);
      const request = providers.mcpAppRequest;
      return yield* (
        request === undefined
          ? Effect.fail(callError("unavailable", "This node cannot reach an app's MCP server."))
          : request({ threadId: call.threadId, callId: call.callId, app, request: call.request })
      ).pipe(
        Effect.flatMap((result) => {
          const size = mcpAppJsonByteLength(result);
          return size === undefined || size > MCP_APP_MAX_CALL_RESULT_BYTES
            ? Effect.fail(
                callError(
                  "tooLarge",
                  "The result is too large to hand to the app. The call did run.",
                ),
              )
            : Effect.succeed({ result });
        }),
        Effect.onExit((exit) => Effect.uninterruptible(settle(exit))),
      );
    });

  const startRun = (call: McpAppCallInput, key: string, run: Run) =>
    execute(call).pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          run.settled = true;
          yield* Deferred.done(
            run.outcome,
            Exit.isSuccess(exit)
              ? exit
              : Exit.fail(
                  Option.getOrElse(Cause.findErrorOption(exit.cause), () =>
                    callError("declined", "The call was cancelled."),
                  ),
                ),
          );
          // Kept for a retry that arrives after it settled, then forgotten.
          yield* Effect.sleep(MCP_APP_CALL_OUTCOME_TTL_MS).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (runs.get(key) === run) runs.delete(key);
              }),
            ),
            Effect.forkIn(scope),
          );
        }),
      ),
      Effect.asVoid,
      Effect.ignore,
    );

  const wait = (key: string, run: Run) =>
    Effect.suspend(() => {
      run.waiters += 1;
      return Deferred.await(run.outcome);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          run.waiters -= 1;
          run.abandonGeneration += 1;
          if (run.waiters > 0 || run.settled) return Effect.void;
          const generation = run.abandonGeneration;
          // Nobody waits: cancel unless a retry joins within the grace.
          return Effect.sleep(MCP_APP_CALL_ABANDON_GRACE_MS).pipe(
            Effect.andThen(
              Effect.suspend(() =>
                run.waiters === 0 &&
                !run.settled &&
                run.abandonGeneration === generation &&
                run.fiber !== undefined
                  ? Fiber.interrupt(run.fiber)
                  : Effect.void,
              ),
            ),
            Effect.forkIn(scope),
            Effect.asVoid,
          );
        }),
      ),
    );

  const call: McpAppCallsShape["call"] = (input) =>
    Effect.gen(function* () {
      const key = runKey(input.threadId, input.callId);
      const existing = runs.get(key);
      if (existing !== undefined) return yield* wait(key, existing);
      const finish = limiterFor(`${input.threadId}\u0000${input.attachmentId}`).start();
      if (finish === undefined) {
        return yield* callError("rateLimited", "This app is making too many calls. Wait a moment.");
      }
      const run: Run = {
        outcome: yield* Deferred.make<McpAppCallResult, McpAppCallError>(),
        fiber: undefined,
        waiters: 0,
        settled: false,
        abandonGeneration: 0,
      };
      runs.set(key, run);
      run.fiber = yield* startRun(input, key, run).pipe(
        Effect.ensuring(Effect.sync(finish)),
        Effect.forkIn(scope),
      );
      return yield* wait(key, run);
    });

  const cancel: McpAppCallsShape["cancel"] = (input) =>
    Effect.forEach(
      input.callIds,
      (callId) => {
        const run = runs.get(runKey(input.threadId, callId));
        return run?.fiber === undefined || run.settled
          ? Effect.void
          : Fiber.interrupt(run.fiber).pipe(Effect.forkIn(scope), Effect.asVoid);
      },
      { discard: true },
    );

  return { call, cancel };
};
