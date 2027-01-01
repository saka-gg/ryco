/**
 * Does what a connected app asked for (`docs/hub-apps.md`): takes one decoded `HubAppCall`, admits
 * the app as its integration, checks the operation against its access, and answers with the
 * operation's result or with why not. It never fails. Every call leaves one line in the server log:
 * who asked for what, on which project or thread, and how it went, never what was in it.
 *
 * Loaded with the first call a node gets.
 *
 * @module hubApps/handleHubAppCall
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlCapability,
  type AgentControlExternalIntegration,
} from "@ryco/contracts";
import {
  HUB_APP_OPERATION_INPUTS,
  HUB_APP_OPERATION_RESULTS,
  HUB_APP_OPERATIONS,
  HUB_APP_RESULT_MAX_BYTES,
  type HubAppCall,
  type HubAppCallOutcome,
  type HubAppEventsWaitResult,
  type HubAppOperation,
} from "@ryco/contracts/hub-app-calls";
import { Clock, Effect, Schema } from "effect";

import {
  clearQueue,
  createProject,
  readRequest,
  sendMessage,
  startThread,
  stopThread,
  updateProject,
  updateThread,
} from "./hubAppChanges.ts";
import { integrationRequestLog, loggedTargets } from "../agentControl/integrationLog.ts";
import { readCommand, runCommand, stopCommand } from "./hubAppCommands.ts";
import { waitEvents } from "./hubAppEvents.ts";
import { failCall, failureOutcome, HubAppFailure, toHubAppFailure } from "./hubAppFailure.ts";
import {
  listModels,
  listProjects,
  listThreads,
  readChanges,
  readThread,
  searchThreads,
  waitThreads,
} from "./hubAppReads.ts";
import type { HubAppDeps, HubAppRequestContext } from "./hubAppRequest.ts";

const C = AGENT_CONTROL_CAPABILITIES;

type Input<O extends HubAppOperation> = (typeof HUB_APP_OPERATION_INPUTS)[O]["Type"];
type Result<O extends HubAppOperation> = (typeof HUB_APP_OPERATION_RESULTS)[O]["Type"];

/** Any one of these lets the app ask. */
const REQUIRED: Record<HubAppOperation, ReadonlyArray<AgentControlCapability>> = {
  "projects.list": [C.externalListProjects],
  "models.list": [C.externalListProjects],
  "threads.list": [C.externalReadThreads],
  "threads.read": [C.externalReadThreads],
  "threads.search": [C.externalReadThreads],
  "threads.wait": [C.externalReadThreads],
  "threads.changes": [C.externalReadReviews],
  "events.wait": [C.externalReadThreads],
  "threads.start": [C.externalCreateTask],
  "threads.send": [C.externalControlThreads],
  "threads.stop": [C.externalControlThreads],
  "threads.update": [C.externalControlThreads],
  "threads.queue.clear": [C.externalControlThreads],
  "commands.run": [C.externalControlThreads],
  "commands.read": [C.externalControlThreads],
  "commands.stop": [C.externalControlThreads],
  "projects.create": [C.externalManageProjects],
  "projects.update": [C.externalManageProjects],
  "requests.read": [C.externalControlThreads, C.externalManageProjects],
};

/** The operation, its errors in words for the app. */
const told =
  <I, A, E>(operation: (context: HubAppRequestContext, input: I) => Effect.Effect<A, E>) =>
  (context: HubAppRequestContext, input: I): Effect.Effect<A, HubAppFailure> =>
    operation(context, input).pipe(Effect.mapError(toHubAppFailure));

const OPERATIONS: {
  readonly [O in HubAppOperation]: (
    context: HubAppRequestContext,
    input: Input<O>,
  ) => Effect.Effect<Result<O>, HubAppFailure>;
} = {
  "projects.list": told(listProjects),
  "models.list": told(listModels),
  "threads.list": told(listThreads),
  "threads.read": told(readThread),
  "threads.search": told(searchThreads),
  "threads.wait": told(waitThreads),
  "threads.changes": told(readChanges),
  "events.wait": told(waitEvents),
  "threads.start": told(startThread),
  "threads.send": told(sendMessage),
  "threads.stop": told(stopThread),
  "threads.update": told(updateThread),
  "threads.queue.clear": told(clearQueue),
  "commands.run": told(runCommand),
  "commands.read": told(readCommand),
  "commands.stop": told(stopCommand),
  "projects.create": told(createProject),
  "projects.update": told(updateProject),
  "requests.read": told(readRequest),
};

const isOperation = (operation: string): operation is HubAppOperation =>
  Object.hasOwn(HUB_APP_OPERATIONS, operation);

/** An answer is on its way before the Hub gives up on the call. */
const ANSWER_MARGIN_MS = 3_000;
/** Room for the call id and the reply token around the outcome. */
const ENVELOPE_BYTES = 512;
const ISSUE_MAX_CHARS = 600;

const allows = (integration: AgentControlExternalIntegration, operation: HubAppOperation) =>
  REQUIRED[operation].some((capability) => integration.capabilities.includes(capability));

const runOperation = <O extends HubAppOperation>(
  operation: O,
  context: HubAppRequestContext,
  input: unknown,
) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      HUB_APP_OPERATION_INPUTS[operation] as unknown as Schema.Codec<Input<O>>,
    )(input ?? {}).pipe(
      Effect.mapError(
        (error) =>
          new HubAppFailure(
            "invalid",
            `The input does not fit ${operation}: ${error.message.slice(0, ISSUE_MAX_CHARS)}`,
          ),
      ),
    );
    const result = yield* OPERATIONS[operation](context, decoded);
    return yield* Schema.encodeEffect(
      HUB_APP_OPERATION_RESULTS[operation] as unknown as Schema.Codec<Result<O>, unknown>,
    )(result);
  });

const runCall = (deps: HubAppDeps, call: HubAppCall): Effect.Effect<HubAppCallOutcome> =>
  Effect.gen(function* () {
    const { integrationId } = yield* deps.integrations.admitConnectedApp({
      connectionId: call.connection.connectionId,
      name: call.connection.name,
      access: call.access,
    });
    const { operation } = call;
    if (!isOperation(operation)) {
      return yield* failCall(
        "unsupported",
        "This device's Ryco does not know this yet. Update Ryco on the device, then try again.",
      );
    }
    // Counts the request against the app's rate limit, and into the integration's audit.
    const authorized = yield* deps.integrations.authorizeTool({
      integrationId,
      tool: operation,
      brief: operation === "events.wait",
    });
    const { brand } = call.connection;
    const integration = brand === undefined ? authorized : { ...authorized, hubAppBrand: brand };
    if (!allows(integration, operation)) {
      return yield* failCall(
        "refused",
        `This app's access does not include this on this device (${HUB_APP_OPERATIONS[operation].join(" or ")}${
          call.access.role === "viewer" ? ", and the account may only view this device" : ""
        }). Change what the app may do on the Hub, under Apps.`,
      );
    }
    const value = yield* runOperation(
      operation,
      { deps, integration, answerBy: call.expiresAt - ANSWER_MARGIN_MS },
      call.input,
    );
    const outcome: HubAppCallOutcome = { kind: "ok", value };
    return Buffer.byteLength(JSON.stringify(outcome), "utf8") + ENVELOPE_BYTES >
      HUB_APP_RESULT_MAX_BYTES
      ? yield* failCall(
          "failed",
          "The answer is too long to send. Ask for less at once, with a lower limit.",
        )
      : outcome;
  }).pipe(
    Effect.mapError(toHubAppFailure),
    Effect.catchDefect((defect) => Effect.fail(toHubAppFailure(defect))),
    Effect.catch((failure) =>
      (failure.unexpected === undefined
        ? Effect.void
        : // The kind of error only: its message could repeat what the app sent.
          Effect.logWarning("A connected app's request failed", {
            operation: isOperation(call.operation) ? call.operation : "unknown",
            error: failure.unexpected,
          })
      ).pipe(Effect.as(failureOutcome(failure))),
    ),
  );

/** A watching app asks about once a minute, day and night: only a wait that told something counts. */
const isQuietWait = (operation: string, value: unknown): boolean =>
  operation === "events.wait" &&
  (value as HubAppEventsWaitResult).watches.every(
    (watch) => "events" in watch && watch.events.length === 0,
  );

export const handleHubAppCall =
  (deps: HubAppDeps) =>
  (call: HubAppCall): Effect.Effect<HubAppCallOutcome> =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const line = (outcome: string, code?: string) =>
        Effect.gen(function* () {
          const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
          yield* integrationRequestLog({
            via: "app",
            name: call.connection.name,
            connectionId: call.connection.connectionId,
            requestId: call.callId,
            operation: isOperation(call.operation) ? call.operation : "unknown",
            outcome,
            ...(code === undefined ? {} : { code }),
            durationMs,
            ...(yield* loggedTargets(deps.projections, call.input)),
          });
        });
      const outcome = yield* runCall(deps, call).pipe(
        // The Hub gave up on it, or this node is leaving the Hub.
        Effect.onInterrupt(() => line("stopped")),
      );
      if (outcome.kind === "error") yield* line("error", outcome.code);
      else if (!isQuietWait(call.operation, outcome.value)) yield* line("ok");
      return outcome;
    });
