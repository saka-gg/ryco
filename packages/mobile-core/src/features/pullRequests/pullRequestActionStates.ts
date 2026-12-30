import { createCell } from "../../bridge/source.ts";
import type { PullRequestActionsState } from "./pullRequestActions.ts";

const UNTOUCHED: PullRequestActionsState = {
  method: null,
  deleteBranch: null,
  pending: null,
  error: null,
  notice: null,
  seen: null,
};

/**
 * What a pull request's own screen and those of its files share while one of them is open: the
 * change that is on its way, how the last one ended, and the revision the reader looked at first.
 * With one of these each, two screens would send the same review twice, and a file opened after a
 * push would pass over the new commits.
 */
export function createActionStates() {
  interface Open {
    readonly cell: ReturnType<typeof createCell<PullRequestActionsState>>;
    screens: number;
  }
  const open = new Map<string, Open>();

  return function openActionState(key: string) {
    let entry = open.get(key);
    if (entry === undefined || (entry.screens === 0 && entry.cell.read().pending === null)) {
      // The last screen closed before the host refused: the next one says so.
      const error = entry?.cell.read().error ?? null;
      entry = { cell: createCell<PullRequestActionsState>({ ...UNTOUCHED, error }), screens: 0 };
      open.set(key, entry);
    }
    const { cell } = entry;
    const shared = entry;
    shared.screens += 1;
    return {
      cell,
      close: () => {
        shared.screens -= 1;
        // One that is on its way stays, and with it that nothing else goes out meanwhile.
        if (shared.screens === 0 && cell.read().pending === null && open.get(key) === shared)
          open.delete(key);
      },
    };
  };
}
