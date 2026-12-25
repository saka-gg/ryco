import { createPullRequestReviewController } from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";

import { readRpcClient, readEnvironmentSession } from "../../connection/environmentApi";
import { mobileAppLifecycle } from "../../platform/appLifecycle";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { canMarkPullRequestFilesViewed } from "@ryco/mobile-core/features/pullRequests/model/pullRequestActionsModel";

type Controller = ReturnType<typeof createPullRequestReviewController>;
export type PullRequestFilesViewedSnapshot = ReturnType<Controller["getSnapshot"]>;

const EMPTY: PullRequestFilesViewedSnapshot = {
  data: null,
  error: null,
  pendingPaths: new Set(),
  isLoading: false,
};

const OFFLINE = "This node is not connected. Reconnect to it to mark files viewed.";

function sourceControl(environmentId: EnvironmentId) {
  const client = readRpcClient(environmentId);
  if (client === null) throw new Error(OFFLINE);
  return client.sourceControl;
}

export interface PullRequestFilesViewed extends PullRequestFilesViewedSnapshot {
  /**
   * Whether this session may mark files now: the node takes changes and the
   * session's role allows it. When false the boxes show the state read-only
   * and `setViewed` does nothing, instead of sending a change the node refuses.
   */
  readonly canMark: boolean;
  readonly refresh: () => Promise<void>;
  readonly setViewed: (path: string, viewed: boolean) => Promise<void>;
}

/**
 * Which files of a pull request the viewer marked viewed, kept on the host
 * (GitHub's own "Viewed" boxes) through the shared review controller, so the
 * phone, the web and github.com agree. Read when the screen opens and again
 * each time the app returns to the foreground.
 */
export function usePullRequestFilesViewed(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly headSha: string | null;
  readonly active: boolean;
  readonly viewer: string | null;
  readonly baseRefName: string | null;
  readonly baseSha: string | null;
  readonly current: boolean;
  readonly readsStillCurrent: () => boolean;
  readonly session: object | null;
}): PullRequestFilesViewed {
  const { environmentId, cwd, number, headSha, active, session, viewer } = input;
  const environment = useHomeEnvironments().find((entry) => entry.environmentId === environmentId);
  const allowed = canMarkPullRequestFilesViewed({
    mutationReady: environment?.mutationReady === true,
    role: environment?.role,
  });
  const key = JSON.stringify([
    environmentId,
    cwd,
    number,
    headSha,
    input.baseRefName,
    input.baseSha,
    viewer,
    active,
  ]);
  const current = useRef<{ key: string; controller: Controller; session: object } | null>(null);
  const [state, setState] = useState<{
    key: string;
    session: object;
    snapshot: PullRequestFilesViewedSnapshot;
  } | null>(null);

  useEffect(() => {
    if (
      !active ||
      environmentId === null ||
      cwd === null ||
      number === null ||
      !session ||
      !viewer ||
      !headSha
    )
      return;
    const reference = String(number);
    const controller = createPullRequestReviewController({
      read: () =>
        readEnvironmentSession(environmentId) === session
          ? sourceControl(environmentId).getChangeRequestFilesViewed({ cwd, reference })
          : Promise.reject(new Error(OFFLINE)),
      write: (payload) => {
        if (
          readEnvironmentSession(environmentId) !== session ||
          payload.expectedHeadSha !== headSha
        ) {
          return Promise.reject(
            new Error("The pull request changed. Refresh the files before marking them viewed."),
          );
        }
        return sourceControl(environmentId).setChangeRequestFileViewed({
          cwd,
          reference,
          ...payload,
        });
      },
    });
    current.current = { key, controller, session };
    const unsubscribe = controller.subscribe(() =>
      setState({ key, session, snapshot: controller.getSnapshot() }),
    );
    void controller.refresh();
    const unsubscribeLifecycle = mobileAppLifecycle.subscribe((event) => {
      if (event === "foreground" || event === "online") void controller.refresh();
    });
    return () => {
      unsubscribeLifecycle();
      unsubscribe();
      controller.dispose();
      if (current.current?.controller === controller) current.current = null;
    };
  }, [active, cwd, environmentId, headSha, key, number, session, viewer]);

  const snapshot = state?.key === key && state.session === session ? state.snapshot : EMPTY;
  const canMark =
    allowed &&
    input.current &&
    snapshot.data !== null &&
    snapshot.data.headSha === headSha &&
    !snapshot.isLoading &&
    !snapshot.error;
  return {
    ...snapshot,
    canMark,
    refresh: () =>
      current.current?.key === key ? current.current.controller.refresh() : Promise.resolve(),
    setViewed: (path, viewed) =>
      canMark &&
      current.current?.key === key &&
      current.current.session === session &&
      input.readsStillCurrent()
        ? current.current.controller.setViewed(path, viewed)
        : Promise.resolve(),
  };
}
