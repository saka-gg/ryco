import { ThreadId } from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlitePersistenceMemory } from "./Layers/Sqlite.ts";
import { readStartedOverLink } from "./threadLinkOriginQueries.ts";

const AT = "2026-12-12T00:00:00.000Z";

it.layer(SqlitePersistenceMemory)("readStartedOverLink", (it) => {
  it.effect("finds a turn started over a link on the thread or any thread it descends from", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let sequence = 0;
      const insertThread = (threadId: string, parent: string | null, relationship = "delegated") =>
        sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json,
            runtime_mode, interaction_mode, created_at, updated_at,
            lineage_parent_thread_id, lineage_root_thread_id, lineage_relationship)
          VALUES (${threadId}, 'project', ${threadId}, '{}', 'full-access', 'default', ${AT},
            ${AT}, ${parent}, ${parent}, ${parent === null ? null : relationship})`;
      const turnStart = (threadId: string, origin?: Record<string, unknown>) => {
        sequence += 1;
        return sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id,
            stream_version, event_type, occurred_at, command_id, causation_event_id,
            correlation_id, actor_kind, payload_json, metadata_json)
          VALUES (${`event-${sequence}`}, 'thread', ${threadId}, ${sequence},
            'thread.turn-start-requested', ${AT}, NULL, NULL, NULL, 'client',
            ${JSON.stringify({ threadId, ...(origin === undefined ? {} : { origin }) })}, '{}')`;
      };

      yield* insertThread("from-link", null);
      yield* turnStart("from-link", { connection: "remote", linkedNodeLabel: "Mac mini" });
      yield* turnStart("from-link");
      yield* insertThread("its-task", "from-link");
      yield* turnStart("its-task");
      yield* insertThread("its-fork", "its-task", "forked");
      yield* insertThread("local", null);
      yield* turnStart("local", { connection: "remote" });
      yield* turnStart("local", { connection: "relay" });
      yield* insertThread("local-task", "local");

      const startedOverLink = (threadId: string) =>
        readStartedOverLink(sql, ThreadId.make(threadId));
      assert.isTrue(yield* startedOverLink("from-link"));
      // A local hop never launders the origin: delegated or forked, it carries on.
      assert.isTrue(yield* startedOverLink("its-task"));
      assert.isTrue(yield* startedOverLink("its-fork"));
      // Turns from another device are not turns from a linked node.
      assert.isFalse(yield* startedOverLink("local"));
      assert.isFalse(yield* startedOverLink("local-task"));
      assert.isFalse(yield* startedOverLink("unprojected"));
    }),
  );
});
