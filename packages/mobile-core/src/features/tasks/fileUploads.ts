import {
  planTaskFileAdds,
  TASK_FILE_INLINE_MAX_BYTES,
  type TaskFileCandidate,
} from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId, LocalTaskFile } from "@ryco/contracts";
import { createStore } from "zustand/vanilla";

import type { TaskRuntime } from "./runtime.ts";
import { taskFileProblemText, type TaskTexts } from "./texts.ts";

export interface PendingTaskFile {
  /** `upload:<uuid>`, never a stored file id. */
  readonly key: string;
  readonly name: string;
  readonly type: "image" | "file";
  readonly sizeBytes: number;
  /** 0..1. */
  readonly progress: number;
  readonly error: string | null;
}

interface TaskFileUploadsState {
  readonly byTask: Readonly<Record<string, ReadonlyArray<PendingTaskFile>>>;
}

/** A picked photo or file as the shared rules read it, and how the app gives its bytes. */
export interface PickedTaskFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  /** Its bytes as a data URL; null for a file that only streams. */
  readonly readDataUrl: (() => string | Promise<string>) | null;
  /** Sends its bytes to the machine that handed out `uploadToken`. */
  readonly transfer: (input: {
    readonly environmentId: EnvironmentId;
    readonly uploadToken: string;
    /** 0 to 1. */
    readonly onProgress: (progress: number) => void;
  }) => Promise<unknown>;
}

/**
 * Adding files to a task from the phone: photos and files picked the way the
 * composer picks them, checked against the shared task file rules
 * (`planTaskFileAdds`), streamed to the machine when it takes uploads (else
 * sent inline), then added to the task through its writer. Files on their way
 * show on the task sheet until they land; a chat started meanwhile waits for
 * them, since the machine hands a chat the files its task holds.
 */
export function createTaskFileUploads(deps: {
  readonly runtime: Pick<TaskRuntime, "mobileLocalTaskWriter">;
  readonly newId: () => string;
  readonly texts: () => TaskTexts;
  readonly reportFailure: (title: string, message: string) => void;
}) {
  const pendingFiles = createStore<TaskFileUploadsState>(() => ({ byTask: {} }));

  const sending = new Map<string, Set<Promise<void>>>();

  /** Resolves once every file on its way to the task has landed (or failed). */
  function whenTaskFilesSent(taskId: string): Promise<void> {
    const files = sending.get(taskId);
    return files ? Promise.all(files).then(() => undefined) : Promise.resolve();
  }

  function track(taskId: string, sent: Promise<void>): void {
    let files = sending.get(taskId);
    if (!files) {
      files = new Set();
      sending.set(taskId, files);
    }
    const tracked = files;
    tracked.add(sent);
    void sent.finally(() => {
      tracked.delete(sent);
      if (tracked.size === 0 && sending.get(taskId) === tracked) sending.delete(taskId);
    });
  }

  function patchPending(
    taskId: string,
    key: string,
    update: (file: PendingTaskFile) => PendingTaskFile | null,
  ): void {
    pendingFiles.setState((state) => {
      const files = state.byTask[taskId];
      if (!files?.some((file) => file.key === key)) return state;
      const next = files.flatMap((file) => {
        if (file.key !== key) return [file];
        const updated = update(file);
        return updated ? [updated] : [];
      });
      const byTask = { ...state.byTask };
      if (next.length > 0) byTask[taskId] = next;
      else delete byTask[taskId];
      return { byTask };
    });
  }

  /** Takes a failed upload off the sheet. */
  function dismissPendingTaskFile(taskId: string, key: string): void {
    patchPending(taskId, key, () => null);
  }

  async function sendFile(input: {
    readonly environmentId: EnvironmentId;
    readonly taskId: string;
    readonly key: string;
    readonly candidate: TaskFileCandidate<PickedTaskFile>;
    readonly streams: boolean;
  }): Promise<void> {
    const { candidate, taskId, key } = input;
    const writer = deps.runtime.mobileLocalTaskWriter(input.environmentId);
    const described = {
      name: candidate.name,
      mimeType: candidate.mimeType,
      sizeBytes: candidate.file.size,
    };
    const { readDataUrl, transfer, size } = candidate.file;
    let added: { readonly uploadToken: string } | { readonly dataUrl: string };
    try {
      if (readDataUrl !== null && (!input.streams || size <= TASK_FILE_INLINE_MAX_BYTES)) {
        added = { dataUrl: await readDataUrl() };
      } else {
        const { uploadToken } = await writer.createFileUpload({ taskId, ...described });
        await transfer({
          environmentId: input.environmentId,
          uploadToken,
          onProgress: (progress) => patchPending(taskId, key, (file) => ({ ...file, progress })),
        });
        added = { uploadToken };
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : deps.texts()("files.uploadFailed");
      patchPending(taskId, key, (file) => ({ ...file, error: message }));
      return;
    }
    // The add queues behind the task's other saves; a refusal is reported by the writer.
    await writer.addFile(taskId, { ...described, ...added });
    patchPending(taskId, key, () => null);
  }

  /**
   * Adds what the person picked to the task. `streamingMaxBytes`
   * is the machine's upload limit when it takes streamed uploads, else null.
   */
  function addPickedTaskFiles(input: {
    readonly environmentId: EnvironmentId;
    readonly taskId: string;
    readonly picked: ReadonlyArray<PickedTaskFile>;
    readonly stored: ReadonlyArray<LocalTaskFile>;
    readonly streamingMaxBytes: number | null;
  }): void {
    const pending = (pendingFiles.getState().byTask[input.taskId] ?? []).filter(
      (file) => file.error === null,
    );
    const plan = planTaskFileAdds({
      files: input.picked,
      heldCount: input.stored.length + pending.length,
      heldBytes:
        input.stored.reduce((total, file) => total + file.sizeBytes, 0) +
        pending.reduce((total, file) => total + file.sizeBytes, 0),
      streamingMaxBytes: input.streamingMaxBytes,
      inlineMaxBytes: input.streamingMaxBytes === null ? TASK_FILE_INLINE_MAX_BYTES : null,
    });
    if (plan.problem) {
      const t = deps.texts();
      deps.reportFailure(t("files.refused"), taskFileProblemText(plan.problem, t));
    }
    if (plan.accepted.length === 0) return;
    const added = plan.accepted.map((candidate) => ({
      candidate,
      file: {
        key: `upload:${deps.newId()}`,
        name: candidate.name,
        type: candidate.type,
        sizeBytes: candidate.file.size,
        progress: 0,
        error: null,
      } satisfies PendingTaskFile,
    }));
    pendingFiles.setState((state) => ({
      byTask: {
        ...state.byTask,
        [input.taskId]: [...(state.byTask[input.taskId] ?? []), ...added.map(({ file }) => file)],
      },
    }));
    for (const { candidate, file } of added)
      track(
        input.taskId,
        sendFile({
          environmentId: input.environmentId,
          taskId: input.taskId,
          key: file.key,
          candidate,
          streams: input.streamingMaxBytes !== null,
        }).catch(() => patchPending(input.taskId, file.key, () => null)),
      );
  }

  return { pendingFiles, whenTaskFilesSent, dismissPendingTaskFile, addPickedTaskFiles };
}

export type TaskFileUploads = ReturnType<typeof createTaskFileUploads>;
