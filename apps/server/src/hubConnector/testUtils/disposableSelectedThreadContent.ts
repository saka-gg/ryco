/** Test-only disposable composition fixture; never use against a production store. */
import { EventId, ProviderDriverKind, ThreadId } from "@ryco/contracts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationProjectionSnapshotQueryLive } from "../../orchestration/Layers/ProjectionSnapshotQuery.ts";
import { runtimeEventToActivities } from "../../orchestration/Layers/ProviderRuntimeIngestion.activities.ts";
import { mapToRuntimeEvents } from "../../provider/Layers/CodexAdapter.mapEvent.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../../orchestration/ThreadBackgroundLiveness.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import {
  bindSelectedThreadContentChannel,
  SELECTED_THREAD_CONTENT_RECIPIENT,
} from "../SelectedThreadContentChannelProfile.ts";
import {
  SELECTED_THREAD_CONSENT_PURPOSE,
  type SelectedThreadContentConsent,
  type SelectedThreadContentPage,
  type SelectedThreadReadIdentity,
} from "../SelectedThreadContentReader.ts";

const privateRecord = "DISPOSABLE_UNSELECTED_MUST_NOT_LEAVE_THE_NODE";
const selectedOld = "Disposable selected earlier message";
const selectedNew = "Disposable selected final answer";
const selectedTool = "Disposable selected forecast";

export const DISPOSABLE_NODE_CONTENT_KNOWN_TEXT = {
  selectedOld,
  selectedNew,
  privateRecord,
  selectedTool,
} as const;

export const DisposableSelectedThreadContentLayer = OrchestrationProjectionSnapshotQueryLive.pipe(
  Layer.provide(ThreadBackgroundLiveness.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
);

/**
 * Run the entire harness under DisposableSelectedThreadContentLayer; its migrated store is
 * in-memory, not the user's node. Consume one authority issued by the disposable OAuth harness.
 * Revoke is fixture orchestration only, never part of the tool interface.
 */
export const makeDisposableSelectedThreadContent = (input: {
  readonly identity: SelectedThreadReadIdentity;
  readonly projectId: string;
  readonly selectedThreadId: string;
  readonly neighborThreadId: string;
}) =>
  Effect.gen(function* () {
    const { identity, projectId, selectedThreadId, neighborThreadId } = input;
    if (
      !projectId ||
      !selectedThreadId ||
      !neighborThreadId ||
      selectedThreadId === neighborThreadId ||
      !identity.accountId ||
      !identity.nodeId ||
      !identity.clientId ||
      !identity.grantId
    ) {
      return yield* Effect.die(new Error("Invalid disposable selected content fixture"));
    }
    const sql = yield* SqlClient.SqlClient;
    const source = yield* ProjectionSnapshotQuery;
    const now = Date.now();
    const stamp = new Date(now).toISOString();
    const latest = new Date(now + 1).toISOString();
    const selected = ThreadId.make(selectedThreadId);
    // Reserved synthetic test selection; the default fixture stays byte-for-byte unchanged.
    const selectedText =
      selectedThreadId === "fixture-second-selected-thread"
        ? {
            selectedOld: "Disposable alternate earlier message",
            selectedNew: "Disposable alternate final answer",
            selectedTool: "Disposable alternate forecast",
          }
        : DISPOSABLE_NODE_CONTENT_KNOWN_TEXT;
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Disposable project', '/fixture-only', '[]', ${stamp}, ${stamp})`;
    for (const id of [selectedThreadId, neighborThreadId]) {
      yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode,
      interaction_mode, created_at, updated_at)
      VALUES (${id}, ${projectId}, 'Disposable fixture', '{"provider":"codex","model":"test"}', 'approval-required', 'default', ${stamp}, ${stamp})`;
    }
    yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, role, text, is_streaming, created_at, updated_at)
    VALUES ('disposable-old', ${selectedThreadId}, 'user', ${selectedText.selectedOld}, 0, ${stamp}, ${stamp}),
      ('disposable-new', ${selectedThreadId}, 'assistant', ${selectedText.selectedNew}, 0, ${latest}, ${latest}),
      ('disposable-neighbor', ${neighborThreadId}, 'assistant', ${privateRecord}, 0, ${latest}, ${latest})`;

    const toolResult = mapToRuntimeEvents(
      {
        id: EventId.make("disposable-visible-result"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: selected,
        method: "item/completed",
        createdAt: stamp,
        payload: {
          threadId: "provider-thread",
          turnId: "provider-turn",
          completedAtMs: now,
          item: {
            type: "mcpToolCall",
            id: "disposable-provider-item",
            status: "completed",
            server: "fixture-weather",
            tool: "lookup",
            arguments: { hidden: privateRecord },
            result: {
              content: [{ type: "text", text: selectedText.selectedTool }],
              structuredContent: { hidden: privateRecord },
            },
          },
        },
      },
      selected,
    ).flatMap((event) => runtimeEventToActivities(event))[0];
    if (!toolResult || toolResult.kind !== "tool.completed")
      return yield* Effect.die(new Error("Missing disposable tool result"));
    yield* sql`INSERT INTO projection_thread_activities (activity_id, thread_id, tone, kind, summary, payload_json, sequence, created_at)
      VALUES (${toolResult.id}, ${selectedThreadId}, 'tool', ${toolResult.kind}, 'Disposable tool result',
       ${JSON.stringify(toolResult.payload)}, 1, ${stamp})`;

    let active: SelectedThreadContentConsent | null = {
      ...identity,
      purpose: SELECTED_THREAD_CONSENT_PURPOSE,
      projectId,
      threadId: selected,
      expiresAtMs: now + 5 * 60_000,
      toolResultAllowlist: ["fixture-weather:lookup"],
    };
    const recipient = Object.freeze({ ...identity, profile: SELECTED_THREAD_CONTENT_RECIPIENT });
    let egress: SelectedThreadContentPage | null = null;
    const profile = bindSelectedThreadContentChannel({
      source,
      sql,
      currentRecipient: () => (active === null ? null : recipient),
      currentConsent: () => active,
      send: (connection, emission) => {
        if (connection !== recipient || emission.type !== "selectedThread.page") return false;
        egress = emission.page;
        return true;
      },
    });
    if (!profile) return yield* Effect.die(new Error("Disposable recipient did not qualify"));
    const sameCaller = (caller: SelectedThreadReadIdentity) =>
      caller.accountId === recipient.accountId &&
      caller.nodeId === recipient.nodeId &&
      caller.clientId === recipient.clientId &&
      caller.grantId === recipient.grantId &&
      caller.scope === recipient.scope;
    let busy = false;
    return {
      read: async (
        caller: SelectedThreadReadIdentity,
        request: unknown,
        signal?: AbortSignal,
      ): Promise<SelectedThreadContentPage | null> => {
        if (busy || !sameCaller(caller)) return null;
        busy = true;
        egress = null;
        try {
          return (await profile.readPage(request, signal)) ? egress : null;
        } finally {
          egress = null;
          busy = false;
        }
      },
      check: async (caller: SelectedThreadReadIdentity, signal?: AbortSignal) =>
        sameCaller(caller) && (await profile.checkActive(signal)),
      revoke: () => {
        active = null;
      },
    };
  });
