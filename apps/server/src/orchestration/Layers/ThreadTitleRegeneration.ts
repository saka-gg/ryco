/**
 * ThreadTitleRegenerationLive - regenerates a thread's title on demand through the same text
 * generation path, model and word limit as first-turn titles (`threadTitleGeneration.ts`).
 *
 * - One regeneration per thread at a time, across every connection; another request for the same
 *   thread fails `busy` instead of queueing a second model call.
 * - The title is written only while the thread still has the title it had when generation
 *   started (`expectedTitle`, checked by the decider), so a rename made meanwhile stands.
 *
 * @module ThreadTitleRegenerationLive
 */
import {
  type ModelSelection,
  type ProjectId,
  type ServerSettings,
  type ServerSettingsError,
  type ThreadId,
  type ThreadLineage,
  ThreadTitleRegenerationError,
  type ThreadTitleRegenerationErrorReason,
  type ThreadWorkGroup,
  WORK_GROUP_TITLE_MAX_LENGTH,
} from "@ryco/contracts";
import { Cause, Effect, Layer, Option, Schema } from "effect";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { DELEGATED_THREAD_RELATIONSHIP } from "../threadLineage.ts";
import { serverCommandId } from "../commandOrigin.ts";
import { TextGeneration, type TextGenerationShape } from "../../textGeneration/TextGeneration.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  ThreadTitleRegeneration,
  type ThreadTitleRegenerationShape,
} from "../Services/ThreadTitleRegeneration.ts";
import {
  applyGeneratedThreadTitle,
  buildThreadTitleConversation,
  buildWorkGroupTitleMessage,
  readyTextGenerationSelection,
  TITLE_CONTEXT_LATEST_USER_MESSAGES,
  TITLE_CONTEXT_MESSAGE_CHARS,
} from "../threadTitleGeneration.ts";

/** What a regeneration reads and writes; the layer wires the node's services in. */
export interface ThreadTitleRegenerationDeps {
  readonly readThread: (threadId: ThreadId) => Effect.Effect<
    Option.Option<{
      readonly title: string;
      readonly projectId: ProjectId;
      readonly worktreePath: string | null;
      readonly lineage?: ThreadLineage | null | undefined;
      readonly workGroup?: ThreadWorkGroup | undefined;
    }>,
    ProjectionRepositoryError
  >;
  readonly readProject: (
    projectId: ProjectId,
  ) => Effect.Effect<
    Option.Option<{ readonly id: ProjectId; readonly workspaceRoot: string }>,
    ProjectionRepositoryError
  >;
  /** The thread's user messages, oldest first; its first and latest ones suffice. */
  readonly readUserMessages: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<string>, ProjectionRepositoryError>;
  readonly getSettings: Effect.Effect<
    Pick<ServerSettings, "textGenerationModelSelection" | "threadTitleMaxWords">,
    ServerSettingsError
  >;
  /** The selection that can generate now, or null when no provider can. */
  readonly readySelection: (selection: ModelSelection) => Effect.Effect<ModelSelection | null>;
  readonly generateThreadTitle: TextGenerationShape["generateThreadTitle"];
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
}

const fail = (reason: ThreadTitleRegenerationErrorReason, message: string) =>
  Effect.fail(new ThreadTitleRegenerationError({ reason, message }));

/** Keeps the reason a step already gave; anything else failed the regeneration. */
const asRegenerationError =
  (message: string) =>
  (cause: Cause.Cause<unknown>): Effect.Effect<never, ThreadTitleRegenerationError> => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause as Cause.Cause<never>);
    const failure = cause.reasons.find(Cause.isFailReason)?.error;
    if (Schema.is(ThreadTitleRegenerationError)(failure)) return Effect.fail(failure);
    return Effect.logWarning("thread title regeneration failed", {
      cause: Cause.pretty(cause),
    }).pipe(
      Effect.andThen(
        fail(
          "failed",
          failure instanceof Error && failure.message.length > 0
            ? `${message}: ${failure.message}`
            : `${message}.`,
        ),
      ),
    );
  };

export function makeThreadTitleRegeneration(
  deps: ThreadTitleRegenerationDeps,
): ThreadTitleRegenerationShape {
  const running = new Set<ThreadId>();

  const generate = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = Option.getOrUndefined(yield* deps.readThread(threadId));
      if (!thread) return yield* fail("thread-unavailable", "This thread no longer exists.");
      const conversation = buildThreadTitleConversation(yield* deps.readUserMessages(threadId));
      if (conversation === null) {
        return yield* fail(
          "no-messages",
          "This thread has no message to name it from yet. Send one first.",
        );
      }
      const settings = yield* deps.getSettings;
      const modelSelection = yield* deps.readySelection(settings.textGenerationModelSelection);
      if (modelSelection === null) {
        return yield* fail(
          "provider-unavailable",
          "No text generation provider can run right now. Check the providers in Settings.",
        );
      }
      const project = Option.getOrUndefined(yield* deps.readProject(thread.projectId));
      const generated = yield* deps.generateThreadTitle({
        cwd:
          resolveThreadWorkspaceCwd({ thread, projects: project ? [project] : [] }) ??
          process.cwd(),
        message: conversation.message,
        ...(conversation.conversation ? { context: "conversation" as const } : {}),
        maxWords: settings.threadTitleMaxWords,
        modelSelection,
      });
      if (generated.title === thread.title) return { title: thread.title, applied: true };
      const applied = yield* applyGeneratedThreadTitle(deps.engine, {
        threadId,
        title: generated.title,
        expectedTitle: thread.title,
      });
      if (applied) return { title: generated.title, applied };
      // Renamed meanwhile: report the name that stands.
      const current = Option.getOrUndefined(yield* deps.readThread(threadId));
      return { title: current?.title ?? thread.title, applied };
    }).pipe(Effect.catchCause(asRegenerationError("Could not generate a new title")));

  const regenerate: ThreadTitleRegenerationShape["regenerate"] = (threadId) =>
    Effect.suspend(() => {
      if (running.has(threadId)) {
        return fail("busy", "A new title is already being generated for this thread.");
      }
      running.add(threadId);
      return generate(threadId).pipe(Effect.ensuring(Effect.sync(() => running.delete(threadId))));
    });

  const naming = new Set<ThreadId>();

  /** The delegated thread's topmost parent on this node, which may itself be missing. */
  const readGroupRoot = Effect.fn("readGroupRoot")(function* (threadId: ThreadId) {
    const visited = new Set<ThreadId>();
    let rootId = threadId;
    let root = Option.getOrUndefined(yield* deps.readThread(rootId));
    while (root?.lineage?.relationship === DELEGATED_THREAD_RELATIONSHIP && !visited.has(rootId)) {
      visited.add(rootId);
      const parentId = root.lineage.parentThreadId;
      const parent = Option.getOrUndefined(yield* deps.readThread(parentId));
      if (parent === undefined) break;
      rootId = parentId;
      root = parent;
    }
    return root === undefined ? null : { threadId: rootId, thread: root };
  });

  const nameWorkGroup: ThreadTitleRegenerationShape["nameWorkGroup"] = ({ threadId, others }) =>
    Effect.gen(function* () {
      const root = yield* readGroupRoot(threadId);
      if (root === null || others.length === 0) return;
      const { workGroup } = root.thread;
      if (workGroup?.title || workGroup?.customTitle || workGroup?.startedBy) return;
      if (naming.has(root.threadId)) return;
      naming.add(root.threadId);
      yield* Effect.gen(function* () {
        const settings = yield* deps.getSettings;
        const modelSelection = yield* deps.readySelection(settings.textGenerationModelSelection);
        if (modelSelection === null) return;
        const project = Option.getOrUndefined(yield* deps.readProject(root.thread.projectId));
        const generated = yield* deps.generateThreadTitle({
          cwd:
            resolveThreadWorkspaceCwd({
              thread: root.thread,
              projects: project ? [project] : [],
            }) ?? process.cwd(),
          message: buildWorkGroupTitleMessage(
            {
              title: root.thread.title,
              userMessages: yield* deps.readUserMessages(root.threadId),
            },
            others,
          ),
          context: "group",
          maxWords: settings.threadTitleMaxWords,
          modelSelection,
        });
        const title = generated.title
          .replace(/\p{Cc}+/gu, " ")
          .slice(0, WORK_GROUP_TITLE_MAX_LENGTH)
          .trim();
        if (title.length === 0) return;
        yield* deps.engine.dispatch({
          type: "thread.work-group.record",
          commandId: serverCommandId("work-group-title"),
          threadId: root.threadId,
          title,
        });
      }).pipe(Effect.ensuring(Effect.sync(() => naming.delete(root.threadId))));
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("work group title generation failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
      ),
    );

  return { regenerate, nameWorkGroup };
}

export const make = Effect.gen(function* () {
  const projections = yield* ProjectionSnapshotQuery;
  const engine = yield* OrchestrationEngineService;
  const textGeneration = yield* TextGeneration;
  const serverSettings = yield* ServerSettingsService;
  // Optional: without provider snapshots, generation runs on the configured provider as set.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry);

  return makeThreadTitleRegeneration({
    readThread: projections.getThreadShellById,
    readProject: projections.getProjectShellById,
    readUserMessages: (threadId) =>
      projections.getThreadTitleMessages
        ? projections.getThreadTitleMessages({
            threadId,
            latest: TITLE_CONTEXT_LATEST_USER_MESSAGES,
            maxChars: TITLE_CONTEXT_MESSAGE_CHARS,
          })
        : // Fakes without the narrow query: every user message of the full thread, which
          // `buildThreadTitleConversation` narrows to the first and latest the same way.
          projections.getThreadDetailById(threadId).pipe(
            Effect.map((detail) =>
              Option.match(detail, {
                onNone: () => [],
                onSome: (thread) =>
                  thread.messages
                    .filter((message) => message.role === "user")
                    .map((message) => message.text),
              }),
            ),
          ),
    getSettings: serverSettings.getSettings,
    readySelection: (selection) => readyTextGenerationSelection(providerRegistry, selection),
    generateThreadTitle: textGeneration.generateThreadTitle,
    engine,
  });
});

export const ThreadTitleRegenerationLive = Layer.effect(ThreadTitleRegeneration, make);
