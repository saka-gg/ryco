// FILE: useDeckTasks.ts
// Purpose: Stopping background tasks from the deck. It lives above the panel, so a Stop on its
//          way is still known after the panel closed.
// Layer: Composer
// Exports: taskKey, taskElapsed, useTaskStops, TaskStops

import type { BackgroundTask } from "@ryco/shared/backgroundWork";
import { useEffect, useRef, useState } from "react";

import { errorMessage } from "~/lib/errorMessage";

export const taskKey = (task: BackgroundTask): string =>
  `${task.runtimeSessionId}:${task.id}:${task.attempt}`;

/** How long a task has been active: up to its latest activation, and since when that runs. */
export function taskElapsed(
  task: BackgroundTask,
  connected: boolean,
): { readonly before: number; readonly since: number | null } {
  const since = task.activeSince ? Date.parse(task.activeSince) : NaN;
  if (!Number.isFinite(since)) return { before: task.elapsedMs, since: null };
  if (connected && task.status !== "idle") return { before: task.elapsedMs, since };
  return {
    before: task.elapsedMs + Math.max(0, Date.parse(task.updatedAt) - since || 0),
    since: null,
  };
}

/** The node taking a stop is not the task stopping: without word of that, it can be tried again. */
const UNCONFIRMED_MS = 20_000;

export interface TaskStops {
  readonly pending: ReadonlySet<string>;
  readonly errors: Readonly<Record<string, string>>;
  readonly stop: (task: BackgroundTask) => void;
}

const without = (errors: TaskStops["errors"], key: string): TaskStops["errors"] =>
  Object.fromEntries(Object.entries(errors).filter(([other]) => other !== key));

export function useTaskStops(onStopTask: ((task: BackgroundTask) => Promise<void>) | null) {
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const timers = useRef(new Map<string, number>());
  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) window.clearTimeout(timer);
      running.clear();
    };
  }, []);

  const settle = (key: string, error: string) => {
    const timer = timers.current.get(key);
    // Another outcome of the same request came first.
    if (timer === undefined) return;
    window.clearTimeout(timer);
    timers.current.delete(key);
    setPending((current) => new Set([...current].filter((other) => other !== key)));
    setErrors((current) => ({ ...current, [key]: error }));
  };

  const stop = (task: BackgroundTask) => {
    const key = taskKey(task);
    if (onStopTask === null || timers.current.has(key)) return;
    timers.current.set(
      key,
      window.setTimeout(
        () => settle(key, "Stop has not been confirmed. You can retry."),
        UNCONFIRMED_MS,
      ),
    );
    setPending((current) => new Set([...current, key]));
    setErrors((current) => without(current, key));
    // Being accepted is not being done: the task's own events remove it.
    onStopTask(task).catch((cause: unknown) =>
      settle(key, errorMessage(cause, "Could not stop this task.")),
    );
  };

  return { pending, errors, stop } satisfies TaskStops;
}
