import { ThreadId } from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlitePersistenceMemory } from "./Layers/Sqlite.ts";
import { TURN_START_INDEX } from "./Migrations/103_EventLogTurnStartIndex.ts";
import { TURN_STEER_INDEX } from "./Migrations/110_EventLogTurnSteerIndex.ts";
import { readStartedOverLink, startedOverLinkQuery } from "./threadLinkOriginQueries.ts";

const AT = "2026-12-12T00:00:00.000Z";
const LINKED = { connection: "remote", linkedNodeLabel: "Mac mini" };

it.layer(SqlitePersistenceMemory)("readStartedOverLink", (it) => {
  it.effect("finds a turn started or steered over a link on the thread or its lineage", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let sequence = 0;
      const insertThread = (threadId: string, parent: string | null, relationship = "delegated") =>
        sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json,
            runtime_mode, interaction_mode, created_at, updated_at,
            lineage_parent_thread_id, lineage_root_thread_id, lineage_relationship)
          VALUES (${threadId}, 'project', ${threadId}, '{}', 'full-access', 'default', ${AT},
            ${AT}, ${parent}, ${parent}, ${parent === null ? null : relationship})`;
      const event = (
        type: "thread.turn-start-requested" | "thread.turn-steer-requested" | "thread.message-sent",
        threadId: string,
        origin?: Record<string, unknown>,
      ) => {
        sequence += 1;
        return sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id,
            stream_version, event_type, occurred_at, command_id, causation_event_id,
            correlation_id, actor_kind, payload_json, metadata_json)
          VALUES (${`event-${sequence}`}, 'thread', ${threadId}, ${sequence}, ${type}, ${AT},
            NULL, NULL, NULL, 'client',
            ${JSON.stringify({ threadId, ...(origin === undefined ? {} : { origin }) })}, '{}')`;
      };
      const turnStart = (threadId: string, origin?: Record<string, unknown>) =>
        event("thread.turn-start-requested", threadId, origin);

      yield* insertThread("from-link", null);
      yield* turnStart("from-link", LINKED);
      yield* turnStart("from-link");
      yield* insertThread("its-task", "from-link");
      yield* turnStart("its-task");
      yield* insertThread("its-fork", "its-task", "forked");
      // Created here, then steered by a linked node's agent: it worked for that node too.
      yield* insertThread("steered", null);
      yield* turnStart("steered", { connection: "local" });
      yield* event("thread.turn-steer-requested", "steered", LINKED);
      yield* insertThread("steered-task", "steered");
      yield* insertThread("local", null);
      yield* turnStart("local", { connection: "remote" });
      yield* turnStart("local", { connection: "relay" });
      yield* event("thread.turn-steer-requested", "local", { connection: "relay" });
      // Only turn starts and steers count: another event with the label is not one.
      yield* event("thread.message-sent", "local", LINKED);
      yield* insertThread("local-task", "local");

      const startedOverLink = (threadId: string) =>
        readStartedOverLink(sql, ThreadId.make(threadId));
      assert.isTrue(yield* startedOverLink("from-link"));
      // A local hop never launders the origin: delegated or forked, it carries on.
      assert.isTrue(yield* startedOverLink("its-task"));
      assert.isTrue(yield* startedOverLink("its-fork"));
      assert.isTrue(yield* startedOverLink("steered"));
      assert.isTrue(yield* startedOverLink("steered-task"));
      // Turns from another device are not turns from a linked node.
      assert.isFalse(yield* startedOverLink("local"));
      assert.isFalse(yield* startedOverLink("local-task"));
      assert.isFalse(yield* startedOverLink("unprojected"));
    }),
  );

  it.effect("seeks the turn-start and steer indexes instead of scanning a thread's events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [text, params] = startedOverLinkQuery(sql, ThreadId.make("thread-a")).compile();
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${text}`,
        params,
      );
      const details = plan.map((row) => row.detail).join("\n");
      assert.include(details, TURN_START_INDEX);
      assert.include(details, TURN_STEER_INDEX);
    }),
  );
});
