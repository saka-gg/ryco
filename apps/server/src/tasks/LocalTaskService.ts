/**
 * The task service keeps restart recovery and one change feed live from startup.
 * Its queries and writes load together only when a caller first runs an operation.
 */
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  type KanbanGetInput,
  type KanbanSaveInput,
  type KanbanSaveResult,
  type KanbanSnapshot,
  type LocalTask,
  type LocalTaskChange,
  type LocalTaskCreateInput,
  type LocalTaskDelegateInput,
  type LocalTaskDeleteInput,
  LocalTaskError,
  type LocalTaskFile,
  type LocalTaskListInput,
  type LocalTaskListResult,
  type LocalTaskRemoveFileInput,
  type LocalTaskUpdateInput,
} from "@ryco/contracts";
import { Context, Effect, Layer, Option, type Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { onFirstUse } from "../onFirstUse.ts";
import { makeLocalTaskChangeFeed } from "./taskChangeFeed.ts";

type TaskEffect<A> = Effect.Effect<A, LocalTaskError>;
type TurnStartCommand = LocalTaskDelegateInput["command"];

/** A reserved (or replayed) chat start, and whether it still has to be dispatched. */
export interface LocalTaskDelegationReservation {
  readonly task: LocalTask;
  readonly command: TurnStartCommand;
  /** The task files the start carries into its first message. */
  readonly files: ReadonlyArray<LocalTaskFile>;
  readonly replayed: boolean;
  /**
   * False once the start reached orchestration: dispatching it again could only repeat work. (A
   * replay of a start orchestration refused is not reserved at all; it fails.)
   */
  readonly needsDispatch: boolean;
}

export interface LocalTaskServiceShape {
  readonly getKanban: (input: KanbanGetInput) => TaskEffect<KanbanSnapshot>;
  readonly saveKanban: (input: KanbanSaveInput) => TaskEffect<KanbanSaveResult>;
  readonly list: (input: LocalTaskListInput) => TaskEffect<LocalTaskListResult>;
  /**
   * The tasks matching a filter, most recently changed first: one page of them in whole, and how
   * many match. Only that page's chats are read, however many tasks there are.
   */
  readonly search: (input: LocalTaskSearchInput) => TaskEffect<{
    readonly tasks: ReadonlyArray<LocalTask>;
    readonly total: number;
  }>;
  readonly get: (taskId: string) => TaskEffect<LocalTask>;
  readonly create: (input: LocalTaskCreateInput) => TaskEffect<LocalTask>;
  readonly update: (input: LocalTaskUpdateInput) => TaskEffect<LocalTask>;
  readonly remove: (input: LocalTaskDeleteInput) => TaskEffect<{ deleted: true }>;
  /**
   * The task, when this start already reached its chat and needs no dispatch; otherwise null. A
   * start orchestration refused fails again with its error (see `reserveDelegation`).
   */
  readonly getSettledDelegation: (input: LocalTaskDelegateInput) => TaskEffect<LocalTask | null>;
  /**
   * Reserves a new start, or replays one with the same command id. A replay of a start that
   * orchestration refused fails with that error instead of answering: its command can never run,
   * and a client resending it (a Retry) must start again with a new one. A start that failed
   * before orchestration took it is reserved again with the resent command.
   */
  readonly reserveDelegation: (
    input: LocalTaskDelegateInput,
    options?: {
      /** The chat's branch when the node made its worktree itself, without a bootstrap. */
      readonly branch?: string | null;
    },
  ) => TaskEffect<LocalTaskDelegationReservation>;
  readonly markDelegated: (commandId: string) => TaskEffect<void>;
  /**
   * Records that a start failed, unless orchestration accepted its command: then it reached its
   * chat and reads dispatched, and this succeeds with false. True means nothing of the start
   * reached orchestration, so what the attempt prepared for it (its file copies) is unused.
   */
  readonly markDelegationFailed: (commandId: string, message: string) => TaskEffect<boolean>;
  readonly addFile: (input: {
    readonly taskId: string;
    readonly expectedRevision: number;
    readonly file: LocalTaskFile;
  }) => TaskEffect<LocalTask>;
  readonly removeFile: (input: LocalTaskRemoveFileInput) => TaskEffect<LocalTask>;
  /** Each task a call above changed (created, edited, deleted, a file or a chat start), from now on. */
  readonly changes: Stream.Stream<LocalTaskChange>;
}
export class LocalTaskService extends Context.Service<LocalTaskService, LocalTaskServiceShape>()(
  "ryco/tasks/LocalTaskService",
) {}

export const INTERRUPTED_START_ERROR = "The chat start was interrupted by a restart.";
/** Leaves a file alone while an upload or add that wrote it may still be on its way. */
const ORPHAN_TASK_FILE_GRACE_MS = 60 * 60 * 1000;

export interface LocalTaskSearchInput {
  /** Open (`todo`), completed (`done`) or every task (`all`). */
  readonly state: "todo" | "done" | "all";
  readonly projectId?: string | undefined;
  /** Text the title or notes contain, in any case. */
  readonly query?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/**
 * Settles the starts a stopped process left unsent: one orchestration accepted did reach its
 * chat; one with no receipt never will, so it failed. A rejected start keeps its receipt, which
 * already reports it failed.
 */
export const settleInterruptedLocalTaskStarts = (sql: SqlClient.SqlClient) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`UPDATE local_task_delegations SET dispatched = 1
        WHERE dispatched = 0 AND failed_at IS NULL AND EXISTS (
          SELECT 1 FROM orchestration_command_receipts receipts
          WHERE receipts.command_id = local_task_delegations.command_id AND receipts.status = 'accepted')`;
      yield* sql`UPDATE local_task_delegations
        SET failed_at = ${new Date().toISOString()}, error = ${INTERRUPTED_START_ERROR}
        WHERE dispatched = 0 AND failed_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM orchestration_command_receipts receipts
          WHERE receipts.command_id = local_task_delegations.command_id)`;
    }),
  );

/**
 * Deletes files in the task-file store that no live task references: uploads nobody added,
 * files of a task whose deletion was cut short. Skips streaming `.part` files and anything
 * written within the last hour, which an upload or add may still be about to reference.
 * Returns how many files it deleted.
 */
export const cleanupOrphanTaskFiles = (input: {
  readonly sql: SqlClient.SqlClient;
  readonly taskFilesDir: string;
  readonly nowMs: number;
}) =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise(() => readdir(input.taskFilesDir)).pipe(
      Effect.orElseSucceed((): string[] => []),
    );
    if (names.length === 0) return 0;
    const referenced = yield* input.sql<{ file_id: string | null }>`
      SELECT json_extract(file.value, '$.fileId') AS file_id
      FROM local_tasks,
        json_each(CASE WHEN json_valid(local_tasks.task_json) THEN local_tasks.task_json ELSE '{}' END, '$.files') AS file
      WHERE local_tasks.deleted_at IS NULL`;
    const live = new Set(referenced.flatMap((row) => (row.file_id ? [row.file_id] : [])));
    let deleted = 0;
    for (const name of names) {
      // A `.part` file is a copy still being written, or one a crash left: the grace below tells.
      if (live.has(name)) continue;
      const filePath = path.join(input.taskFilesDir, name);
      const info = yield* Effect.tryPromise(() => lstat(filePath)).pipe(Effect.option);
      if (
        Option.isNone(info) ||
        !info.value.isFile() ||
        input.nowMs - info.value.mtimeMs < ORPHAN_TASK_FILE_GRACE_MS
      )
        continue;
      const removed = yield* Effect.tryPromise(() => rm(filePath, { force: true })).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (removed) deleted += 1;
    }
    return deleted;
  });

export const makeLocalTaskService = (
  options: { readonly taskFilesDir: string },
  loadRuntime: () => Promise<typeof import("./LocalTaskServiceRuntime.ts")> = () =>
    import("./LocalTaskServiceRuntime.ts"),
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { taskFilesDir } = options;

    // Before any request: a start a restart cut off must not read as starting forever.
    yield* settleInterruptedLocalTaskStarts(sql).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to settle interrupted local task starts", { cause }),
      ),
    );
    yield* cleanupOrphanTaskFiles({ sql, taskFilesDir, nowMs: Date.now() }).pipe(
      Effect.tap((deleted) =>
        deleted > 0 ? Effect.log(`Deleted ${deleted} orphaned task files`) : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to clean up orphaned task files", { cause }),
      ),
      Effect.forkScoped,
    );

    // Subscribing before the first task read must work without loading SQL codecs or
    // opening a second feed. All operations publish to this exact feed after commit.
    const feed = yield* makeLocalTaskChangeFeed();
    const runtime = yield* onFirstUse(
      Effect.tryPromise({
        try: async () => (await loadRuntime()).makeLocalTaskRuntime({ sql, taskFilesDir, feed }),
        catch: () =>
          new LocalTaskError({ reason: "persistence", message: "Task storage is unavailable." }),
      }),
    );
    return LocalTaskService.of({
      changes: feed.changes,
      getKanban: (input) => Effect.flatMap(runtime, (tasks) => tasks.getKanban(input)),
      saveKanban: (input) => Effect.flatMap(runtime, (tasks) => tasks.saveKanban(input)),
      list: (input) => Effect.flatMap(runtime, (tasks) => tasks.list(input)),
      search: (input) => Effect.flatMap(runtime, (tasks) => tasks.search(input)),
      get: (taskId) => Effect.flatMap(runtime, (tasks) => tasks.get(taskId)),
      create: (input) => Effect.flatMap(runtime, (tasks) => tasks.create(input)),
      update: (input) => Effect.flatMap(runtime, (tasks) => tasks.update(input)),
      remove: (input) => Effect.flatMap(runtime, (tasks) => tasks.remove(input)),
      getSettledDelegation: (input) =>
        Effect.flatMap(runtime, (tasks) => tasks.getSettledDelegation(input)),
      reserveDelegation: (input, options) =>
        Effect.flatMap(runtime, (tasks) => tasks.reserveDelegation(input, options)),
      markDelegated: (commandId) =>
        Effect.flatMap(runtime, (tasks) => tasks.markDelegated(commandId)),
      markDelegationFailed: (commandId, message) =>
        Effect.flatMap(runtime, (tasks) => tasks.markDelegationFailed(commandId, message)),
      addFile: (input) => Effect.flatMap(runtime, (tasks) => tasks.addFile(input)),
      removeFile: (input) => Effect.flatMap(runtime, (tasks) => tasks.removeFile(input)),
    });
  });

export const LocalTaskServiceLive = Layer.effect(
  LocalTaskService,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return yield* makeLocalTaskService({ taskFilesDir: config.taskFilesDir });
  }),
);
