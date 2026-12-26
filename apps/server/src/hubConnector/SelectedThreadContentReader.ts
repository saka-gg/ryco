import { randomUUID } from "node:crypto";
import type {
  OrchestrationThreadActivity,
  OrchestrationThreadHistoryCursor,
  ThreadId,
} from "@ryco/contracts";
import { redactDiagnosticText } from "@ryco/shared/diagnosticRedaction";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { pageText, textVersion } from "../agentControl/messagePages.ts";
import { redactAgentControlSecretText } from "../agentControl/secretRedaction.ts";
import { decodeThreadHistoryCursor } from "../orchestration/threadHistoryCursor.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

/** Internal, disabled pilot. Not a RelayFrame, HTTP route, or provider-facing RPC. */
export const SELECTED_THREAD_READ_SCOPE = "ryco:thread:read";
export const SELECTED_THREAD_CONSENT_PURPOSE = "visible-thread-content";
const MAX_CURSOR_COUNT = 32;
const MAX_CURSOR_AGE_MS = 120_000;
// UTF-16 bound; conservatively leaves room for worst-case JSON escaping and envelope.
const MAX_PAGE_CHARS = 4_000;
const MAX_SOURCE_CHARS = 512_000;
const MAX_PAGE_BYTES = 28_000;
const PAGE_TIMEOUT = "2 seconds" as const;

export interface SelectedThreadReadIdentity {
  readonly accountId: string;
  readonly nodeId: string;
  readonly clientId: string;
  readonly grantId: string;
  readonly scope: typeof SELECTED_THREAD_READ_SCOPE;
}

/**
 * Server-owned current consent. Future caller must resolve it from authenticated enrollment
 * and a local human's explicit OAuth content approval, never from MCP or relay arguments.
 * Tool results additionally require the local owner's exact qualified tool-name allowlist.
 */
export interface SelectedThreadContentConsent extends SelectedThreadReadIdentity {
  readonly purpose: typeof SELECTED_THREAD_CONSENT_PURPOSE;
  readonly projectId: string;
  readonly threadId: ThreadId;
  readonly expiresAtMs: number;
  readonly toolResultAllowlist: readonly string[];
}

type Collection = "messages" | "tool-results";
type Entry = (
  | { readonly kind: "message"; readonly role: "user" | "assistant" }
  | { readonly kind: "tool-result" }
) & {
  readonly id: string;
  readonly createdAt: string;
  readonly text: string;
};
type Cursor = {
  readonly collection: Collection;
  readonly before: OrchestrationThreadHistoryCursor | null;
  readonly text?: { readonly id: string; readonly version: string; readonly offset: number };
  readonly validUntilMs: number;
};

export interface SelectedThreadContentPage {
  /** Null represents an empty page or a nondisclosable row. Continue if nextCursor is not null. */
  readonly entry: (Entry & { readonly offsetChars: number; readonly totalChars: number }) | null;
  readonly nextCursor: string | null;
}

type Source = Pick<ProjectionSnapshotQueryShape, "getThreadWindow" | "getThreadHistoryPage">;
const sameIdentity = (expected: SelectedThreadReadIdentity, actual: SelectedThreadReadIdentity) =>
  expected.scope === actual.scope &&
  expected.grantId === actual.grantId &&
  expected.clientId === actual.clientId &&
  expected.nodeId === actual.nodeId &&
  expected.accountId === actual.accountId;

const clean = (text: string) => redactDiagnosticText(redactAgentControlSecretText(text));
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Narrow provider-normalized MCP text result only. Never return the activity payload itself. */
function visibleToolResult(
  activity: OrchestrationThreadActivity,
  allowed: ReadonlySet<string>,
): Entry | null {
  if (
    activity.kind !== "tool.completed" ||
    activity.payloadPreview !== undefined ||
    allowed.size === 0
  )
    return null;
  const payload = record(activity.payload);
  if (!payload || payload.status !== "completed" || payload.itemType !== "mcp_tool_call")
    return null;
  const item = record(record(payload.data)?.item);
  // Only the verified Codex completed item envelope. Other provider adapters need their own
  // end-to-end fixtures; a result or tool name alone is not evidence this is a visible success.
  if (
    !item ||
    item.type !== "mcpToolCall" ||
    item.status !== "completed" ||
    item.error != null ||
    typeof item.server !== "string" ||
    typeof item.tool !== "string" ||
    item.server.includes(":") ||
    item.tool.includes(":") ||
    !allowed.has(`${item.server}:${item.tool}`)
  )
    return null;
  const result = record(item.result);
  if (!result || ("isError" in result && result.isError !== false)) return null;
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0 || content.length > 64) return null;
  const textBlocks: string[] = [];
  let chars = 0;
  for (const block of content) {
    const row = record(block);
    if (!row || row.type !== "text" || typeof row.text !== "string") return null;
    chars += row.text.length + 1;
    if (chars > MAX_SOURCE_CHARS) return null;
    textBlocks.push(row.text);
  }
  return {
    kind: "tool-result",
    id: activity.id,
    createdAt: activity.createdAt,
    text: clean(textBlocks.join("\n")),
  };
}

export function makeSelectedThreadContentReader(input: {
  readonly source: Source;
  readonly sql: SqlClient.SqlClient;
  readonly currentConsent: () => SelectedThreadContentConsent | null;
  readonly now?: () => number;
}) {
  const { currentConsent, source, sql, now = Date.now } = input;
  const consent = currentConsent();
  if (
    consent === null ||
    consent.scope !== SELECTED_THREAD_READ_SCOPE ||
    consent.purpose !== SELECTED_THREAD_CONSENT_PURPOSE ||
    !Number.isSafeInteger(consent.expiresAtMs) ||
    !(consent.expiresAtMs > now())
  )
    return undefined;
  const pinned = Object.freeze({
    ...consent,
    toolResultAllowlist: Object.freeze([...consent.toolResultAllowlist]),
  });
  const allowedTools = new Set(pinned.toolResultAllowlist);
  const cursors = new Map<string, Cursor>();
  let invalidated = false;
  let busy = false;

  const allowed = (identity: SelectedThreadReadIdentity) => {
    invalidated ||=
      currentConsent() !== consent ||
      !sameIdentity(pinned, consent) ||
      consent.purpose !== pinned.purpose ||
      consent.projectId !== pinned.projectId ||
      consent.threadId !== pinned.threadId ||
      consent.expiresAtMs !== pinned.expiresAtMs ||
      !(now() < pinned.expiresAtMs) ||
      consent.toolResultAllowlist.length !== pinned.toolResultAllowlist.length ||
      pinned.toolResultAllowlist.some((tool, i) => tool !== consent.toolResultAllowlist[i]);
    if (invalidated) cursors.clear();
    return !invalidated && sameIdentity(pinned, identity);
  };

  const visible = () =>
    sql<{ readonly visible: number }>`
      SELECT 1 AS visible
      FROM projection_threads AS thread JOIN projection_projects AS project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${pinned.threadId} AND project.project_id = ${pinned.projectId}
        AND thread.hidden_at IS NULL AND thread.archived_at IS NULL AND thread.trashed_at IS NULL
        AND thread.deleted_at IS NULL AND project.deleted_at IS NULL
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length === 1));

  const load = (collection: Collection, before: OrchestrationThreadHistoryCursor | null) =>
    Effect.gen(function* () {
      const field = collection === "messages" ? "messages" : "activities";
      const { getThreadWindow, getThreadHistoryPage } = source;
      if (!getThreadWindow || !getThreadHistoryPage) return null;
      if (before === null) {
        const window = yield* getThreadWindow({
          threadId: pinned.threadId,
          limits: { messages: 1, proposedPlans: 1, activities: 1, checkpoints: 1 },
          messageText: field === "messages" ? "full" : "preview",
          activityPayloads: field === "activities" ? "full" : "preview",
          checkpointFiles: "summary",
        });
        const page = window.history[field];
        // The window's own row, not an open request or checkpoint that rides along with it.
        const newest =
          page.newestCursor === null
            ? null
            : decodeThreadHistoryCursor(page.newestCursor, {
                threadId: pinned.threadId,
                collection: field,
              });
        return {
          messages: field === "messages" ? window.thread.messages : [],
          activities:
            field === "activities" && newest?.ok
              ? window.thread.activities.filter(
                  (activity) => "id" in newest.order && activity.id === newest.order.id,
                )
              : [],
          page,
        };
      }
      const page = yield* getThreadHistoryPage({
        threadId: pinned.threadId,
        collection: field,
        mode: { kind: "before", cursor: before },
        limit: 1,
        messageText: "full",
        activityPayloads: "full",
      });
      if (field !== page.collection) return null;
      return {
        messages: page.collection === "messages" ? page.items : [],
        activities: page.collection === "activities" ? page.items : [],
        page: page.page,
      };
    });

  const mint = (cursor: Omit<Cursor, "validUntilMs">) => {
    for (const [token, item] of cursors) if (item.validUntilMs <= now()) cursors.delete(token);
    const oldest = cursors.keys().next().value;
    if (cursors.size >= MAX_CURSOR_COUNT && oldest !== undefined) cursors.delete(oldest);
    const token = randomUUID();
    cursors.set(token, {
      ...cursor,
      validUntilMs: Math.min(now() + MAX_CURSOR_AGE_MS, pinned.expiresAtMs),
    });
    return token;
  };

  const read = async (
    identity: SelectedThreadReadIdentity,
    request: { readonly collection: Collection; readonly cursor?: string },
    signal?: AbortSignal,
  ): Promise<SelectedThreadContentPage | null> => {
    if (
      signal?.aborted ||
      busy ||
      !allowed(identity) ||
      (request.collection !== "messages" && request.collection !== "tool-results")
    )
      return null;
    const collection = request.collection;
    const token = request.cursor;
    const cursor = token === undefined ? undefined : cursors.get(token);
    if (
      token !== undefined &&
      (!cursor || cursor.collection !== collection || now() >= cursor.validUntilMs)
    )
      return null;
    busy = true;
    try {
      const before = cursor?.before ?? null;
      const data = await Effect.runPromise(
        Effect.gen(function* () {
          if (!(yield* visible()) || !allowed(identity)) return null;
          const page = yield* load(collection, before);
          return page && (yield* visible()) ? page : null;
        }).pipe(Effect.timeout(PAGE_TIMEOUT)),
        { signal },
      );
      if (!data || signal?.aborted || !allowed(identity)) return null;
      const message = data.messages[0];
      const activity = data.activities[0];
      let entry: Entry | null = null;
      if (message && (message.role === "user" || message.role === "assistant")) {
        entry = {
          kind: "message",
          id: message.id,
          role: message.role,
          createdAt: message.createdAt,
          text: message.text,
        };
      } else if (activity) entry = visibleToolResult(activity, allowedTools);
      if (
        entry &&
        (entry.id.length > 256 ||
          entry.createdAt.length > 64 ||
          entry.text.length > MAX_SOURCE_CHARS)
      )
        return null;
      if (entry?.kind === "message") entry = { ...entry, text: clean(entry.text) };
      const version = entry ? textVersion({ id: entry.id, text: entry.text }) : null;
      if (cursor?.text && (cursor.text.id !== entry?.id || cursor.text.version !== version))
        return null;
      const chunk =
        entry === null ? null : pageText(entry.text, cursor?.text?.offset ?? 0, MAX_PAGE_CHARS);
      if (entry && !chunk) return null;
      if (token !== undefined) cursors.delete(token);
      const older = data.page.hasMoreBefore ? data.page.oldestCursor : null;
      const continuation = chunk?.nextOffsetChars;
      const nextCursor =
        continuation != null && entry && version
          ? mint({ collection, before, text: { id: entry.id, version, offset: continuation } })
          : older === null
            ? null
            : mint({ collection, before: older });
      const response = {
        entry:
          entry && chunk
            ? {
                ...entry,
                text: chunk.text,
                offsetChars: chunk.offsetChars,
                totalChars: chunk.totalChars,
              }
            : null,
        nextCursor,
      };
      return Buffer.byteLength(JSON.stringify(response)) <= MAX_PAGE_BYTES ? response : null;
    } catch {
      return null;
    } finally {
      busy = false;
    }
  };
  // Future egress calls this immediately before sending to the bound recipient.
  const confirmDelivery = async (identity: SelectedThreadReadIdentity, signal?: AbortSignal) =>
    !signal?.aborted &&
    allowed(identity) &&
    (await Effect.runPromise(
      visible().pipe(
        Effect.timeout(PAGE_TIMEOUT),
        Effect.orElseSucceed(() => false),
      ),
      { signal },
    ).catch(() => false)) &&
    !signal?.aborted &&
    allowed(identity);
  return { read, isAuthorized: allowed, confirmDelivery };
}
