import type { LocalTask } from "@ryco/contracts";
import { LocalTask as LocalTaskSchema } from "@ryco/contracts/local-tasks";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

const decodeTask = Schema.decodeUnknownSync(LocalTaskSchema);
type Fields = Readonly<Record<string, unknown>>;

/** The ISO instant a task due `days` from today has. */
export function dueIn(days: number): string {
  const day = new Date();
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).toISOString();
}

export function localTask(taskId: string, fields: Fields = {}): LocalTask {
  const at = new Date().toISOString();
  return decodeTask({
    taskId,
    revision: 1,
    title: `Task ${taskId}`,
    notes: "",
    priority: "normal",
    dueAt: null,
    projectId: null,
    links: [],
    files: [],
    state: "todo",
    status: "todo",
    delegations: [],
    createdAt: at,
    updatedAt: at,
    ...fields,
  });
}

/** A machine's own task list, answering as a node does. */
export function createFakeTaskNode(initial: ReadonlyArray<LocalTask> = []) {
  const tasks = new Map(initial.map((task) => [task.taskId as string, task]));
  const read = (taskId: string): LocalTask => {
    const task = tasks.get(taskId);
    if (!task) throw new Error("The task is gone.");
    return task;
  };
  const save = (task: LocalTask, fields: Fields): LocalTask => {
    const next = decodeTask({
      ...task,
      ...fields,
      revision: task.revision + 1,
      ...("state" in fields ? { status: fields.state } : {}),
    });
    tasks.set(next.taskId, next);
    return next;
  };
  const server = {
    subscribeLocalTaskChanges: () => () => undefined,
    listLocalTasks: vi.fn(async () => ({ tasks: [...tasks.values()], nextCursor: null })),
    getLocalTask: vi.fn(async ({ taskId }: { taskId: string }) => read(taskId)),
    createLocalTask: vi.fn(async ({ taskId, ...fields }: Fields & { taskId: string }) => {
      const task = localTask(taskId, fields);
      tasks.set(taskId, task);
      return task;
    }),
    updateLocalTask: vi.fn(
      async ({ taskId, expectedRevision: _, ...fields }: Fields & { taskId: string }) =>
        save(read(taskId), fields),
    ),
    deleteLocalTask: vi.fn(async ({ taskId }: { taskId: string }) => {
      tasks.delete(taskId);
      return { taskId };
    }),
    addLocalTaskFile: vi.fn(
      async ({ taskId, name, mimeType, sizeBytes }: Fields & { taskId: string }) => {
        const task = read(taskId);
        return save(task, {
          files: [
            ...task.files,
            {
              fileId: `file-${task.files.length + 1}`,
              type: String(mimeType).startsWith("image/") ? "image" : "file",
              name,
              mimeType,
              sizeBytes,
              addedAt: new Date().toISOString(),
            },
          ],
        });
      },
    ),
    removeLocalTaskFile: vi.fn(async ({ taskId, fileId }: { taskId: string; fileId: string }) => {
      const task = read(taskId);
      return save(task, { files: task.files.filter((file) => file.fileId !== fileId) });
    }),
    delegateLocalTask: vi.fn(async ({ taskId }: { taskId: string; command: Fields }) =>
      read(taskId),
    ),
  };
  return { tasks, read, server };
}
