import { ThreadId } from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlitePersistenceMemory } from "./Layers/Sqlite.ts";
import { readDelegationTree } from "./delegationTreeQueries.ts";

const AT = "2026-10-31T00:00:00.000Z";

const insertThread = (
  threadId: string,
  lineage?: { readonly parent: string; readonly root: string; readonly relationship: string },
  deletedAt: string | null = null,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json,
        runtime_mode, interaction_mode, created_at, updated_at, deleted_at,
        lineage_parent_thread_id, lineage_root_thread_id, lineage_relationship)
      VALUES (${threadId}, 'project', ${threadId}, '{}', 'full-access', 'default', ${AT}, ${AT},
        ${deletedAt}, ${lineage?.parent ?? null}, ${lineage?.root ?? null},
        ${lineage?.relationship ?? null})`;
  });

it.layer(SqlitePersistenceMemory)("readDelegationTree", (it) => {
  it.effect("reads a thread's depth, root and the tree's live task count", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertThread("root");
      yield* insertThread("a", { parent: "root", root: "root", relationship: "delegated" });
      yield* insertThread("b", { parent: "a", root: "root", relationship: "delegated" });
      yield* insertThread("gone", { parent: "root", root: "root", relationship: "delegated" }, AT);
      yield* insertThread("fork", { parent: "b", root: "root", relationship: "forked" });

      assert.deepStrictEqual(yield* readDelegationTree(sql, ThreadId.make("b")), {
        depth: 2,
        rootThreadId: ThreadId.make("root"),
        treeTasks: 2,
      });
      assert.deepStrictEqual(yield* readDelegationTree(sql, ThreadId.make("root")), {
        depth: 0,
        rootThreadId: ThreadId.make("root"),
        treeTasks: 2,
      });
      // A fork starts its own tree.
      assert.deepStrictEqual(yield* readDelegationTree(sql, ThreadId.make("fork")), {
        depth: 0,
        rootThreadId: ThreadId.make("fork"),
        treeTasks: 0,
      });
      assert.isNull(yield* readDelegationTree(sql, ThreadId.make("missing")));
    }),
  );

  it.effect("counts the tasks the tree's threads started on linked nodes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertThread("linked-root");
      yield* insertThread("linked-task", {
        parent: "linked-root",
        root: "linked-root",
        relationship: "delegated",
      });
      yield* insertThread("elsewhere");
      const insertCreate = (
        proposalId: string,
        threadId: string,
        steps: ReadonlyArray<string>,
        actionKind = "createThreads",
      ) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO agent_control_proposals (proposal_id, request_id,
              principal_scope, principal_json, action_kind, plan_version, plan_json, plan_digest,
              risk_tags_json, prompt_summary, status, created_at, updated_at, expires_at)
            VALUES (${proposalId}, ${proposalId}, ${`provider-session:${threadId}`}, '{}',
              ${actionKind}, 1, '{}', 'digest', '[]', NULL, 'completed', ${AT}, ${AT}, ${AT})`;
          yield* sql`INSERT INTO agent_control_operations (operation_id, proposal_id,
              action_kind, status, attempt, state_json, created_at, updated_at)
            VALUES (${`op-${proposalId}`}, ${proposalId}, ${actionKind}, 'completed', 1,
              ${JSON.stringify({ completedSteps: steps })}, ${AT}, ${AT})`;
        });
      // Two tasks went out from the root, one from its task; the third entry never went out.
      yield* insertCreate("p-root", "linked-root", [
        "linked-turn-started:0",
        "linked-turn-started:1",
      ]);
      yield* insertCreate("p-task", "linked-task", ["linked-turn-started:0", "other-step"]);
      // Neither another tree's creates nor other kinds count.
      yield* insertCreate("p-elsewhere", "elsewhere", ["linked-turn-started:0"]);
      yield* insertCreate("p-send", "linked-root", ["linked-turn-started:0"], "sendMessage");

      assert.deepStrictEqual(yield* readDelegationTree(sql, ThreadId.make("linked-task")), {
        depth: 1,
        rootThreadId: ThreadId.make("linked-root"),
        // The local task and the three tasks on linked nodes.
        treeTasks: 4,
      });
      assert.strictEqual(
        (yield* readDelegationTree(sql, ThreadId.make("elsewhere")))?.treeTasks,
        1,
      );
    }),
  );
});
