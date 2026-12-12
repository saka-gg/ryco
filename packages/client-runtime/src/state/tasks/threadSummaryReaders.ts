import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import type { EnvironmentState } from "../threads/store.ts";
import { taskViewsOf, type LocalTasksEnvironmentState } from "./store.ts";

type SummaryTable = EnvironmentState["sidebarThreadSummaryById"];

/** Follow only the chats on this list. An unrelated thread can change on every
 * stream without a single task moving. A steady shell costs one identity check. */
export function taskSummaryReaders(
  machines: readonly { readonly environmentId: EnvironmentId }[],
  slices: readonly LocalTasksEnvironmentState[],
) {
  const wanted = new Map(machines.map(({ environmentId }) => [environmentId, new Set<ThreadId>()]));
  machines.forEach(({ environmentId }, index) => {
    const local = wanted.get(environmentId)!;
    for (const task of taskViewsOf(environmentId, slices[index]!)) {
      for (const start of task.delegations) local.add(start.threadId);
      for (const start of task.optimisticStarts) local.add(start.threadId);
      for (const link of task.links) {
        if (link.kind === "thread")
          wanted.get(link.environmentId ?? environmentId)?.add(link.threadId);
      }
    }
  });
  return machines.map(({ environmentId }) => {
    const ids = [...wanted.get(environmentId)!];
    let prior: SummaryTable | null = null;
    let rows: SummaryTable = {};
    return (table: SummaryTable) => {
      if (table === prior) return rows;
      prior = table;
      if (ids.some((id) => rows[id] !== table[id])) {
        rows = {};
        for (const id of ids) {
          const entry = table[id];
          if (entry) rows[id] = entry;
        }
      }
      return rows;
    };
  });
}
