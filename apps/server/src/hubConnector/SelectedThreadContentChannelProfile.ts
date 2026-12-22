import { Effect, Stream } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  makeSelectedThreadContentReader,
  type SelectedThreadContentConsent,
  type SelectedThreadContentPage,
  type SelectedThreadReadIdentity,
} from "./SelectedThreadContentReader.ts";
import {
  makeSelectedThreadRefresh,
  type SelectedThreadRefresh,
} from "./SelectedThreadContentRefresh.ts";

export const SELECTED_THREAD_CONTENT_RECIPIENT = "selected-thread-content-reader";

export interface SelectedThreadContentRecipient extends SelectedThreadReadIdentity {
  readonly profile: typeof SELECTED_THREAD_CONTENT_RECIPIENT;
}

export type SelectedThreadContentEmission =
  | { readonly type: "selectedThread.page"; readonly page: SelectedThreadContentPage }
  | { readonly type: "selectedThread.refreshHint"; readonly hint: SelectedThreadRefresh };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function parsePageRequest(value: unknown): {
  readonly collection: "messages" | "tool-results";
  readonly cursor?: string;
} | null {
  if (
    typeof value !== "object" ||
    value === null ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    return null;
  const row = value as Record<string, unknown>;
  if (
    Reflect.ownKeys(row).some((key) => key !== "collection" && key !== "cursor") ||
    !Object.hasOwn(row, "collection") ||
    (row.collection !== "messages" && row.collection !== "tool-results")
  )
    return null;
  if (!Object.hasOwn(row, "cursor")) return { collection: row.collection };
  return typeof row.cursor === "string" && UUID.test(row.cursor)
    ? { collection: row.collection, cursor: row.cursor }
    : null;
}

/**
 * Unmounted, transport-independent profile vetted only on disposable recipients. The caller
 * must inject the exact live authenticated endpoint from a future dedicated, rechecked recipient
 * channel, never construct it from OAuth request claims alone, standard owner/viewer sessions or
 * MCP arguments. The ordinary node/browser identity is not this profile. Nothing provisions or
 * changes E2EE; no real recipient is trusted until separately enrolled and consented to.
 */
export function bindSelectedThreadContentChannel(input: {
  readonly currentRecipient: () => SelectedThreadContentRecipient | null;
  readonly currentConsent: () => SelectedThreadContentConsent | null;
  readonly source: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadWindow" | "getThreadHistoryPage" | "getSnapshotSequence"
  >;
  readonly engine: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  readonly sql: SqlClient.SqlClient;
  readonly now?: () => number;
  /** Synchronously queues only to the same live authenticated endpoint; never logs the page. */
  readonly send: (
    recipient: SelectedThreadContentRecipient,
    emission: SelectedThreadContentEmission,
  ) => boolean;
}) {
  const grant = input.currentConsent();
  const recipient = input.currentRecipient();
  if (!grant || !recipient || recipient.profile !== SELECTED_THREAD_CONTENT_RECIPIENT)
    return undefined;
  const identity = Object.freeze({ ...recipient });
  const reader = makeSelectedThreadContentReader({
    source: input.source,
    sql: input.sql,
    currentConsent: () => (input.currentConsent() === grant ? grant : null),
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (!reader?.isAuthorized(identity)) return undefined;
  const threadId = grant.threadId;
  let live = true;
  let watching = false;
  const current = () => {
    live &&=
      input.currentRecipient() === recipient &&
      recipient.profile === identity.profile &&
      recipient.accountId === identity.accountId &&
      recipient.clientId === identity.clientId &&
      recipient.nodeId === identity.nodeId &&
      recipient.grantId === identity.grantId &&
      recipient.scope === identity.scope &&
      reader.isAuthorized(identity);
    return live;
  };
  if (!current()) return undefined;
  const approve = async (signal?: AbortSignal) =>
    !signal?.aborted &&
    current() &&
    (await reader.confirmDelivery(identity, signal)) &&
    !signal?.aborted &&
    current();
  const emit = (emission: SelectedThreadContentEmission, signal?: AbortSignal) => {
    if (signal?.aborted || !current()) return false;
    try {
      live &&= input.send(recipient, emission);
    } catch {
      live = false;
    }
    return live;
  };

  const readPage = async (request: unknown, signal?: AbortSignal) => {
    if (signal?.aborted || !current()) return false;
    const parsed = parsePageRequest(request);
    if (!parsed) return false;
    const page = await reader.read(identity, parsed, signal);
    return (
      page !== null &&
      (await approve(signal)) &&
      emit({ type: "selectedThread.page", page }, signal)
    );
  };

  const watch = async (signal?: AbortSignal) => {
    if (watching || signal?.aborted || !current()) return false;
    watching = true;
    try {
      await Effect.runPromise(
        makeSelectedThreadRefresh({
          threadId,
          engine: input.engine,
          query: input.source,
          confirm: approve,
        }).pipe(
          Stream.takeUntil((hint) => hint.kind === "ended"),
          Stream.runForEach((hint) =>
            Effect.promise(async (workerSignal) => {
              if (hint.kind === "ended") return;
              if (
                !(await approve(workerSignal)) ||
                !emit({ type: "selectedThread.refreshHint", hint }, workerSignal)
              ) {
                // No retries or queued replays to a lost or backpressured endpoint.
                live = false;
              }
            }),
          ),
        ),
        { signal },
      );
      return true;
    } catch {
      return false;
    } finally {
      watching = false;
    }
  };
  // No generic IDs, tools, event stream, owner actions or raw egress at this boundary.
  return Object.freeze({ readPage, watch, checkActive: approve });
}
