/**
 * Reads of a linked node's threads and projects over its link (`NodeLinks.withPeer`), shaped
 * like this node's own reads so the Agent Control tools, the validator, execution and the
 * completion-return worker share them (`docs/plans/2026-12-12-linked-nodes.md`).
 *
 * Only the target's public RPCs are called, at the link's role: the target's
 * `RpcAccessPolicy` decides each call exactly as for an app.
 *
 * @module agentControl/linkedNodeReads
 */
import {
  ORCHESTRATION_WS_METHODS,
  type OrchestrationProjectShell,
  type OrchestrationThreadHistoryError,
  type OrchestrationThreadShell,
  type ThreadId,
} from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import { Effect, Option, Stream } from "effect";

import type { NodeLinkRpcClient } from "../nodeLinks/NodeLinksService.ts";
import { PersistenceSqlError } from "../persistence/Errors.ts";
import type { ThreadReadSource } from "./Mcp/threadReads.ts";

/** A short, safe description of why a call to a linked node failed. */
export const describeLinkedNodeFailure = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const tag = "_tag" in error && typeof error._tag === "string" ? error._tag : undefined;
    const message =
      "message" in error && typeof error.message === "string" && error.message.trim() !== ""
        ? error.message.trim()
        : "detail" in error && typeof error.detail === "string"
          ? error.detail.trim()
          : undefined;
    if (tag === "RpcClientError") return `the connection failed (${message ?? "no answer"})`;
    if (message !== undefined) return message.slice(0, 300);
    if (tag !== undefined) return tag;
  }
  return String(error).slice(0, 300);
};

/** The named threads' shells on the linked node; unknown and deleted ids are left out. */
export const linkedThreadShells = (client: NodeLinkRpcClient, threadIds: ReadonlyArray<ThreadId>) =>
  client[ORCHESTRATION_WS_METHODS.getThreadShells]({ threadIds }).pipe(
    Effect.map((result) => result.threads),
  );

export const linkedThreadShell = (client: NodeLinkRpcClient, threadId: ThreadId) =>
  linkedThreadShells(client, [threadId]).pipe(
    Effect.map((threads) => Option.fromNullishOr(threads.find((thread) => thread.id === threadId))),
  );

export interface LinkedShell {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  /** Empty unless the threads were asked for. */
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
}

/**
 * The linked node's shell, from the first snapshot of its shell stream: the projects only (the
 * paged snapshot's header, before any thread), or the threads as well. Archived threads come as
 * full shells only when `archived` asks for them. A node that predates paged snapshots sends one
 * `snapshot` item, read the same way.
 */
export const linkedShell = (
  client: NodeLinkRpcClient,
  options: { readonly threads: boolean; readonly archived: boolean },
) =>
  client[ORCHESTRATION_WS_METHODS.subscribeShell]({
    snapshotDelivery: "paged",
    ...(options.archived ? {} : { archivedThreads: "stub" as const }),
  }).pipe(
    // A kind a node newer than this one added is skipped.
    Stream.filter((item) => !isUnknownUnionMember(item)),
    Stream.takeUntil(
      (item) =>
        !isUnknownUnionMember(item) &&
        (item.kind === "snapshot" ||
          item.kind === "snapshot-end" ||
          (!options.threads && item.kind === "snapshot-begin")),
    ),
    Stream.runCollect,
    Effect.flatMap((items) => {
      let projects: ReadonlyArray<OrchestrationProjectShell> | null = null;
      const threads: Array<OrchestrationThreadShell> = [];
      for (const item of items) {
        if (isUnknownUnionMember(item)) continue;
        if (item.kind === "snapshot") {
          return Effect.succeed<LinkedShell>({
            projects: item.snapshot.projects,
            threads: options.threads ? item.snapshot.threads : [],
          });
        }
        if (item.kind === "snapshot-begin") projects = item.projects;
        if (item.kind === "snapshot-threads" && options.threads) threads.push(...item.threads);
      }
      return projects === null
        ? Effect.fail(new Error("The linked node closed its shell stream before its snapshot."))
        : Effect.succeed<LinkedShell>({ projects, threads });
    }),
  );

const remoteReadError = (
  operation: string,
  error: unknown,
  onProblem?: (detail: string) => void,
) => {
  const detail = describeLinkedNodeFailure(error);
  onProblem?.(detail);
  return new PersistenceSqlError({ operation: `LinkedNode.${operation}`, detail });
};

/** A thread history error passes through, so the readers word it as they do here. */
export const isHistoryError = (error: unknown): error is OrchestrationThreadHistoryError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "OrchestrationThreadHistoryError";

/**
 * The linked node's threads as a `ThreadReadSource`, so `ryco_read_thread`, `ryco_inspect_thread`
 * and `ryco_wait_threads` read them with this node's own formatting. `onProblem` hears every
 * failure that was not the thread's own (a broken connection, a refused call), so the tool can
 * say why instead of a generic read failure.
 */
export const linkedThreadReadSource = (
  client: NodeLinkRpcClient,
  onProblem?: (detail: string) => void,
): ThreadReadSource => ({
  getThreadShellById: (threadId) =>
    linkedThreadShell(client, threadId).pipe(
      Effect.mapError((error) => remoteReadError("getThreadShells", error, onProblem)),
    ),
  getThreadWindow: (input) =>
    client[ORCHESTRATION_WS_METHODS.getThreadWindow](input).pipe(
      Effect.mapError((error) =>
        isHistoryError(error) ? error : remoteReadError("getThreadWindow", error, onProblem),
      ),
    ),
  getThreadHistoryPage: (input) =>
    client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage](input).pipe(
      Effect.mapError((error) =>
        isHistoryError(error) ? error : remoteReadError("getThreadHistoryPage", error, onProblem),
      ),
    ),
  // One message: the page around it, with its whole text (a page may carry a preview).
  getThreadMessageById: ({ threadId, messageId }) =>
    client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage]({
      threadId,
      collection: "messages",
      mode: { kind: "around", anchorId: messageId },
      limit: 1,
    }).pipe(
      Effect.map((page) =>
        page.collection === "messages"
          ? Option.fromNullishOr(page.items.find((message) => message.id === messageId))
          : Option.none(),
      ),
      Effect.flatMap((found) =>
        Option.isNone(found)
          ? Effect.succeed(found)
          : client[ORCHESTRATION_WS_METHODS.getMessageText]({ threadId, messageId }).pipe(
              Effect.map((whole) =>
                whole.truncated ? found : Option.some({ ...found.value, text: whole.text }),
              ),
              Effect.orElseSucceed(() => found),
            ),
      ),
      Effect.catchIf(
        (error) => isHistoryError(error) && error.reason === "thread-not-found",
        () => Effect.succeed(Option.none()),
      ),
      Effect.mapError((error) => remoteReadError("getThreadHistoryPage", error, onProblem)),
    ),
});
