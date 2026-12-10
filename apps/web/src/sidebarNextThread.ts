/**
 * "Send and go to the next thread" (`composer.sendAndNextThread`). The sidebar pane on screen
 * knows its list's order and plans the move; the chat view runs the plan once the node accepted
 * the send. The plan is made before the turn starts, because starting it can move the thread in
 * the list (the inbox puts a working thread under Active now).
 */

/**
 * What opens the thread after `threadKey` in the pane's list, or null after its last thread and
 * when the pane does not show `threadKey`.
 */
export type PlanNextThread = (threadKey: string) => (() => void) | null;

// Only the pane on screen registers: a hidden pane's effects are unmounted.
const planners: PlanNextThread[] = [];

/** Registers the planner of the pane on screen; returns what removes it. */
export function registerNextThreadPlanner(planner: PlanNextThread): () => void {
  planners.push(planner);
  return () => {
    const index = planners.lastIndexOf(planner);
    if (index !== -1) planners.splice(index, 1);
  };
}

/** Null when no sidebar pane is on screen, or `threadKey` has no next thread in its list. */
export function planNextThread(threadKey: string): (() => void) | null {
  return planners.at(-1)?.(threadKey) ?? null;
}
