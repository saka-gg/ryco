/**
 * Task reads, writes and start reservations. Loaded by LocalTaskService on the first
 * operation. The service owns the database connection, restart recovery and change feed.
 */
import { createHash } from "node:crypto";
import {
  ClientThreadTurnStartCommand,
  KanbanGetInput,
  KanbanSaveInput,
  KanbanSnapshot,
  LOCAL_TASK_MAX_FILE_TOTAL_BYTES,
  LOCAL_TASK_MAX_FILES,
  type LocalTask,
  LocalTaskCreateInput,
  type LocalTaskDelegation,
  type LocalTaskDelegationStatus,
  LocalTaskDelegateInput,
  LocalTaskDeleteInput,
  LocalTaskError,
  LocalTaskFile,
  LocalTaskLink,
  LocalTaskListInput,
  LocalTaskRecord,
  LocalTaskRemoveFileInput,
  LocalTaskUpdateInput,
  type ProjectId,
} from "@ryco/contracts";
import {
  aggregateLocalTaskStatus,
  repositoryTaskUrlMatches,
  taskIssueLinkKey,
} from "@ryco/shared/localTasks";
import { Effect, Schema } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { type DelegatedRun, readDelegatedRuns } from "../persistence/delegatedRunStatus.ts";
import type { LocalTaskServiceShape } from "./LocalTaskService.ts";
import type { LocalTaskChangeFeed } from "./taskChangeFeed.ts";
import { deleteTaskFiles } from "./taskFiles.ts";

type TurnStartCommand = LocalTaskDelegateInput["command"];
type TaskRuntime = Omit<LocalTaskServiceShape, "changes">;

const error = (reason: LocalTaskError["reason"], message: string) =>
  new LocalTaskError({ reason, message });
const mapError = (cause: unknown) =>
  Schema.is(LocalTaskError)(cause)
    ? cause
    : Schema.isSchemaError(cause)
      ? error("invalid", "Task input is invalid.")
      : error("persistence", "Task storage is unavailable.");
const conflict = () => error("conflict", "Task changed. Reload before editing.");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => sha256(JSON.stringify(value));

/** Stored through the JSON codec, so dates inside source-control contexts decode back. */
const LayoutsJson = Schema.fromJsonString(KanbanSnapshot.fields.boards);
const TaskLinkJson = Schema.fromJsonString(LocalTaskLink);
const TurnStartCommandJson = Schema.toCodecJson(ClientThreadTurnStartCommand);
const encodeRecord = (record: LocalTaskRecord) =>
  JSON.stringify(Schema.encodeSync(LocalTaskRecord)(record));

/** Long enough for any dispatch error the user should read, short enough to bound the row. */
const MAX_START_ERROR_CHARS = 2_000;
const FAILED_START_ERROR = "The chat could not be started.";
/** A replayed start orchestration rejected: it can never run, so the chat starts again with a new command. */
const startFailed = (message: string | null) =>
  error("conflict", message?.trim() ? message : FAILED_START_ERROR);

interface TaskRow {
  task_id: string;
  revision: number;
  task_json: string;
  create_digest: string;
  deleted_at: string | null;
}
interface StartRow {
  command_id: string;
  task_id: string;
  sequence: number;
  thread_id: string;
  message_id: string;
  branch: string | null;
  command_digest: string;
  file_ids_json: string;
  dispatched: number;
  failed_at: string | null;
  error: string | null;
  created_at: string;
}

const parseRecord = (row: TaskRow) =>
  Schema.decodeUnknownSync(LocalTaskRecord)(JSON.parse(row.task_json));

/**
 * A chat's status from its delegated run. `failed` means the chat never got going: its turn start
 * failed, was refused, or a Stop cancelled it before any turn. A first turn that bound did run,
 * however it ended (a Stop, a restart, a provider error), so the chat is there to look at: it
 * reads `review` like a completed one, and whatever the user does in it next is the chat's own.
 */
const delegationStatus = ({ state, turnBound }: DelegatedRun): LocalTaskDelegationStatus => {
  switch (state) {
    case "completed":
      return "review";
    case "failed":
    case "interrupted":
      return turnBound ? "review" : "failed";
    case "rejected":
      return "failed";
    default:
      return state;
  }
};

const toDelegation = (start: StartRow, status: LocalTaskDelegationStatus) =>
  ({
    commandId: start.command_id,
    threadId: start.thread_id,
    messageId: start.message_id,
    sequence: start.sequence,
    branch: start.branch,
    dispatched: start.dispatched === 1,
    status,
    error: start.failed_at === null ? null : start.error,
    createdAt: start.created_at,
  }) as LocalTaskDelegation;

export function makeLocalTaskRuntime({
  sql,
  taskFilesDir,
  feed,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly taskFilesDir: string;
  readonly feed: LocalTaskChangeFeed;
}): TaskRuntime {
  const rowFor = (taskId: string) =>
    Effect.gen(function* () {
      const rows =
        yield* sql<TaskRow>`SELECT task_id, revision, task_json, create_digest, deleted_at
          FROM local_tasks WHERE task_id = ${taskId}`;
      const row = rows[0];
      if (!row || row.deleted_at !== null)
        return yield* Effect.fail(error("not-found", "Task not found."));
      return row;
    });
  const recordFor = (row: TaskRow) =>
    Effect.try({
      try: () => parseRecord(row),
      catch: () => error("persistence", "Task storage is unavailable."),
    });
  const checkProject = (projectId: ProjectId | null) =>
    Effect.gen(function* () {
      if (projectId === null) return;
      const rows =
        yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`;
      if (!rows.length)
        return yield* Effect.fail(error("invalid", "The task project is unavailable."));
    });

  /** Share the page's run reads and skip the ones whose status is already final. */
  const presentMany = (rows: ReadonlyArray<TaskRow>) =>
    Effect.gen(function* () {
      if (rows.length === 0) return [];
      const records = yield* Effect.forEach(rows, recordFor);
      const starts = yield* sql<StartRow>`SELECT command_id, task_id, sequence, thread_id,
            message_id, branch, command_digest, file_ids_json, dispatched, failed_at, error, created_at
          FROM local_task_delegations
          WHERE ${sql.in(
            "task_id",
            records.map((record) => record.taskId),
          )}
          ORDER BY task_id, sequence`;
      const startsByTask = new Map<string, StartRow[]>();
      for (const start of starts) {
        const list = startsByTask.get(start.task_id);
        if (list) list.push(start);
        else startsByTask.set(start.task_id, [start]);
      }
      const projectIds = [
        ...new Set(
          records.flatMap((record) =>
            record.state !== "done" && record.projectId !== null ? [record.projectId] : [],
          ),
        ),
      ];
      const liveProjects = new Set(
        projectIds.length === 0
          ? []
          : (yield* sql<{ project_id: string }>`SELECT project_id FROM projection_projects
                WHERE deleted_at IS NULL AND ${sql.in("project_id", projectIds)}`).map(
              (row) => row.project_id,
            ),
      );
      const open = new Set(records.filter((r) => r.state !== "done").map((r) => r.taskId));
      const activeStarts = starts.filter(
        (start) => start.failed_at === null && open.has(start.task_id),
      );
      const runs = yield* readDelegatedRuns(
        sql,
        activeStarts.map((start) => ({
          threadId: start.thread_id,
          messageId: start.message_id,
          commandId: start.command_id,
          dispatched: start.dispatched === 1,
        })),
      );
      const statusByStart = new Map(
        activeStarts.map((start, index) => [start, delegationStatus(runs[index]!)]),
      );
      return records.map((record) => {
        const done = record.state === "done";
        const delegations = (startsByTask.get(record.taskId) ?? []).map((start) =>
          toDelegation(
            start,
            start.failed_at !== null ? "failed" : done ? "review" : statusByStart.get(start)!,
          ),
        );
        const status: LocalTask["status"] = done
          ? "done"
          : record.projectId !== null && !liveProjects.has(record.projectId)
            ? "unavailable"
            : aggregateLocalTaskStatus(delegations.map((delegation) => delegation.status));
        return { ...record, status, delegations } satisfies LocalTask;
      });
    });
  const present = (row: TaskRow) =>
    presentMany([row]).pipe(Effect.map((tasks) => tasks[0] as LocalTask));

  const save = (row: TaskRow, record: LocalTaskRecord) =>
    Effect.gen(function* () {
      const next: LocalTaskRecord = {
        ...record,
        revision: row.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      const taskJson = encodeRecord(next);
      const changed =
        yield* sql`UPDATE local_tasks SET revision = ${next.revision}, task_json = ${taskJson}
          WHERE task_id = ${row.task_id} AND revision = ${row.revision} AND deleted_at IS NULL RETURNING task_id`;
      if (!changed.length) return yield* Effect.fail(conflict());
      return { ...row, revision: next.revision, task_json: taskJson } satisfies TaskRow;
    });
  const validateRevision = (row: TaskRow, expected: number) =>
    row.revision === expected ? Effect.void : Effect.fail(conflict());
  const get = (taskId: string) =>
    rowFor(taskId).pipe(Effect.flatMap(present), Effect.mapError(mapError));
  const commandDigest = (command: TurnStartCommand) =>
    Schema.encodeEffect(TurnStartCommandJson)(command).pipe(
      Effect.map((encoded) => {
        const json = JSON.stringify(encoded);
        return { json, digest: sha256(json) };
      }),
    );

  /**
   * The stored start with this command id, checked to be the same start: the same task, thread
   * and message (a resend restamps the message's time and may refresh its attached context, so
   * the rest of the command can differ, as it may for orchestration's own command ids); null
   * when there is none. An unsent start whose command orchestration accepted is marked
   * dispatched here (its first attempt lost the race with a restart or a dropped response). A
   * start whose command orchestration refused fails with its error: it can never run, and
   * answering it like a start that did would report a chat that isn't there. A start that
   * failed before orchestration took its command (its worktree setup failed, or a restart cut
   * it off) never ran: it is `superseded`, and the command (changed or not, since a resend
   * restamps the message) is reserved again in its place, the way a draft resends a failed
   * worktree launch.
   */
  const findStart = (taskId: string, command: TurnStartCommand) =>
    Effect.gen(function* () {
      const start = (yield* sql<StartRow>`SELECT command_id, task_id, sequence, thread_id,
            message_id, branch, command_digest, file_ids_json, dispatched, failed_at, error, created_at
          FROM local_task_delegations WHERE command_id = ${command.commandId}`)[0];
      if (!start) return null;
      if (start.task_id !== taskId)
        return yield* Effect.fail(error("conflict", "The chat start command changed."));
      // A dispatched start needs no receipt: orchestration took it.
      const receipt =
        start.dispatched === 1
          ? null
          : (yield* sql<{
              status: string;
              aggregate_id: string;
              error: string | null;
            }>`SELECT status, aggregate_id, error FROM orchestration_command_receipts WHERE command_id = ${command.commandId}`)[0];
      if (start.failed_at !== null && receipt === undefined)
        return { start, needsDispatch: true, superseded: true };
      if (start.thread_id !== command.threadId || start.message_id !== command.message.messageId)
        return yield* Effect.fail(error("conflict", "The chat start command changed."));
      if (start.dispatched === 1) return { start, needsDispatch: false, superseded: false };
      if (receipt?.status === "accepted" && receipt.aggregate_id === command.threadId) {
        yield* sql`UPDATE local_task_delegations SET dispatched = 1, failed_at = NULL, error = NULL
            WHERE command_id = ${command.commandId}`;
        return {
          start: { ...start, dispatched: 1, failed_at: null, error: null },
          needsDispatch: false,
          superseded: false,
        };
      }
      if (receipt?.status === "rejected")
        return yield* Effect.fail(startFailed(receipt.error ?? start.error));
      // Orchestration answers a repeated command id from its receipt; only an unseen one runs.
      return { start, needsDispatch: receipt === undefined, superseded: false };
    });
  const startFiles = (start: StartRow, record: LocalTaskRecord) => {
    const fileIds = new Set(JSON.parse(start.file_ids_json) as ReadonlyArray<string>);
    return record.files.filter((file) => fileIds.has(file.fileId));
  };

  // Published only after the write committed, so a list read stamped with the feed's position
  // holds every change counted in it.
  const changed = (taskId: string, deleted = false) => feed.publish(taskId, deleted);
  /** The task a start belongs to, for its change: none once the start is gone. */
  const changedStart = (commandId: string) =>
    sql<{
      task_id: string;
    }>`SELECT task_id FROM local_task_delegations WHERE command_id = ${commandId}`.pipe(
      Effect.flatMap((rows) => (rows[0] ? changed(rows[0].task_id) : Effect.void)),
      Effect.ignore,
    );

  const newRecord = (decoded: LocalTaskCreateInput, now: string): LocalTaskRecord => {
    const { ensureIssue, ...fields } = decoded;
    return {
      ...fields,
      revision: 0,
      links: ensureIssue ? [ensureIssue] : (decoded.links ?? []),
      files: [],
      state: decoded.state ?? "todo",
      createdAt: now,
      updatedAt: now,
    };
  };
  const creationRow = (input: LocalTaskCreateInput, record: LocalTaskRecord) => ({
    task_id: record.taskId,
    revision: 0,
    task_json: encodeRecord(record),
    create_digest: digest(input),
    deleted_at: null,
  });

  const updateRecord = (decoded: LocalTaskUpdateInput, projectId?: ProjectId) =>
    Effect.gen(function* () {
      const row = yield* rowFor(decoded.taskId);
      yield* validateRevision(row, decoded.expectedRevision);
      const record = yield* recordFor(row);
      if (
        projectId !== undefined &&
        (record.projectId !== projectId ||
          (decoded.projectId !== undefined && decoded.projectId !== projectId))
      )
        return yield* Effect.fail(
          error("invalid", "A board can only change its own project's tasks."),
        );
      if (decoded.title !== undefined && !decoded.title.trim())
        return yield* Effect.fail(error("invalid", "Task title is required."));
      if (decoded.projectId !== undefined && decoded.projectId !== record.projectId) {
        // Its chats run in the project; moving the task would orphan them. A start holds
        // the project while it may have a chat there: its thread is live, or it was not
        // sent yet and nothing says it failed. One that failed before its chat existed,
        // or whose chat was deleted, has nothing to orphan. (Clients mirror this with
        // `taskProjectLocked`.)
        const started = yield* sql`SELECT 1 FROM local_task_delegations starts
                  LEFT JOIN projection_threads threads ON threads.thread_id = starts.thread_id
                  WHERE starts.task_id = ${record.taskId} AND (
                    (threads.thread_id IS NOT NULL AND threads.deleted_at IS NULL)
                    OR (threads.thread_id IS NULL AND starts.dispatched = 0 AND starts.failed_at IS NULL
                      AND NOT EXISTS (SELECT 1 FROM orchestration_command_receipts receipts
                        WHERE receipts.command_id = starts.command_id AND receipts.status = 'rejected')))
                  LIMIT 1`;
        if (started.length)
          return yield* Effect.fail(error("invalid", "A task with chats cannot move projects."));
        yield* checkProject(decoded.projectId);
      }
      // A custom priority label describes the previous priority until a regular task
      // editor changes it. Preserve all unrelated board details in both directions.
      const kanban =
        decoded.kanban ??
        (record.kanban && decoded.priority !== undefined && decoded.priority !== record.priority
          ? { tags: record.kanban.tags, additionalAssignees: record.kanban.additionalAssignees }
          : record.kanban);
      return yield* save(row, {
        ...record,
        ...(kanban ? { kanban } : {}),
        ...(decoded.threadGroup ? { threadGroup: decoded.threadGroup } : {}),
        ...(decoded.assignee !== undefined ? { assignee: decoded.assignee } : {}),
        title: decoded.title ?? record.title,
        notes: decoded.notes ?? record.notes,
        priority: decoded.priority ?? record.priority,
        dueAt: decoded.dueAt === undefined ? record.dueAt : decoded.dueAt,
        projectId: decoded.projectId === undefined ? record.projectId : decoded.projectId,
        state: decoded.state ?? record.state,
        links: decoded.links ?? record.links,
      });
    });

  // Tasks can be reassigned or removed outside Kanban. Use one indexed lookup per
  // distinct task in a single SQL query, regardless of how many boards contain it.
  const missingReferences = (projectId: ProjectId, ids: Set<string>) =>
    ids.size === 0
      ? Effect.succeed([])
      : sql<{ id: string }>`
      SELECT ref.value AS id FROM json_each(${JSON.stringify([...ids])}) ref
      LEFT JOIN local_tasks t ON t.task_id = ref.value AND t.deleted_at IS NULL
        AND json_extract(t.task_json, '$.projectId') = ${projectId}
      WHERE t.task_id IS NULL`;

  const service: TaskRuntime = {
    getKanban: (input) =>
      Effect.gen(function* () {
        const { projectId } = yield* Schema.decodeUnknownEffect(KanbanGetInput)(input);
        const rows = yield* sql<{ revision: number | null; boards_json: string | null }>`
        SELECT k.revision, k.boards_json FROM projection_projects p
        LEFT JOIN project_kanban k ON k.project_id = p.project_id
        WHERE p.project_id = ${projectId} AND p.deleted_at IS NULL`;
        const row = rows[0];
        if (!row) return yield* Effect.fail(error("invalid", "The task project is unavailable."));
        if (row.boards_json === null || row.revision === null) return { revision: 0, boards: [] };
        const boards = yield* Schema.decodeUnknownEffect(LayoutsJson)(row.boards_json).pipe(
          Effect.mapError(() =>
            error("persistence", "Could not read the project's Kanban boards."),
          ),
        );
        // Hide stale placements on read. The next layout save drops them from disk.
        const ids = new Set(
          boards.flatMap((board) => board.columns.flatMap((column) => column.taskIds)),
        );
        const missing = yield* missingReferences(projectId, ids);
        if (!missing.length) return { revision: row.revision, boards };
        const stale = new Set(missing.map((row) => row.id));
        const visible = boards.map(({ columns, ...board }) =>
          Object.assign(board, {
            columns: columns.map(({ taskIds, ...column }) =>
              Object.assign(column, {
                taskIds: taskIds.filter((id) => !stale.has(id)),
              }),
            ),
          }),
        );
        return { revision: row.revision, boards: visible };
      }).pipe(Effect.mapError(mapError)),
    saveKanban: (input) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(KanbanSaveInput)(input);
        const { projectId, expectedRevision, boards, create = [], update = [] } = decoded;
        const boardIds = new Set<string>();
        const references = new Set<string>();
        for (const board of boards) {
          if (boardIds.has(board.id))
            return yield* Effect.fail(error("invalid", "Duplicate board ID."));
          boardIds.add(board.id);
          const columnIds = new Set<string>();
          const tasks = new Set<string>();
          for (const column of board.columns) {
            if (columnIds.has(column.id))
              return yield* Effect.fail(error("invalid", "Duplicate column ID."));
            columnIds.add(column.id);
            for (const id of column.taskIds) {
              if (tasks.has(id))
                return yield* Effect.fail(
                  error("invalid", "A task can appear only once per board."),
                );
              tasks.add(id);
              references.add(id);
            }
          }
        }
        const changedIds = [...create, ...update].map((task) => task.taskId);
        if (new Set(changedIds).size !== changedIds.length)
          return yield* Effect.fail(error("invalid", "Edit a task only once in each board save."));
        if (
          create.some(
            (task) => task.projectId !== projectId || task.ensureIssue || !task.title.trim(),
          )
        )
          return yield* Effect.fail(
            error("invalid", "New tasks must belong to this project and have a title."),
          );
        const json = JSON.stringify(boards);
        const layoutBytes = Buffer.byteLength(json);
        if (layoutBytes > 3 * 1024 * 1024)
          return yield* Effect.fail(error("invalid", "The project's board layout exceeds 3 MiB."));
        const revision = expectedRevision + 1;
        const changedTasks = yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* checkProject(projectId);
            // Claim the expected version before touching tasks, even for the first board save.
            const written =
              expectedRevision === 0
                ? yield* sql`INSERT INTO project_kanban(project_id, revision, boards_json)
              VALUES (${projectId}, ${revision}, ${json}) ON CONFLICT(project_id) DO NOTHING RETURNING revision`
                : yield* sql`UPDATE project_kanban SET revision = ${revision}, boards_json = ${json}
              WHERE project_id = ${projectId} AND revision = ${expectedRevision} RETURNING revision`;
            if (!written.length)
              return yield* Effect.fail(
                error("conflict", "Kanban changed. Reload before editing."),
              );
            const now = new Date().toISOString();
            const created = create.map((task) => creationRow(task, newRecord(task, now)));
            if (created.length) {
              const inserted = yield* sql`INSERT INTO local_tasks ${sql.insert(created)}
            ON CONFLICT(task_id) DO NOTHING RETURNING task_id`;
              if (inserted.length !== created.length) return yield* Effect.fail(conflict());
            }
            const updated = yield* Effect.forEach(update, (task) => updateRecord(task, projectId));
            const missing = yield* missingReferences(projectId, references);
            if (missing.length)
              return yield* Effect.fail(
                error("conflict", "A board task moved or disappeared. Reload before editing."),
              );
            const result = yield* presentMany([...created, ...updated]);
            // Leave room for the RPC envelope under the relay's 4 MiB limit. Existing tasks
            // can include many chats or files that were not present in the input patch.
            if (layoutBytes + Buffer.byteLength(JSON.stringify(result)) > 3.5 * 1024 * 1024)
              return yield* Effect.fail(
                error("invalid", "This change is too large. Save fewer tasks at once."),
              );
            return result;
          }),
        );
        yield* Effect.forEach(changedIds, (id) => changed(id), { discard: true });
        return { revision, boards, changedTasks };
      }).pipe(Effect.mapError(mapError)),
    get,
    list: (input) =>
      Effect.gen(function* () {
        // Read before the page's query: every change counted in it committed before the read.
        const position = yield* feed.position;
        const decoded = yield* Schema.decodeUnknownEffect(LocalTaskListInput)(input);
        const limit = decoded.limit ?? 50;
        const rows =
          yield* sql<TaskRow>`SELECT task_id, revision, task_json, create_digest, deleted_at
            FROM local_tasks WHERE deleted_at IS NULL AND task_id > ${decoded.afterId ?? ""}
            ORDER BY task_id ASC LIMIT ${limit + 1}`;
        const tasks = yield* presentMany(rows.slice(0, limit));
        return {
          tasks,
          nextCursor: rows.length > limit ? tasks.at(-1)!.taskId : null,
          position,
        };
      }).pipe(Effect.mapError(mapError)),
    search: (input) =>
      Effect.gen(function* () {
        const state = input.state === "all" ? null : input.state;
        const projectId = input.projectId ?? null;
        const rows =
          yield* sql<TaskRow>`SELECT task_id, revision, task_json, create_digest, deleted_at
            FROM local_tasks WHERE deleted_at IS NULL
              AND (${state} IS NULL OR json_extract(task_json, '$.state') = ${state})
              AND (${projectId} IS NULL OR json_extract(task_json, '$.projectId') = ${projectId})
            ORDER BY json_extract(task_json, '$.updatedAt') DESC, task_id ASC`;
        const needle = input.query?.toLowerCase();
        const matching =
          needle === undefined
            ? rows
            : (yield* Effect.forEach(rows, (row) =>
                recordFor(row).pipe(
                  Effect.map((record) =>
                    record.title.toLowerCase().includes(needle) ||
                    record.notes.toLowerCase().includes(needle)
                      ? row
                      : null,
                  ),
                ),
              )).filter((row) => row !== null);
        const tasks = yield* presentMany(matching.slice(input.offset, input.offset + input.limit));
        return { tasks, total: matching.length };
      }).pipe(Effect.mapError(mapError)),
    create: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskCreateInput)(input);
            if (!decoded.title.trim())
              return yield* Effect.fail(error("invalid", "Task title is required."));
            const existing =
              (yield* sql<TaskRow>`SELECT task_id, revision, task_json, create_digest, deleted_at
                FROM local_tasks WHERE task_id = ${decoded.taskId}`)[0];
            if (existing) {
              if (existing.deleted_at !== null || existing.create_digest !== digest(decoded))
                return yield* Effect.fail(error("conflict", "Task identifier is already in use."));
              return yield* present(existing);
            }
            yield* checkProject(decoded.projectId);
            const { ensureIssue } = decoded;
            if (ensureIssue && (decoded.links !== undefined || decoded.state === "done"))
              return yield* Effect.fail(
                error("invalid", "An issue start requires an open task and its issue link."),
              );
            if (ensureIssue) {
              const identity = taskIssueLinkKey(ensureIssue);
              if (!decoded.projectId || !identity)
                return yield* Effect.fail(
                  error("invalid", "Choose a project and a fully qualified issue."),
                );
              // Only return a task that can be started in the requested project. Other
              // projects can show links to the same Jira or Linear ticket independently.
              const candidates = yield* sql<{ task_id: string; link: string }>`
                  SELECT t.task_id, link.value AS link
                  FROM local_tasks t, json_each(t.task_json, '$.links') link
                  WHERE t.deleted_at IS NULL
                    AND json_extract(t.task_json, '$.state') = 'todo'
                    AND json_extract(t.task_json, '$.projectId') = ${decoded.projectId}
                    AND json_extract(link.value, '$.kind') = ${ensureIssue.kind}
                    AND ${
                      ensureIssue.kind === "issue"
                        ? sql`json_extract(link.value, '$.number') = ${ensureIssue.number}`
                        : sql`json_extract(link.value, '$.key') = ${ensureIssue.key}`
                    }
                  ORDER BY t.task_id`;
              for (const candidate of candidates) {
                const link = yield* Schema.decodeUnknownEffect(TaskLinkJson)(candidate.link);
                if (
                  taskIssueLinkKey(link) === identity &&
                  (link.kind !== "issue" || repositoryTaskUrlMatches(link.url, ensureIssue.url))
                )
                  return yield* rowFor(candidate.task_id).pipe(Effect.flatMap(present));
              }
            }
            const record = newRecord(decoded, new Date().toISOString());
            yield* sql`INSERT INTO local_tasks ${sql.insert(creationRow(decoded, record))}`;
            return { ...record, status: record.state, delegations: [] } satisfies LocalTask;
          }),
        )
        .pipe(
          Effect.tap((task) => changed(task.taskId)),
          Effect.mapError(mapError),
        ),
    update: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskUpdateInput)(input);
            const saved = yield* updateRecord(decoded);
            return yield* present(saved);
          }),
        )
        .pipe(
          Effect.tap((task) => changed(task.taskId)),
          Effect.mapError(mapError),
        ),
    remove: (input) =>
      Effect.gen(function* () {
        const fileIds = yield* sql.withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskDeleteInput)(input);
            const row = yield* rowFor(decoded.taskId);
            yield* validateRevision(row, decoded.expectedRevision);
            const record = yield* recordFor(row);
            // A tombstone prevents a retried create from resurrecting a deleted task.
            yield* sql`UPDATE local_tasks SET deleted_at = ${new Date().toISOString()}, revision = revision + 1
                WHERE task_id = ${decoded.taskId} AND revision = ${decoded.expectedRevision}`;
            yield* sql`DELETE FROM local_task_delegations WHERE task_id = ${decoded.taskId}`;
            return record.files.map((file) => file.fileId);
          }),
        );
        yield* changed(input.taskId, true);
        // The chats keep their own copies; only the task's originals go.
        yield* deleteTaskFiles(taskFilesDir, fileIds);
        return { deleted: true as const };
      }).pipe(Effect.mapError(mapError)),
    getSettledDelegation: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskDelegateInput)(input);
            const replay = yield* findStart(decoded.taskId, decoded.command);
            if (!replay || replay.needsDispatch) return null;
            return yield* rowFor(decoded.taskId).pipe(Effect.flatMap(present));
          }),
        )
        .pipe(Effect.mapError(mapError)),
    reserveDelegation: (input, options) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskDelegateInput)(input);
            const command = decoded.command;
            const branch = command.bootstrap?.prepareWorktree?.branch ?? options?.branch ?? null;
            const stored = yield* commandDigest(command);
            let row = yield* rowFor(decoded.taskId);
            const record = yield* recordFor(row);
            const replay = yield* findStart(decoded.taskId, command);
            // A start that never ran gives way to its resend, which is checked like a new one.
            if (replay?.superseded)
              yield* sql`DELETE FROM local_task_delegations WHERE command_id = ${command.commandId}`;
            else if (replay) {
              // A resend that still has to run is what runs: keep it as the start's command.
              if (replay.needsDispatch && replay.start.command_digest !== stored.digest)
                yield* sql`UPDATE local_task_delegations
                    SET command_json = ${stored.json}, command_digest = ${stored.digest},
                      branch = ${branch}
                    WHERE command_id = ${command.commandId}`;
              return {
                task: yield* present(row),
                command,
                files: startFiles(replay.start, record),
                replayed: true,
                needsDispatch: replay.needsDispatch,
              };
            }
            if (record.state === "done")
              return yield* Effect.fail(
                error("invalid", "Reopen the task before starting a chat."),
              );
            // Starting a chat leaves the task's revision alone, so a client sends one only to
            // start from exactly what it shows.
            if (decoded.expectedRevision !== undefined)
              yield* validateRevision(row, decoded.expectedRevision);
            const claimed =
              yield* sql`SELECT 1 FROM local_task_delegations WHERE thread_id = ${command.threadId} AND message_id = ${command.message.messageId}
                UNION ALL SELECT 1 FROM orchestration_command_receipts WHERE command_id = ${command.commandId} LIMIT 1`;
            if (claimed.length)
              return yield* Effect.fail(
                error("conflict", "The chat start command or message is already in use."),
              );
            const bootstrap = command.bootstrap;
            if (bootstrap?.createChatProject !== undefined)
              return yield* Effect.fail(
                error("invalid", "A task's chat starts in a project, not as a chat without one."),
              );
            const found = (yield* sql<{
              project_id: ProjectId;
              deleted_at: string | null;
              trashed_at: string | null;
            }>`SELECT project_id, deleted_at, trashed_at FROM projection_threads WHERE thread_id = ${command.threadId}`)[0];
            // A permanently deleted thread's id can be created again, as orchestration allows: a
            // draft keeps its id across retries, and a failed first send deletes the thread it made.
            const thread =
              found &&
              bootstrap?.createThread !== undefined &&
              found.deleted_at !== null &&
              found.trashed_at === null
                ? undefined
                : found;
            let projectId: ProjectId;
            if (thread) {
              if (thread.deleted_at !== null)
                return yield* Effect.fail(error("invalid", "The target thread is unavailable."));
              if (bootstrap?.createThread !== undefined)
                return yield* Effect.fail(error("invalid", "The target thread already exists."));
              projectId = thread.project_id;
            } else {
              // The thread may not be projected yet: only a start that creates it may name it.
              if (bootstrap?.createThread === undefined)
                return yield* Effect.fail(
                  error("invalid", "Select an existing thread or create one for the task."),
                );
              projectId = bootstrap.createThread.projectId;
            }
            yield* checkProject(projectId);
            if (record.projectId !== null && record.projectId !== projectId)
              return yield* Effect.fail(
                error("invalid", "The chat belongs to another project than the task."),
              );
            const previousMessage =
              yield* sql`SELECT 1 FROM projection_thread_messages WHERE thread_id = ${command.threadId} AND message_id = ${command.message.messageId}
                UNION ALL SELECT 1 FROM projection_turns WHERE thread_id = ${command.threadId} AND pending_message_id = ${command.message.messageId} LIMIT 1`;
            if (previousMessage.length)
              return yield* Effect.fail(
                error("conflict", "Starting a chat requires a new user message."),
              );
            // Every task file travels with the message, inside one message's budget.
            const attachments = command.message.attachments;
            const fileCount = attachments.length + record.files.length;
            const fileBytes =
              attachments.reduce((total, attachment) => total + (attachment.sizeBytes ?? 0), 0) +
              record.files.reduce((total, file) => total + file.sizeBytes, 0);
            if (fileCount > LOCAL_TASK_MAX_FILES || fileBytes > LOCAL_TASK_MAX_FILE_TOTAL_BYTES)
              return yield* Effect.fail(
                error(
                  "invalid",
                  `The message and the task's files exceed one message's ${LOCAL_TASK_MAX_FILES} files or ${LOCAL_TASK_MAX_FILE_TOTAL_BYTES} bytes.`,
                ),
              );
            // A task without a project joins the one its first chat runs in.
            if (record.projectId === null) row = yield* save(row, { ...record, projectId });
            yield* sql`INSERT INTO local_task_delegations (command_id, task_id, sequence, thread_id,
                  message_id, branch, command_json, command_digest, file_ids_json, created_at)
                SELECT ${command.commandId}, ${record.taskId}, COALESCE(MAX(sequence), 0) + 1,
                  ${command.threadId}, ${command.message.messageId},
                  ${branch}, ${stored.json}, ${stored.digest},
                  ${JSON.stringify(record.files.map((file) => file.fileId))}, ${new Date().toISOString()}
                FROM local_task_delegations WHERE task_id = ${record.taskId}`;
            return {
              task: yield* present(row),
              command,
              files: record.files,
              replayed: false,
              needsDispatch: true,
            };
          }),
        )
        .pipe(
          Effect.tap((reservation) => changed(reservation.task.taskId)),
          Effect.mapError(mapError),
        ),
    markDelegated: (commandId) =>
      sql`UPDATE local_task_delegations SET dispatched = 1 WHERE command_id = ${commandId}`.pipe(
        Effect.andThen(changedStart(commandId)),
        Effect.asVoid,
        Effect.mapError(mapError),
      ),
    markDelegationFailed: (commandId, message) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            // A command orchestration accepted reached its chat, whatever failed after it.
            const accepted =
              yield* sql`SELECT 1 FROM orchestration_command_receipts WHERE command_id = ${commandId} AND status = 'accepted'`;
            if (accepted.length) {
              yield* sql`UPDATE local_task_delegations SET dispatched = 1 WHERE command_id = ${commandId}`;
              return false;
            }
            yield* sql`UPDATE local_task_delegations
                SET failed_at = ${new Date().toISOString()}, error = ${message.slice(0, MAX_START_ERROR_CHARS)}
                WHERE command_id = ${commandId} AND dispatched = 0 AND failed_at IS NULL`;
            return true;
          }),
        )
        .pipe(
          Effect.tap(() => changedStart(commandId)),
          Effect.mapError(mapError),
        ),
    addFile: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const file = yield* Schema.decodeUnknownEffect(LocalTaskFile)(input.file);
            const row = yield* rowFor(input.taskId);
            const record = yield* recordFor(row);
            // A retried add of a claimed upload names the same file.
            if (record.files.some((existing) => existing.fileId === file.fileId))
              return yield* present(row);
            yield* validateRevision(row, input.expectedRevision);
            const files = [...record.files, file];
            if (files.length > LOCAL_TASK_MAX_FILES)
              return yield* Effect.fail(
                error("invalid", `A task holds at most ${LOCAL_TASK_MAX_FILES} files.`),
              );
            if (
              files.reduce((total, entry) => total + entry.sizeBytes, 0) >
              LOCAL_TASK_MAX_FILE_TOTAL_BYTES
            )
              return yield* Effect.fail(
                error(
                  "invalid",
                  `A task's files add up to at most ${LOCAL_TASK_MAX_FILE_TOTAL_BYTES} bytes.`,
                ),
              );
            return yield* present(yield* save(row, { ...record, files }));
          }),
        )
        .pipe(
          Effect.tap((task) => changed(task.taskId)),
          Effect.mapError(mapError),
        ),
    removeFile: (input) =>
      Effect.gen(function* () {
        const task = yield* sql.withTransaction(
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(LocalTaskRemoveFileInput)(input);
            const row = yield* rowFor(decoded.taskId);
            yield* validateRevision(row, decoded.expectedRevision);
            const record = yield* recordFor(row);
            if (!record.files.some((file) => file.fileId === decoded.fileId))
              return yield* Effect.fail(error("not-found", "Task file not found."));
            const saved = yield* save(row, {
              ...record,
              files: record.files.filter((file) => file.fileId !== decoded.fileId),
            });
            return yield* present(saved);
          }),
        );
        yield* changed(task.taskId);
        // The same bytes added again since (a file's id comes from them) are the task's again.
        const heldAgain = yield* get(task.taskId).pipe(
          Effect.map((current) => current.files.some((file) => file.fileId === input.fileId)),
          Effect.orElseSucceed(() => false),
        );
        if (!heldAgain) yield* deleteTaskFiles(taskFilesDir, [input.fileId]);
        return task;
      }).pipe(Effect.mapError(mapError)),
  };
  // A write and its change go together: a caller interrupted after the commit (a client that
  // disconnected) must not leave the other clients without word of it.
  return {
    ...service,
    saveKanban: (input) => Effect.uninterruptible(service.saveKanban(input)),
    create: (input) => Effect.uninterruptible(service.create(input)),
    update: (input) => Effect.uninterruptible(service.update(input)),
    remove: (input) => Effect.uninterruptible(service.remove(input)),
    reserveDelegation: (input, options) =>
      Effect.uninterruptible(service.reserveDelegation(input, options)),
    markDelegated: (commandId) => Effect.uninterruptible(service.markDelegated(commandId)),
    markDelegationFailed: (commandId, message) =>
      Effect.uninterruptible(service.markDelegationFailed(commandId, message)),
    addFile: (input) => Effect.uninterruptible(service.addFile(input)),
    removeFile: (input) => Effect.uninterruptible(service.removeFile(input)),
  };
}
