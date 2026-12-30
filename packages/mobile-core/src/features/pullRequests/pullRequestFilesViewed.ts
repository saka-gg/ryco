import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import { createPullRequestReviewController } from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId } from "@ryco/contracts";

type Controller = ReturnType<typeof createPullRequestReviewController>;
export type PullRequestFilesViewedSnapshot = ReturnType<Controller["getSnapshot"]>;

export const NO_FILES_VIEWED: PullRequestFilesViewedSnapshot = {
  data: null,
  error: null,
  pendingPaths: new Set(),
  isLoading: false,
};

const OFFLINE = "This node is not connected. Reconnect to it to mark files viewed.";
const CHANGED = "The pull request changed. Refresh the files before marking them viewed.";

export interface PullRequestFilesViewedTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly number: number;
  readonly headSha: string;
  readonly baseRefName: string | null;
  readonly baseSha: string | null;
  readonly viewer: string;
  /** The connection the pull request was read on. */
  readonly session: object;
}

export interface PullRequestFilesViewedDeps {
  readonly readClient: (environmentId: EnvironmentId) => Pick<WsRpcClient, "sourceControl"> | null;
  readonly readSession: (environmentId: EnvironmentId) => object | null;
}

/**
 * Which files of one revision of a pull request the viewer marked viewed, kept
 * on the host (GitHub's own "Viewed" boxes), so the phone, the web and the
 * host agree. A change is only sent on the connection, and for the head, the
 * marks were read for.
 */
export function createPullRequestFilesViewed(
  { readClient, readSession }: PullRequestFilesViewedDeps,
  { environmentId, cwd, number, headSha, session }: PullRequestFilesViewedTarget,
): Controller {
  const reference = String(number);
  const sourceControl = () => {
    const client = readClient(environmentId);
    if (client === null) throw new Error(OFFLINE);
    return client.sourceControl;
  };
  return createPullRequestReviewController({
    read: async () => {
      if (readSession(environmentId) !== session) throw new Error(OFFLINE);
      return sourceControl().getChangeRequestFilesViewed({ cwd, reference });
    },
    write: async (payload) => {
      if (readSession(environmentId) !== session || payload.expectedHeadSha !== headSha) {
        throw new Error(CHANGED);
      }
      return sourceControl().setChangeRequestFileViewed({ cwd, reference, ...payload });
    },
  });
}

/** The marks shown are those of the head on screen, and nothing is wrong with them. */
export const pullRequestFilesViewedSettled = (
  snapshot: PullRequestFilesViewedSnapshot,
  headSha: string | null,
): boolean =>
  snapshot.data !== null &&
  snapshot.data.headSha === headSha &&
  !snapshot.isLoading &&
  !snapshot.error;

const keyOf = (target: PullRequestFilesViewedTarget) =>
  JSON.stringify([
    target.environmentId,
    target.cwd,
    target.number,
    target.headSha,
    target.baseRefName,
    target.baseSha,
    target.viewer,
  ]);

/** The marks of every pull request on screen: its own screen and a file's share them. */
export function createSharedFilesViewed(deps: PullRequestFilesViewedDeps) {
  interface Open {
    readonly controller: Controller;
    readonly session: object;
    readers: number;
    /** Marks on their way to the host. */
    writes: number;
  }
  const open = new Map<string, Open>();
  /**
   * Whoever finishes a pull request leaves its last file while the mark is on its way: a new
   * reader would ask the host too early, and show the file as it was.
   */
  const release = (key: string, entry: Open) => {
    if (entry.readers > 0 || entry.writes > 0) return;
    entry.controller.dispose();
    if (open.get(key) === entry) open.delete(key);
  };

  /** One screen's reader; `show` names what it reads from now on. */
  return function createReader(onChange: () => void) {
    let shown: { readonly key: string; readonly entry: Open; readonly stop: () => void } | null =
      null;
    const leave = () => {
      if (shown === null) return;
      const { key, entry, stop } = shown;
      shown = null;
      stop();
      entry.readers -= 1;
      release(key, entry);
    };
    return {
      show: (target: PullRequestFilesViewedTarget | null) => {
        const key = target && keyOf(target);
        if (shown?.key === key && shown?.entry.session === target?.session) return;
        leave();
        if (target === null || key === null) return;
        let entry = open.get(key);
        if (entry === undefined || entry.session !== target.session) {
          entry = {
            controller: createPullRequestFilesViewed(deps, target),
            session: target.session,
            readers: 0,
            writes: 0,
          };
          open.set(key, entry);
          void entry.controller.refresh();
        }
        entry.readers += 1;
        shown = { key, entry, stop: entry.controller.subscribe(onChange) };
      },
      read: () => shown?.entry.controller.getSnapshot() ?? NO_FILES_VIEWED,
      refresh: async () => shown?.entry.controller.refresh(),
      /** Why the host refused, whose marks are then read again: also after the screen closed. */
      setViewed: async (path: string, viewed: boolean): Promise<string | null> => {
        if (shown === null) return null;
        const { key, entry } = shown;
        entry.writes += 1;
        await entry.controller.setViewed(path, viewed);
        entry.writes -= 1;
        const { error } = entry.controller.getSnapshot();
        if (error !== null) void entry.controller.refresh();
        release(key, entry);
        return error;
      },
      stop: leave,
    };
  };
}
