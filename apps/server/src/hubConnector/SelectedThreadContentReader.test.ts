import {
  EventId,
  MessageId,
  ProviderDriverKind,
  ThreadId,
  type OrchestrationEvent,
} from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, PubSub, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationProjectionSnapshotQueryLive } from "../orchestration/Layers/ProjectionSnapshotQuery.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../orchestration/ThreadBackgroundLiveness.ts";
import {
  bindSelectedThreadContentChannel,
  SELECTED_THREAD_CONTENT_RECIPIENT,
  type SelectedThreadContentEmission,
  type SelectedThreadContentRecipient,
} from "./SelectedThreadContentChannelProfile.ts";
import { runtimeEventToActivities } from "../orchestration/Layers/ProviderRuntimeIngestion.activities.ts";
import { mapToRuntimeEvents } from "../provider/Layers/CodexAdapter.mapEvent.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import {
  makeSelectedThreadContentReader,
  SELECTED_THREAD_READ_SCOPE,
  SELECTED_THREAD_CONSENT_PURPOSE,
  type SelectedThreadContentConsent,
} from "./SelectedThreadContentReader.ts";

const thread = ThreadId.make("fixture-selected");
const otherThread = ThreadId.make("fixture-private");
const now = 1_798_000_000_000;
const at = (offset: number) => new Date(now + offset).toISOString();
const identity = {
  accountId: "fixture-account",
  nodeId: "fixture-node",
  clientId: "fixture-client",
  grantId: "bd675e0c-24db-43b4-9f2b-e72ccb157830",
  scope: SELECTED_THREAD_READ_SCOPE,
} as const;
const selected: SelectedThreadContentConsent = {
  ...identity,
  threadId: thread,
  projectId: "fixture-project",
  expiresAtMs: now + 60_000,
  purpose: SELECTED_THREAD_CONSENT_PURPOSE,
  toolResultAllowlist: ["fixture-weather:lookup"],
};

const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* ProjectionSnapshotQuery;
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${selected.projectId}, 'not-for-export-project', '/not-for-export', '[]', ${at(0)}, ${at(0)})`;
  for (const id of [thread, otherThread]) {
    yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode,
      interaction_mode, created_at, updated_at)
      VALUES (${id}, ${selected.projectId}, 'not-for-export-title', '{"provider":"codex","model":"test"}',
       'full-access', 'default', ${at(0)}, ${at(0)})`;
  }
  const message = (id: string, owner: ThreadId, role: string, text: string, offset: number) =>
    sql`INSERT INTO projection_thread_messages (message_id, thread_id, role, text, is_streaming, created_at, updated_at)
      VALUES (${id}, ${owner}, ${role}, ${text}, 0, ${at(offset)}, ${at(offset)})`;
  const activity = (id: string, owner: ThreadId, kind: string, payload: unknown, seq: number) =>
    sql`INSERT INTO projection_thread_activities (activity_id, thread_id, tone, kind, summary, payload_json, sequence, created_at)
      VALUES (${id}, ${owner}, 'info', ${kind}, 'not-for-export-summary', ${JSON.stringify(payload)}, ${seq}, ${at(seq)})`;
  const current = { value: selected as SelectedThreadContentConsent | null };
  return { sql, source, message, activity, current };
});

const layer = OrchestrationProjectionSnapshotQueryLive.pipe(
  Layer.provide(ThreadBackgroundLiveness.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
);
it.describe("selected thread read against migrated projections", () => {
  it.effect("pages exact scoped history, continues long text, and refreshes new messages", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const body = `${"a".repeat(3999)}📎 visible suffix`;
      yield* f.message("fixture-old", thread, "user", "visible oldest", 1);
      yield* f.message("fixture-system", thread, "system", "DO NOT EXPORT SYSTEM", 2);
      yield* f.message("fixture-long", thread, "assistant", body, 3);
      yield* f.message("fixture-neighbor", otherThread, "user", "DO NOT EXPORT NEIGHBOR", 4);
      const input = { ...f, currentConsent: () => f.current.value, now: () => now };
      const reader = makeSelectedThreadContentReader(input);
      if (!reader) throw new Error("Missing reader");
      const { read, confirmDelivery } = reader;
      assert.isTrue(yield* Effect.promise(() => confirmDelivery(identity)));
      const newest = yield* Effect.promise(() => read(identity, { collection: "messages" }));
      assert.equal(newest?.entry?.id, "fixture-long");
      assert.equal(newest?.entry?.text.length, 3999);
      const firstCursor = newest?.nextCursor;
      if (!firstCursor) throw new Error("Missing first cursor");
      const readCursor = (cursor: string) =>
        Effect.promise(() => read(identity, { collection: "messages", cursor }));
      assert.isNull(
        yield* Effect.promise(() =>
          read(
            { ...identity, clientId: "other-client" },
            { collection: "messages", cursor: firstCursor },
          ),
        ),
      );
      assert.isNull(
        yield* Effect.promise(() =>
          read(identity, { collection: "tool-results", cursor: firstCursor }),
        ),
      );
      const foreign = makeSelectedThreadContentReader(input);
      assert.isNull(
        yield* Effect.promise(() =>
          foreign!.read(identity, { collection: "messages", cursor: firstCursor }),
        ),
      );
      const remainder = yield* readCursor(firstCursor);
      assert.equal((newest?.entry?.text ?? "") + (remainder?.entry?.text ?? ""), body);
      assert.equal(remainder?.entry?.offsetChars, 3999);
      assert.isNull(yield* readCursor(firstCursor));
      if (!remainder?.nextCursor) throw new Error("Missing history cursor");
      const skipped = yield* readCursor(remainder.nextCursor);
      assert.isNull(skipped?.entry);
      if (!skipped?.nextCursor) throw new Error("Expected to keep paging past system row");
      const oldest = yield* readCursor(skipped.nextCursor);
      assert.equal(oldest?.entry?.text, "visible oldest");
      assert.isNull(oldest?.nextCursor);
      yield* f.message("fixture-new", thread, "assistant", "new visible reply", 5);
      const updated = yield* Effect.promise(() => read(identity, { collection: "messages" }));
      assert.equal(updated?.entry?.text, "new visible reply");
      yield* f.sql`UPDATE projection_threads SET archived_at = ${at(0)} WHERE thread_id = ${thread}`;
      assert.isFalse(yield* Effect.promise(() => confirmDelivery(identity)));
      assert.isNull(yield* Effect.promise(() => read(identity, { collection: "messages" })));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("projects an explicitly allowed completed MCP text result and omits raw payload", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const completion = (id: string, server: string, tool: string, offset: number) => {
        const events = mapToRuntimeEvents(
          {
            id: EventId.make(id),
            kind: "notification",
            provider: ProviderDriverKind.make("codex"),
            threadId: thread,
            method: "item/completed",
            createdAt: at(offset),
            payload: {
              threadId: "provider-thread",
              turnId: "provider-turn",
              completedAtMs: now + offset,
              item: {
                type: "mcpToolCall",
                id: "provider-tool-item",
                status: "completed",
                server,
                tool,
                arguments: { private: "DO NOT EXPORT INPUT" },
                durationMs: 1,
                result: {
                  content: [{ type: "text", text: "Rain. Bearer fake-secret" }],
                  structuredContent: { hidden: "DO NOT EXPORT STRUCTURED" },
                },
              },
            },
          },
          thread,
        );
        const prepared = events.flatMap((event) => runtimeEventToActivities(event));
        const result = prepared[0];
        if (!result || result.kind !== "tool.completed")
          throw new Error("Missing actual Codex result projection");
        return result.payload;
      };
      yield* f.activity(
        "fixture-result",
        thread,
        "tool.completed",
        completion("fixture-result", "fixture-weather", "lookup", 1),
        1,
      );
      yield* f.activity(
        "fixture-file",
        thread,
        "tool.completed",
        completion("fixture-file", "fixture-files", "read", 2),
        2,
      );
      yield* f.activity(
        "fixture-log",
        thread,
        "runtime.error",
        { output: "DO NOT EXPORT RUNTIME" },
        3,
      );
      const reader = makeSelectedThreadContentReader({
        ...f,
        currentConsent: () => f.current.value,
        now: () => now,
      });
      if (!reader) throw new Error("Missing reader");
      const read = (cursor?: string) =>
        Effect.promise(() =>
          reader.read(identity, {
            collection: "tool-results",
            ...(cursor === undefined ? {} : { cursor }),
          }),
        );
      const hidden = yield* read();
      assert.isNull(hidden?.entry);
      const file = yield* read(hidden?.nextCursor ?? undefined);
      assert.isNull(file?.entry);
      const allowed = yield* read(file?.nextCursor ?? undefined);
      assert.deepEqual(allowed?.entry, {
        kind: "tool-result",
        id: "fixture-result",
        createdAt: at(1),
        text: "Rain. Bearer [redacted]",
        offsetChars: 0,
        totalChars: "Rain. Bearer [redacted]".length,
      });
      assert.isNull(allowed?.nextCursor);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("discards a real in-flight projection after consent is revoked", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.message("fixture-flight", thread, "assistant", "do not return after revoke", 1);
      const query = f.source.getThreadWindow;
      if (!query) throw new Error("Missing real projection");
      const reader = makeSelectedThreadContentReader({
        ...f,
        source: {
          ...f.source,
          getThreadWindow: (request) =>
            query(request).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  f.current.value = null;
                }),
              ),
            ),
        },
        currentConsent: () => f.current.value,
        now: () => now,
      });
      if (!reader) throw new Error("Missing reader");
      assert.isNull(yield* Effect.promise(() => reader.read(identity, { collection: "messages" })));
      f.current.value = selected;
      assert.isFalse(reader.isAuthorized(identity));
      assert.isNull(yield* Effect.promise(() => reader.read(identity, { collection: "messages" })));
    }).pipe(Effect.provide(layer)),
  );
  it.effect(
    "serves only the exact disposable recipient and fences a replaced endpoint during egress",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* f.message(
          "fixture-bridge-page",
          thread,
          "assistant",
          "disposable exact recipient only",
          1,
        );
        const bus = yield* PubSub.bounded<OrchestrationEvent>(8);
        const engine = {
          subscribeDomainEvents: Effect.map(PubSub.subscribe(bus), Stream.fromSubscription),
        };
        const endpoints: Array<SelectedThreadContentRecipient> = [];
        const emissions: Array<SelectedThreadContentEmission> = [];
        const snapshot = yield* Deferred.make<void>();
        const refresh = yield* Deferred.make<void>();
        const endpoint: SelectedThreadContentRecipient = {
          ...identity,
          profile: SELECTED_THREAD_CONTENT_RECIPIENT,
        };
        let current: SelectedThreadContentRecipient | null = endpoint;
        const send = (
          target: SelectedThreadContentRecipient,
          emission: SelectedThreadContentEmission,
        ) => {
          endpoints.push(target);
          emissions.push(emission);
          if (emission.type === "selectedThread.refreshHint") {
            if (emission.hint.kind === "snapshot-required")
              Effect.runSync(Deferred.succeed(snapshot, undefined));
            if (emission.hint.kind === "refresh")
              Effect.runSync(Deferred.succeed(refresh, undefined));
          }
          return true;
        };
        const params = {
          source: f.source,
          sql: f.sql,
          currentConsent: () => f.current.value,
          currentRecipient: () => current,
          engine,
          now: () => now,
          send,
        };
        // A similarly shaped recipient for another account cannot enroll on this bound profile.
        current = { ...endpoint, accountId: "unapproved-account" };
        assert.isUndefined(bindSelectedThreadContentChannel(params));
        current = endpoint;
        const stream = bindSelectedThreadContentChannel(params);
        if (!stream) throw new Error("Missing synthetic channel");
        assert.isFalse(
          yield* Effect.promise(() =>
            stream.readPage({ collection: "messages", threadId: otherThread }),
          ),
        );
        assert.isTrue(yield* Effect.promise(() => stream.readPage({ collection: "messages" })));
        assert.equal(emissions[0]?.type, "selectedThread.page");
        const first = emissions[0];
        if (first?.type !== "selectedThread.page") throw new Error("Missing selected page");
        assert.equal(first.page.entry?.text, "disposable exact recipient only");

        const watcher = yield* Effect.promise((signal) => stream.watch(signal)).pipe(
          Effect.forkChild,
        );
        yield* Deferred.await(snapshot);
        yield* f.message("fixture-bridge-new", thread, "assistant", "new selected reply", 2);
        yield* PubSub.publish(bus, {
          sequence: 10,
          eventId: EventId.make("fixture-bridge-event"),
          occurredAt: at(2),
          aggregateId: thread,
          aggregateKind: "thread",
          metadata: {},
          commandId: null,
          causationEventId: null,
          correlationId: null,
          type: "thread.message-sent",
          payload: {
            threadId: thread,
            messageId: MessageId.make("fixture-bridge-new"),
            text: "RAW EVENT MUST NOT EGRESS",
            role: "assistant",
            turnId: null,
            streaming: false,
            createdAt: at(2),
            updatedAt: at(2),
          },
        });
        yield* Deferred.await(refresh);
        assert.deepEqual(emissions.slice(1), [
          { type: "selectedThread.refreshHint", hint: { kind: "snapshot-required" } },
          { type: "selectedThread.refreshHint", hint: { kind: "refresh" } },
        ]);
        assert.isTrue(yield* Effect.promise(() => stream.readPage({ collection: "messages" })));
        const latest = emissions[3];
        if (latest?.type !== "selectedThread.page") throw new Error("Missing newest selected page");
        assert.equal(latest.page.entry?.text, "new selected reply");
        f.current.value = null;
        assert.isFalse(yield* Effect.promise(() => stream.readPage({ collection: "messages" })));
        yield* Fiber.interrupt(watcher);
        assert.isTrue(endpoints.every((sent) => sent === endpoint));
        assert.lengthOf(emissions, 4);

        f.current.value = selected;
        const read = f.source.getThreadWindow;
        if (!read) throw new Error("Missing real projection");
        const late = bindSelectedThreadContentChannel({
          ...params,
          source: {
            ...f.source,
            getThreadWindow: (request) =>
              read(request).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    current = { ...endpoint };
                  }),
                ),
              ),
          },
        });
        if (!late) throw new Error("Missing replacement fixture channel");
        assert.isFalse(yield* Effect.promise(() => late.readPage({ collection: "messages" })));
        assert.lengthOf(emissions, 4);
      }).pipe(Effect.provide(layer)),
  );
});
