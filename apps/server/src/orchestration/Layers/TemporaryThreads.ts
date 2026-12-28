/**
 * Temporary chats on the boot path are wiring only: the runtime (`temporaryThreadRuntime.ts`) and
 * the erasure (`temporaryThreadErase.ts`) load behind `import()` once commands are ready, so they
 * stay off the boot closure (serverBundleBoundaries.test.ts).
 *
 * @module TemporaryThreads
 */
import type { ThreadId } from "@ryco/contracts";
import { getEffectiveSettlementTimestamp } from "@ryco/shared/threadSettlement";
import type { TemporaryThreadState } from "@ryco/shared/temporaryThread";
import { Cause, Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { checkpointRefForThreadTurn } from "../../checkpointing/Utils.ts";
import { CheckpointStore } from "../../checkpointing/Services/CheckpointStore.ts";
import { readLifecycleMarker, writeLifecycleMarker } from "../../persistence/lifecycleMarkers.ts";
import { ProviderEventLoggers } from "../../provider/Layers/ProviderEventLoggers.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { ProviderSessionDirectory } from "../../provider/Services/ProviderSessionDirectory.ts";
import { ServerRuntimeStartup } from "../../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { TerminalManager } from "../../terminal/Services/Manager.ts";
import { currentCommandReadModel } from "../currentCommandReadModel.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { ThreadDeletionReactor } from "../Services/ThreadDeletionReactor.ts";
import type { ProviderConversation } from "../temporaryThreadErase.ts";
import { nodeAutoSettleAfterDays, threadShellSettlementInput } from "../threadSettlementInput.ts";
import { ThreadViewersService } from "../ThreadViewers.ts";

/** Until when the last process was alive, noted while a chat could be closed. */
const ALIVE_MARKER = "temporary-threads-alive-at";
/** A thread's provider conversations so far: a handoff to another provider leaves one behind. */
const conversationsMarker = (threadId: ThreadId) => `temporary-thread-conversations:${threadId}`;
/** How long an erasure waits for the deleted thread's session and terminals to end. */
const CLEANUP_TIMEOUT = "30 seconds";
/** A provider that has to start its CLI for it gets this long to delete a conversation. */
const DELETE_CONVERSATION_TIMEOUT = "45 seconds";

const parseConversations = (stored: string | undefined): ReadonlyArray<ProviderConversation> => {
  try {
    const parsed: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(parsed) ? (parsed as ReadonlyArray<ProviderConversation>) : [];
  } catch {
    return [];
  }
};

const readCwd = (runtimePayload: unknown): string | undefined =>
  typeof runtimePayload === "object" &&
  runtimePayload !== null &&
  "cwd" in runtimePayload &&
  typeof runtimePayload.cwd === "string"
    ? runtimePayload.cwd
    : undefined;

export const TemporaryThreadsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    const snapshots = yield* ProjectionSnapshotQuery;
    const startup = yield* ServerRuntimeStartup;
    const settings = yield* ServerSettingsService;
    const viewers = yield* ThreadViewersService;
    const directory = yield* ProviderSessionDirectory;
    const providers = yield* ProviderService;
    const loggers = yield* ProviderEventLoggers;
    const checkpoints = yield* CheckpointStore;
    const terminals = yield* TerminalManager;
    const deletions = yield* ThreadDeletionReactor;
    const sql = yield* SqlClient.SqlClient;

    const withSql = Effect.provideService(SqlClient.SqlClient, sql);

    /** What the thread's provider session is now, as its driver needs it to delete it. */
    const currentConversation = (threadId: ThreadId) =>
      directory.getBinding(threadId).pipe(
        Effect.map((binding): ProviderConversation | null => {
          const { providerInstanceId, resumeCursor, runtimePayload } = Option.getOrElse(
            binding,
            () => ({ providerInstanceId: undefined, resumeCursor: null, runtimePayload: null }),
          );
          if (providerInstanceId === undefined || resumeCursor == null) return null;
          const cwd = readCwd(runtimePayload);
          return { instanceId: providerInstanceId, resumeCursor, ...(cwd ? { cwd } : {}) };
        }),
      );
    const notedConversations = (threadId: ThreadId) =>
      readLifecycleMarker(conversationsMarker(threadId)).pipe(
        withSql,
        Effect.map((stored) => parseConversations(Option.getOrUndefined(stored))),
      );
    /** The cursor also counts turns: only another session is another conversation. */
    const sessionKey = (conversation: ProviderConversation) => {
      const cursor = conversation.resumeCursor as Readonly<Record<string, unknown>>;
      return JSON.stringify([
        conversation.instanceId,
        cursor["resume"] ?? cursor["threadId"] ?? cursor["sessionId"] ?? cursor,
      ]);
    };

    const run = Effect.gen(function* () {
      const [
        { makeTemporaryThreads, runTemporaryThreads, TemporaryThreadError },
        { makeThreadErasure, ThreadErasureError },
        { readStatisticsThreadPartial },
        { emptyFolderEntries },
        { isChatFolderNameOf },
        { storageLifecycleLock },
        { rmdir, unlink },
        path,
      ] = yield* Effect.promise(() =>
        Promise.all([
          import("../temporaryThreadRuntime.ts"),
          import("../temporaryThreadErase.ts"),
          import("../../statistics/statisticsRows.ts"),
          import("../../project/chatFolderCleanup.ts"),
          import("../../project/chatFolderNames.ts"),
          import("../../storage/lifecycle.ts"),
          import("node:fs/promises"),
          import("node:path"),
        ]),
      );

      const erasure = makeThreadErasure(sql, {
        awaitCleanup: (threadId, deletionSequence) =>
          Effect.gen(function* () {
            // A deletion from before this process started has no session or terminal left here.
            if (deletionSequence > engine.bootSequence) {
              yield* deletions.drainThrough(deletionSequence).pipe(
                Effect.timeoutOrElse({
                  duration: CLEANUP_TIMEOUT,
                  orElse: () =>
                    Effect.fail(
                      new ThreadErasureError({ step: "cleanup", cause: "The session still ends." }),
                    ),
                }),
              );
            }
            yield* terminals
              .close({ threadId, deleteHistory: true })
              .pipe(Effect.mapError((cause) => new ThreadErasureError({ step: "cleanup", cause })));
          }),
        readThreadUsage: readStatisticsThreadPartial,
        conversations: (threadId) =>
          Effect.gen(function* () {
            const noted = yield* notedConversations(threadId);
            const current = yield* currentConversation(threadId);
            return [
              ...new Map(
                [...noted, ...(current === null ? [] : [current])].map(
                  (conversation) => [sessionKey(conversation), conversation] as const,
                ),
              ).values(),
            ];
          }).pipe(
            Effect.mapError((cause) => new ThreadErasureError({ step: "conversation", cause })),
          ),
        deleteConversation: (conversation) =>
          (providers.deleteConversation?.(conversation) ?? Effect.void).pipe(
            Effect.timeout(DELETE_CONVERSATION_TIMEOUT),
            Effect.mapError((cause) => new ThreadErasureError({ step: "conversation", cause })),
          ),
        removeProviderLogs: (threadId) =>
          Effect.forEach(
            [loggers.native, loggers.canonical],
            (logger) => logger?.removeThread?.(threadId) ?? Effect.void,
            { discard: true },
          ),
        checkpointRefs: (threadId, turns) =>
          Array.from({ length: turns + 1 }, (_, turn) =>
            checkpointRefForThreadTurn(threadId, turn),
          ),
        deleteCheckpointRefs: ({ cwd, checkpointRefs }) =>
          Effect.gen(function* () {
            // A checkout or repository that is gone took its refs along.
            if (!(yield* checkpoints.isGitRepository(cwd))) return;
            yield* checkpoints.deleteCheckpointRefs({ cwd, checkpointRefs });
          }).pipe(
            Effect.mapError((cause) => new ThreadErasureError({ step: "checkpoints", cause })),
          ),
        removeEmptyChatFolder: ({ projectId, folder }) =>
          isChatFolderNameOf(folder, projectId)
            ? storageLifecycleLock
                .withPermit(
                  Effect.tryPromise(async () => {
                    const entries = await emptyFolderEntries(folder);
                    if (entries === null) return;
                    for (const entry of entries) await unlink(path.join(folder, entry));
                    // Refuses a folder that gained an entry meanwhile.
                    await rmdir(folder);
                  }),
                )
                .pipe(Effect.ignore)
            : Effect.void,
      });

      const failed = (step: "read" | "dispatch" | "note" | "erase") => (cause: unknown) =>
        new TemporaryThreadError({ step, cause });
      const temporaryThreads = makeTemporaryThreads({
        readModel: currentCommandReadModel(engine, snapshots).pipe(Effect.mapError(failed("read"))),
        readShell: (threadId) =>
          snapshots.getThreadShellById(threadId).pipe(Effect.mapError(failed("read"))),
        describe: (shell, nowMs) =>
          settings.getSettings.pipe(
            Effect.mapError(failed("read")),
            Effect.map((current): TemporaryThreadState => {
              const input = {
                ...threadShellSettlementInput(shell, new Date(nowMs).toISOString()),
                autoSettleAfterDays: nodeAutoSettleAfterDays(current),
              };
              return {
                ...input,
                temporary: shell.temporary,
                hasQueuedFollowUps: input.hasLocalQueuedMessage,
                settledAt: getEffectiveSettlementTimestamp(input),
              };
            }),
          ),
        isViewed: viewers.isViewed,
        dispatch: (command) => engine.dispatch(command).pipe(Effect.mapError(failed("dispatch"))),
        noteConversation: (threadId) =>
          Effect.gen(function* () {
            const current = yield* currentConversation(threadId);
            if (current === null) return;
            const noted = yield* notedConversations(threadId);
            if (noted.some((entry) => sessionKey(entry) === sessionKey(current))) return;
            yield* writeLifecycleMarker(
              conversationsMarker(threadId),
              JSON.stringify([...noted, current]),
            ).pipe(withSql);
          }).pipe(Effect.mapError(failed("note"))),
        overwriteFreedSpace: (on) =>
          erasure.overwriteFreedSpace(on).pipe(Effect.mapError(failed("erase"))),
        emptyLog: erasure.emptyLog.pipe(Effect.mapError(failed("erase"))),
        erase: (threadId, options) =>
          erasure.erase(threadId, options).pipe(
            Effect.tap((outcome) =>
              outcome === "erased"
                ? sql`DELETE FROM lifecycle_markers WHERE key = ${conversationsMarker(threadId)}`
                : Effect.void,
            ),
            Effect.mapError(failed("erase")),
          ),
        alive: {
          read: readLifecycleMarker(ALIVE_MARKER).pipe(
            withSql,
            Effect.map((stored) => {
              const atMs = Date.parse(Option.getOrElse(stored, () => ""));
              return Number.isFinite(atMs) ? atMs : null;
            }),
            Effect.mapError(failed("read")),
          ),
          write: (atMs) =>
            writeLifecycleMarker(ALIVE_MARKER, new Date(atMs).toISOString()).pipe(
              withSql,
              Effect.mapError(failed("note")),
            ),
        },
        // Unique per process start: command ids must never repeat a spent one.
        bootId: `${engine.bootSequence}-${crypto.randomUUID().slice(0, 8)}`,
      });
      return yield* runTemporaryThreads(
        temporaryThreads,
        engine.streamDomainEvents,
        viewers.onChange,
      );
    });

    yield* Effect.forkScoped(
      startup.awaitCommandReady.pipe(
        Effect.andThen(run),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("temporary chats are no longer deleted", {
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    );
  }),
);
