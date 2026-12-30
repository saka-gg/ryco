import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";

import { readRpcClient, readEnvironmentSession } from "../../connection/environmentApi";
import { mobileAppLifecycle } from "../../platform/appLifecycle";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { canMarkPullRequestFilesViewed } from "@ryco/mobile-core/features/pullRequests/model/pullRequestActionsModel";
import {
  createPullRequestFilesViewed,
  NO_FILES_VIEWED,
  pullRequestFilesViewedSettled,
  type PullRequestFilesViewedSnapshot,
} from "@ryco/mobile-core/features/pullRequests/pullRequestFilesViewed";

type Controller = ReturnType<typeof createPullRequestFilesViewed>;

const CONNECTION = { readClient: readRpcClient, readSession: readEnvironmentSession };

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
  const { environmentId, cwd, number, headSha, active, session, viewer, baseRefName, baseSha } =
    input;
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
    baseRefName,
    baseSha,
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
    const controller = createPullRequestFilesViewed(CONNECTION, {
      environmentId,
      cwd,
      number,
      headSha,
      baseRefName,
      baseSha,
      viewer,
      session,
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
  }, [active, baseRefName, baseSha, cwd, environmentId, headSha, key, number, session, viewer]);

  const snapshot =
    state?.key === key && state.session === session ? state.snapshot : NO_FILES_VIEWED;
  const canMark = allowed && input.current && pullRequestFilesViewedSettled(snapshot, headSha);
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
