/**
 * `events.wait`: holds an app's request until something happened in what it watches
 * (`docs/hub-apps.md`). What happened follows from the watch's cursor alone
 * (`hubAppEventState.ts`); this reads where things stand, and wakes when they may have changed.
 *
 * @module hubApps/hubAppEvents
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  type OrchestrationEvent,
  type OrchestrationThreadShell,
} from "@ryco/contracts";
import {
  HUB_APP_EVENT_TEXT_MAX_CHARS,
  HUB_APP_EVENTS,
  HUB_APP_WAIT_MAX_SECONDS,
  type HubAppCallErrorCode,
  type HubAppEvent,
  type HubAppEventName,
  type HubAppEventsWaitInput,
  type HubAppEventsWaitResult,
  type HubAppThread,
  type HubAppWatch,
} from "@ryco/contracts/hub-app-calls";
import { truncateUnicodeSafe } from "@ryco/shared/String";
import { Clock, Duration, Effect, Option } from "effect";

import {
  waitUntil,
  wakeOnStream,
  wakeOnSubscription,
  type WaitWakeSource,
} from "../agentControl/eventDrivenWait.ts";
import { readScopedShellSnapshot } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { isThreadWaitWakeEvent } from "../orchestration/threadWaitWakeEvents.ts";
import { findRequest, isTerminal, toRequest } from "./hubAppChanges.ts";
import {
  decodePosition,
  encodePosition,
  eventIdOf,
  fitsCursor,
  markOf,
  threadChangesSince,
  type WatchPosition,
} from "./hubAppEventState.ts";
import { failCall, failureOutcome, toHubAppFailure } from "./hubAppFailure.ts";
import {
  allowsThread,
  boundedWaitMs,
  requireThread,
  resolveProject,
  viewThread,
  type HubAppRequestContext,
} from "./hubAppRequest.ts";

/**
 * A change is looked at again this much later and told as it stands then: a turn that ends and at
 * once goes on, or an approval answered as it appears, is nothing to wake an assistant for.
 */
const SETTLE_MS = 1_000;
/** Minimum spacing of woken looks: a watched project may have many threads. */
const LOOK_SPACING_MS = 1_000;

/** What changes how a thread stands for an app, and does not end a wait for its turn. */
const ATTENTION_EVENTS: ReadonlySet<OrchestrationEvent["type"]> = new Set([
  "thread.queue-held",
  "thread.queue-entry-failed",
  "thread.usage-limit-set",
  "thread.proposed-plan-upserted",
]);

const ENDING_CODES: ReadonlySet<HubAppCallErrorCode> = new Set([
  "invalid",
  "not-found",
  "ambiguous",
  "refused",
]);

const wants = (watch: HubAppWatch, event: HubAppEventName): boolean =>
  (watch.events ?? HUB_APP_EVENTS).includes(event);

const cut = (text: string): string => truncateUnicodeSafe(text, HUB_APP_EVENT_TEXT_MAX_CHARS);
/** Many events fit into one answer, whatever their threads are called. */
const short = (thread: HubAppThread): HubAppThread => ({
  ...thread,
  title: cut(thread.title),
  project: { ...thread.project, title: cut(thread.project.title) },
  branch: thread.branch === null ? null : cut(thread.branch),
});

const checkWatch = (context: HubAppRequestContext, watch: HubAppWatch) => {
  const named = [watch.threadIds, watch.project, watch.requestIds].filter(
    (target) => target !== undefined,
  );
  if (named.length !== 1) {
    return failCall(
      "invalid",
      "A watch names threads, a project or requests: exactly one of them.",
    );
  }
  const { capabilities } = context.integration;
  return watch.requestIds === undefined ||
    capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalControlThreads) ||
    capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalManageProjects)
    ? Effect.void
    : failCall(
        "refused",
        "This app may not ask for changes on this device, so it has no requests to watch.",
      );
};

interface Look {
  readonly events: ReadonlyArray<HubAppEvent>;
  readonly position: WatchPosition;
  readonly truncated: boolean;
}

const watchedThreads = (context: HubAppRequestContext, watch: HubAppWatch) =>
  Effect.gen(function* () {
    if (watch.threadIds !== undefined) {
      return yield* Effect.forEach([...new Set(watch.threadIds)], (threadId) =>
        requireThread(context, threadId),
      );
    }
    const project = yield* resolveProject(context, watch.project!);
    const { threads } = yield* readScopedShellSnapshot(context.deps.projections, {
      projectIds: [project.id],
    });
    return threads.filter(
      (thread: OrchestrationThreadShell) =>
        thread.archivedAt === null && allowsThread(context.integration, thread),
    );
  });

const lookAtThreads = (
  context: HubAppRequestContext,
  watch: HubAppWatch,
  from: WatchPosition | null,
) =>
  Effect.gen(function* () {
    const threads = yield* watchedThreads(context, watch);
    const asking = threads.filter((thread) => thread.hasPendingUserInput).map(({ id }) => id);
    const { getNewestInputRequests } = context.deps.projections;
    const { changes, position, truncated } = threadChangesSince({
      threads,
      questions:
        asking.length === 0 || getNewestInputRequests === undefined
          ? new Map()
          : yield* getNewestInputRequests(asking),
      from,
      tellCurrent: watch.threadIds !== undefined,
      wanted: (event) => wants(watch, event),
      now: yield* Clock.currentTimeMillis,
    });
    if (!fitsCursor(position)) {
      return yield* failCall(
        "refused",
        "Too many threads of this project work or wait at once to watch them all. Watch the ones you need by themselves.",
      );
    }
    const events = yield* Effect.forEach(changes, ({ thread, ...change }) =>
      Effect.map(viewThread(context, thread), (view): HubAppEvent => ({
        ...change,
        thread: short(view),
      })),
    );
    return { events, position, truncated } satisfies Look;
  });

const lookAtRequests = (
  context: HubAppRequestContext,
  requestIds: ReadonlyArray<string>,
  watch: HubAppWatch,
  from: WatchPosition | null,
) =>
  Effect.gen(function* () {
    const told = new Set<string>();
    const events: Array<HubAppEvent> = [];
    for (const requestId of new Set(requestIds)) {
      const found = yield* findRequest(context, requestId);
      if (Option.isNone(found)) {
        return yield* failCall(
          "not-found",
          `This app made no request "${requestId}" on this device.`,
        );
      }
      const proposal = found.value;
      if (!isTerminal(proposal)) continue;
      const mark = markOf(proposal.proposalId);
      told.add(mark);
      if (from?.waiting.has(mark) === true || !wants(watch, "request.decided")) continue;
      const { state, message, thread } = yield* toRequest(context, proposal);
      if (state === "waiting") continue;
      events.push({
        eventId: eventIdOf("decided", proposal.proposalId),
        event: "request.decided",
        at: proposal.updatedAt,
        thread: thread === null ? null : short(thread),
        request: { requestId: proposal.requestId, state, message: cut(message) },
      });
    }
    const position = {
      at: yield* Clock.currentTimeMillis,
      working: new Set<string>(),
      waiting: told,
      finished: new Set<string>(),
    };
    return { events, position, truncated: false } satisfies Look;
  });

const look = (context: HubAppRequestContext, watch: HubAppWatch, from: WatchPosition | null) =>
  checkWatch(context, watch).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        watch.requestIds === undefined
          ? lookAtThreads(context, watch, from)
          : lookAtRequests(context, watch.requestIds, watch, from),
      ),
    ),
    Effect.mapError(toHubAppFailure),
    Effect.result,
    // Only what will not get better ends a watch; anything else fails the wait, to be tried again.
    Effect.flatMap((result) =>
      result._tag === "Failure" && !ENDING_CODES.has(result.failure.code)
        ? Effect.fail(result.failure)
        : Effect.succeed(result),
    ),
  );

const wakeSources = (
  { deps, integration }: HubAppRequestContext,
  watches: ReadonlyArray<HubAppWatch>,
): ReadonlyArray<WaitWakeSource> => {
  const ids = new Set<string>(watches.flatMap(({ threadIds }) => threadIds ?? []));
  const anyThread = watches.some(({ project }) => project !== undefined);
  return [
    // Blocking the app, turning connected apps off or taking a project away ends the watch.
    wakeOnSubscription(
      deps.integrations.subscribeChanges,
      (changed) => changed === integration.integrationId,
    ),
    ...(ids.size === 0 && !anyThread
      ? []
      : [
          wakeOnStream(
            deps.domainEvents.subscribeDomainEvents,
            (event: OrchestrationEvent) =>
              event.aggregateKind === "thread" &&
              (anyThread || ids.has(event.aggregateId)) &&
              (isThreadWaitWakeEvent(event) || ATTENTION_EVENTS.has(event.type)),
          ),
        ]),
    ...(watches.every(({ requestIds }) => requestIds === undefined)
      ? []
      : [
          wakeOnSubscription(
            deps.proposalEvents.subscribe,
            ({ proposal }) =>
              proposal.principal.kind === "external-integration" &&
              proposal.principal.integrationId === integration.integrationId,
          ),
        ]),
  ];
};

export const waitEvents = (context: HubAppRequestContext, input: HubAppEventsWaitInput) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const places = input.watches.map((watch) => {
      const from = watch.cursor == null ? null : decodePosition(watch.cursor);
      return {
        watch,
        from,
        // Also for a cursor nobody can read: what came before it is unknown.
        truncated: watch.cursor != null && from === null,
      };
    });

    const lookAtAll = Effect.gen(function* () {
      const current = {
        ...context,
        integration: yield* deps.integrations.revalidate(integration.integrationId),
      };
      return yield* Effect.forEach(
        places,
        (place) =>
          Effect.map(look(current, place.watch, place.from), (result) => ({
            place,
            result,
          })),
        { concurrency: 4 },
      );
    });
    type Looks = Effect.Success<typeof lookAtAll>;
    const happened = (looks: Looks): boolean =>
      looks.some(
        ({ place, result }) =>
          result._tag === "Failure" || result.success.events.length > 0 || place.truncated,
      );

    const { value: looks } = yield* waitUntil({
      sources: wakeSources(context, input.watches),
      timeoutMs: yield* boundedWaitMs(
        context,
        (input.timeoutSeconds ?? HUB_APP_WAIT_MAX_SECONDS) * 1_000,
      ),
      wakeSpacingMs: LOOK_SPACING_MS,
      check: Effect.gen(function* () {
        let found = yield* lookAtAll;
        if (happened(found) && input.timeoutSeconds !== 0) {
          yield* Effect.sleep(Duration.millis(yield* boundedWaitMs(context, SETTLE_MS)));
          found = yield* lookAtAll;
        }
        if (happened(found)) return { done: true, value: found };
        // Nothing to tell: what this look saw is where the next one starts.
        for (const { place, result } of found) {
          if (result._tag === "Success") place.from = result.success.position;
        }
        return { done: false, value: found };
      }),
    });

    return {
      watches: looks.map(({ place: { watch, truncated }, result }) => {
        if (result._tag === "Failure") {
          const { code, message } = failureOutcome(result.failure) as {
            readonly code: typeof result.failure.code;
            readonly message: string;
          };
          return { watchId: watch.watchId, error: { code, message } };
        }
        return {
          watchId: watch.watchId,
          events: result.success.events,
          cursor: encodePosition(result.success.position),
          truncated: truncated || result.success.truncated,
        };
      }),
    } satisfies HubAppEventsWaitResult;
  });
