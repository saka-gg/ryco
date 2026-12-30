/**
 * Per-action reads of a long thread that must not walk its whole history: the kind-filtered
 * activity reads (pending requests, task records, task path references) and the side-question
 * context. Each test pins the results at their edges and the query plan that keeps the cost
 * independent of how many other rows the thread holds.
 */
import { ThreadId } from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlStatement from "effect/sql/Statement";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { THREAD_ACTIVITY_KIND_INDEX } from "../../persistence/threadActivityKindReads.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";

const layer = it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provide(ThreadBackgroundLiveness.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
  ),
);

/** Runs `effect` and returns the statements it compiled whose text matches `pattern`. */
const capturing = <A, E, R>(pattern: RegExp, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const capture: SqlStatement.Transformer = (statement) =>
      Effect.sync(() => {
        const compiled = statement.compile();
        if (pattern.test(compiled[0])) statements.push(compiled);
        return statement;
      });
    const result = yield* effect.pipe(
      Effect.provideService(SqlStatement.CurrentTransformer, capture),
    );
    return { result, statements };
  });

const planOf = (statement: readonly [string, ReadonlyArray<unknown>]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${statement[0]}`,
      statement[1],
    );
    return rows.map((row) => row.detail);
  });

const byKindIndex = new RegExp(`INDEXED BY ${THREAD_ACTIVITY_KIND_INDEX}`);

const sequenced = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

layer("bounded long-thread reads", (it) => {
  it.effect(
    "fetches large activity JSON only for rows in the selected window or history page",
    () =>
      Effect.gen(function* () {
        const query = yield* ProjectionSnapshotQuery;
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("payload-window");
        const now = "2026-10-01T00:00:00.000Z";
        yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
        VALUES (${threadId}, 'payload-project', 'Worker', '{"instanceId":"codex","model":"gpt-5"}', 'full-access', 'default', ${now}, ${now})`;
        const add = (id: string, sequence: number | null, payload: string) =>
          sql`INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES (${id}, ${threadId}, NULL, 'tool', 'tool.completed', 'Ran', ${payload}, ${sequence}, ${now})`;
        // Each is 400 KiB of UTF-8 but only 200 Ki UTF-16 code units. Two fit a full
        // window. Tied timestamps, tied sequences and legacy null sequences page by id.
        const payload = JSON.stringify({ output: "💡".repeat(100 * 1024) });
        for (const [id, sequence] of [
          ["a-legacy", null],
          ["b-legacy", null],
          ["c", 1],
          ["d", 1],
          ["e", 2],
          ["f-⭐", 2],
        ] as const)
          yield* add(id, sequence, payload);
        const bounds = { messages: 1, proposedPlans: 1, activities: 6, checkpoints: 1 };
        const readSql = / AS "(?:payloadBytes|activityPayload)"/;
        const snapshot = yield* capturing(
          readSql,
          query.getThreadWindow!({ threadId, limits: bounds }),
        );
        assert.deepEqual(
          snapshot.result.thread.activities.map((row) => row.id),
          ["e", "f-⭐"],
        );
        assert.lengthOf(snapshot.statements, 2);
        const header = snapshot.statements[0]!;
        const headerRows = yield* sql.unsafe<{ payload: unknown; payloadBytes: number }>(
          header[0],
          header[1],
        );
        assert.lengthOf(headerRows, 6);
        assert.isTrue(
          headerRows.every(
            (row) => row.payload === null && row.payloadBytes === Buffer.byteLength(payload),
          ),
        );
        const headerPlan = yield* planOf(header);
        assert.isTrue(
          headerPlan.some((step) =>
            step.includes("idx_projection_thread_activities_history_order"),
          ),
          JSON.stringify(headerPlan),
        );
        const payloadPlan = yield* planOf(snapshot.statements[1]!);
        assert.isTrue(
          payloadPlan.some((step) => /SEARCH a USING INDEX \S+ \(activity_id=\?\)/.test(step)),
          JSON.stringify(payloadPlan),
        );
        const selectedBytes = (statement: readonly [string, ReadonlyArray<unknown>]) =>
          sql
            .unsafe<{ bytes: number }>(
              `SELECT sum(octet_length(activityPayload)) AS bytes FROM (${statement[0]})`,
              statement[1],
            )
            .pipe(Effect.map((rows) => rows[0]!.bytes));
        assert.equal(yield* selectedBytes(snapshot.statements[1]!), 2 * Buffer.byteLength(payload));

        let cursor = snapshot.result.history.activities.oldestCursor;
        for (const ids of [
          ["c", "d"],
          ["a-legacy", "b-legacy"],
        ]) {
          const page = yield* capturing(
            readSql,
            query.getThreadHistoryPage!({
              threadId,
              collection: "activities",
              mode: { kind: "before", cursor: cursor! },
              limit: 6,
            }),
          );
          assert.lengthOf(page.statements, 2);
          assert.equal(yield* selectedBytes(page.statements[1]!), 2 * Buffer.byteLength(payload));
          if (page.result.collection !== "activities") return assert.fail("Expected activities");
          assert.deepEqual(
            page.result.items.map((row) => row.id),
            ids,
          );
          cursor = page.result.page.hasMoreBefore ? page.result.page.oldestCursor : null;
        }
        assert.isNull(cursor);

        // The lookahead is 400 KiB but never crosses the worker boundary. The actual row
        // stores JSON null and must remain distinguishable from a deferred payload.
        yield* add("new", 3, "null");
        const newest = yield* capturing(
          readSql,
          query.getThreadWindow!({
            threadId,
            limits: { ...bounds, activities: 1 },
            activityPayloads: "preview",
          }),
        );
        assert.lengthOf(newest.statements, 1);
        assert.isNull(newest.result.thread.activities[0]!.payload);
        assert.isTrue(newest.result.history.activities.hasMoreBefore);
        // Corruption of a selected large row still uses the normal decode error channel.
        yield* add("malformed", 4, "x".repeat(32 * 1024));
        const failure = yield* Effect.flip(query.getThreadWindow!({ threadId, limits: bounds }));
        assert.equal(failure._tag, "PersistenceDecodeError");
        yield* sql`DELETE FROM projection_thread_activities WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM projection_threads WHERE thread_id = ${threadId}`;
      }),
  );

  it.effect("reads one thread's pending requests and task rows through the kind index", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("kind-reads");
      const insert = (input: {
        readonly id: string;
        readonly kind: string;
        readonly payload: unknown;
        readonly sequence: number;
        readonly thread?: string;
      }) =>
        sql`INSERT INTO projection_thread_activities (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES (${input.id}, ${input.thread ?? threadId}, 'turn-1', 'info', ${input.kind}, ${input.kind},
            ${typeof input.payload === "string" ? input.payload : JSON.stringify(input.payload)},
            ${input.sequence}, '2026-09-12T00:00:00.000Z')`;

      // An empty thread: nothing pending, no task paths.
      assert.deepStrictEqual(yield* query.listThreadPendingRequestActivities!(threadId), []);
      assert.deepStrictEqual(yield* query.listThreadTaskPathRefs!(threadId), {
        scriptPaths: [],
        outputPaths: [],
      });

      // An approval asked at the very start of a long thread, far outside any window, and a
      // question answered later; then hundreds of tool calls.
      yield* insert({
        id: "approval-old",
        kind: "approval.requested",
        payload: { requestId: "r-1" },
        sequence: 1,
      });
      yield* insert({
        id: "question",
        kind: "user-input.requested",
        payload: { requestId: "r-2" },
        sequence: 2,
      });
      for (const n of sequenced(300)) {
        yield* insert({
          id: `tool-${n}`,
          kind: "tool.completed",
          payload: { outputFile: `/tool-${n}` },
          sequence: 2 + n,
        });
      }
      yield* insert({
        id: "answer",
        kind: "user-input.resolved",
        payload: { requestId: "r-2" },
        sequence: 400,
      });
      yield* insert({
        id: "task-start",
        kind: "task.started",
        payload: { taskId: "t-1", runHandles: { scriptPath: "/script.js" } },
        sequence: 401,
      });
      yield* insert({
        id: "task-progress",
        kind: "task.progress",
        payload: { taskId: "t-1", outputFile: 7, runHandles: ["/array.js"] },
        sequence: 402,
      });
      yield* insert({
        id: "task-update",
        kind: "task.updated",
        payload: { taskId: "t-1", runHandles: { scriptPath: 3 } },
        sequence: 403,
      });
      yield* insert({
        id: "task-done",
        kind: "task.completed",
        payload: { taskId: "t-1", outputFile: "/task.output" },
        sequence: 404,
      });
      yield* insert({ id: "task-null", kind: "task.completed", payload: null, sequence: 405 });
      // Another thread's rows of the same kinds are not this thread's.
      yield* insert({
        id: "other-approval",
        kind: "approval.requested",
        payload: { requestId: "r-9" },
        sequence: 1,
        thread: "kind-reads-other",
      });
      yield* insert({
        id: "other-task",
        kind: "task.completed",
        payload: { outputFile: "/other.output" },
        sequence: 2,
        thread: "kind-reads-other",
      });

      const pending = yield* capturing(
        byKindIndex,
        query.listThreadPendingRequestActivities!(threadId),
      );
      assert.deepStrictEqual(
        pending.result.map((activity) => activity.id),
        ["approval-old", "question", "answer"],
      );
      const tasks = yield* capturing(
        byKindIndex,
        query.listThreadTaskActivities!({ threadId, taskId: "t-1" }),
      );
      assert.deepStrictEqual(
        tasks.result.map((activity) => activity.id),
        ["task-start", "task-progress", "task-update"],
      );
      const paths = yield* capturing(byKindIndex, query.listThreadTaskPathRefs!(threadId));
      // Strings only, from task kinds only (a tool's outputFile is not a task's).
      assert.deepStrictEqual(paths.result, {
        scriptPaths: ["/script.js"],
        outputPaths: ["/task.output"],
      });

      for (const read of [pending, tasks, paths]) {
        assert.equal(read.statements.length, 1);
        const plan = yield* planOf(read.statements[0]!);
        assert.isTrue(
          plan.some((detail) =>
            detail.includes(`INDEX ${THREAD_ACTIVITY_KIND_INDEX} (kind=? AND thread_id=?)`),
          ),
          JSON.stringify(plan),
        );
        assert.isFalse(
          plan.some((detail) => /SCAN projection_thread_activities|thread_sequence/.test(detail)),
          JSON.stringify(plan),
        );
      }

      // A malformed task payload fails the read, as decoding it did: path checks fail closed.
      yield* insert({
        id: "task-broken",
        kind: "task.progress",
        payload: "not json",
        sequence: 406,
      });
      const broken = yield* Effect.exit(query.listThreadTaskPathRefs!(threadId));
      assert.isTrue(Exit.isFailure(broken));

      yield* sql`DELETE FROM projection_thread_activities WHERE thread_id IN (${threadId}, 'kind-reads-other')`;
    }),
  );

  it.effect("reads side-question context by seeking turns, with the old join's rows", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("side-bounded");
      const turn = (turnId: string, state: string, pendingMessageId: string | null) =>
        sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
          VALUES (${threadId}, ${turnId}, ${pendingMessageId}, ${state}, '2026-09-12T00:00:00.000Z', '[]')`;
      const message = (id: string, turnId: string | null, role: string, at: string) =>
        sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
          VALUES (${id}, ${threadId}, ${turnId}, ${role}, ${id}, 0, ${at}, ${at})`;
      const texts = Effect.map(query.getCompletedSideQuestionContext!(threadId), (context) =>
        context.messages.map((entry) => entry.text),
      );

      // Empty thread.
      assert.deepStrictEqual(yield* texts, []);

      // Turns that did not complete contribute nothing, however many messages they hold.
      yield* turn("t-running", "interrupted", "u-running");
      yield* message("u-running", "t-running", "user", "2026-09-12T00:00:00.000Z");
      for (const n of sequenced(50)) {
        yield* message(`r-running-${n}`, "t-running", "assistant", "2026-09-12T00:00:01.000Z");
      }
      assert.deepStrictEqual(yield* texts, []);

      // A user message that starts a turn and is stored under it appears once; a message stored
      // under one completed turn and starting another appears twice, as the joined pairs did.
      yield* turn("t-1", "completed", "u-1");
      yield* message("u-1", "t-1", "user", "2026-09-12T00:00:02.000Z");
      yield* message("r-1", "t-1", "assistant", "2026-09-12T00:00:03.000Z");
      yield* turn("t-2", "completed", "r-1");
      // A turnless user message starting a completed turn (queued, then dispatched).
      yield* turn("t-3", "completed", "u-3");
      yield* message("u-3", null, "user", "2026-09-12T00:00:04.000Z");
      assert.deepStrictEqual(yield* texts, ["u-1", "r-1", "r-1", "u-3"]);

      // More than the side chat takes: the read stops at 201 rows, the oldest first, and the
      // handler refuses the context (it holds over 200).
      for (const n of sequenced(240)) {
        yield* message(
          `r-3-${String(n).padStart(3, "0")}`,
          "t-3",
          "assistant",
          "2026-09-12T00:01:00.000Z",
        );
      }
      const capped = yield* capturing(/UNION ALL/, texts);
      assert.equal(capped.result.length, 201);
      assert.deepStrictEqual(capped.result.slice(0, 6), [
        "u-1",
        "r-1",
        "r-1",
        "u-3",
        "r-3-001",
        "r-3-002",
      ]);
      assert.equal(capped.result.at(-1), "r-3-197");

      assert.equal(capped.statements.length, 1);
      const plan = yield* planOf(capped.statements[0]!);
      assert.isTrue(
        plan.some((detail) =>
          /SEARCH t USING INDEX \S+ \(thread_id=\? AND turn_id=\?\)/.test(detail),
        ),
        JSON.stringify(plan),
      );
      assert.isFalse(
        plan.some((detail) => /SCAN (t|m)\b/.test(detail)),
        JSON.stringify(plan),
      );

      yield* sql`DELETE FROM projection_thread_messages WHERE thread_id = ${threadId}`;
      yield* sql`DELETE FROM projection_turns WHERE thread_id = ${threadId}`;
    }),
  );

  it.effect("looks for background-task evidence only in threads that recorded a task", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("evidence-gate");
      const now = "2026-10-01T00:00:00.000Z";
      yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
        VALUES (${threadId}, 'evidence-project', 'Worker', '{"instanceId":"codex","model":"gpt-5"}', 'full-access', 'default', ${now}, ${now})`;
      yield* sql`INSERT INTO projection_thread_sessions (thread_id, status, provider_name, runtime_session_id, updated_at)
        VALUES (${threadId}, 'ready', 'codex', 'epoch', ${now})`;
      const add = (id: string, sequence: number, kind: string, payload: object) =>
        sql`INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES (${id}, ${threadId}, NULL, 'info', ${kind}, 'Ran', ${JSON.stringify(payload)}, ${sequence}, ${now})`;
      const evidence = capturing(
        /AS "hasRecords"|WITH sampled AS/,
        query.getThreadWindow!({
          threadId,
          limits: { messages: 1, proposedPlans: 1, activities: 1, checkpoints: 1 },
        }),
      );

      yield* add("tool", 1, "tool.completed", { output: "x".repeat(10_000) });
      const without = yield* evidence;
      assert.lengthOf(without.statements, 1);
      // Every activity lookup of the check is answered by an index alone: no row, no payload.
      const activitySteps = (yield* planOf(without.statements[0]!)).filter((step) =>
        step.includes("projection_thread_activities"),
      );
      assert.isNotEmpty(activitySteps);
      assert.isTrue(
        activitySteps.every((step) => /^SEARCH \S+ USING COVERING INDEX/.test(step)),
        JSON.stringify(activitySteps),
      );

      yield* add("task", 2, "task.started", {
        taskId: "live",
        runtimeSessionId: "epoch",
        agentKind: "background",
        isBackgrounded: true,
      });
      yield* add("later", 3, "tool.completed", {});
      const withTask = yield* evidence;
      assert.lengthOf(withTask.statements, 2);
      assert.isTrue(
        withTask.result.thread.activities.some(
          (activity) => activity.kind === "background-work.checkpoint",
        ),
      );
    }),
  );

  it.effect("sends the newest context report with a window that no longer holds it", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("context-report");
      const at = (second: number) => `2026-10-01T00:00:${String(second).padStart(2, "0")}.000Z`;
      yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
        VALUES (${threadId}, 'report-project', 'Worker', '{"instanceId":"codex","model":"gpt-5"}', 'full-access', 'default', ${at(0)}, ${at(0)})`;
      const add = (id: string, second: number, kind: string, payload: object) =>
        sql`INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES (${id}, ${threadId}, NULL, 'info', ${kind}, 'Ran', ${JSON.stringify(payload)}, NULL, ${at(second)})`;
      const window = capturing(
        /kind = 'context-window\.updated'/,
        query.getThreadWindow!({
          threadId,
          limits: { messages: 1, proposedPlans: 1, activities: 3, checkpoints: 1 },
        }),
      );
      const ids = Effect.map(window, ({ result }) =>
        result.thread.activities.map((activity) => activity.id as string),
      );
      yield* add("older", 1, "context-window.updated", { usedTokens: 10 });
      yield* add("newest", 2, "context-window.updated", { usedTokens: 20 });
      yield* add("unusable", 3, "context-window.updated", {});
      for (const n of [4, 5, 6, 7]) yield* add(`agent-${n}`, n, "subagent.updated", {});
      assert.deepStrictEqual(yield* ids, ["newest", "agent-5", "agent-6", "agent-7"]);

      const { statements } = yield* window;
      assert.lengthOf(statements, 1);
      const plan = yield* planOf(statements[0]!);
      assert.isTrue(
        plan.every((step) => /^SEARCH a USING INDEX \S+kind_order/.test(step)),
        JSON.stringify(plan),
      );

      // One the window holds is newer than any before it.
      yield* add("latest", 8, "context-window.updated", { usedTokens: 30 });
      assert.deepStrictEqual(yield* ids, ["agent-6", "agent-7", "latest"]);
    }),
  );

  it.effect("reads the newest finished reply of a period with one backwards seek", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("reply-within");
      const at = (second: number) => `2026-10-01T00:00:0${second}.000Z`;
      yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
        VALUES (${threadId}, 'reply-project', 'Worker', '{"instanceId":"codex","model":"gpt-5"}', 'full-access', 'default', ${at(0)}, ${at(0)})`;
      for (const [id, role, second, streaming] of [
        ["early", "assistant", 1, 0],
        ["reply-a", "assistant", 3, 0],
        ["reply-b", "assistant", 3, 0],
        ["question", "user", 4, 0],
        ["unfinished", "assistant", 5, 1],
        ["next", "assistant", 6, 0],
      ] as const) {
        yield* sql`INSERT INTO projection_thread_messages
          (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
          VALUES (${id}, ${threadId}, NULL, ${role}, ${`text of ${id}`}, ${streaming}, ${at(second)}, ${at(second)})`;
      }
      const read = (from: number, before: number) =>
        query.getThreadAssistantTextWithin!({
          threadId,
          createdFrom: at(from),
          createdBefore: at(before),
        });
      const { result, statements } = yield* capturing(/AS message/, read(3, 6));
      assert.deepEqual(result, Option.some("text of reply-b"));
      assert.deepEqual(yield* read(1, 3), Option.some("text of early"));
      assert.deepEqual(yield* read(4, 6), Option.none());
      const plan = yield* planOf(statements[0]!);
      assert.isTrue(
        plan.some((step) =>
          /^SEARCH message USING INDEX \S+ \(thread_id=\? AND created_at>\? AND created_at<\?\)/.test(
            step,
          ),
        ),
        JSON.stringify(plan),
      );
      assert.isFalse(plan.some((step) => step.includes("TEMP B-TREE FOR ORDER BY")));

      yield* sql`UPDATE projection_threads SET deleted_at = ${at(9)} WHERE thread_id = ${threadId}`;
      assert.deepEqual(yield* read(3, 6), Option.none());
    }),
  );
});
