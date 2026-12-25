import type { EnvironmentApi, VcsStatusResult } from "@ryco/contracts";

/**
 * Follows a checkout's VCS status on its own machine: read once, again whenever the machine's
 * stream was interrupted, and with every change it streams. Returns the stop.
 */
export function watchRepositoryStatus(
  api: Pick<EnvironmentApi, "vcs">,
  cwd: string,
  on: {
    readonly status: (status: VcsStatusResult) => void;
    readonly failure: (error: unknown) => void;
  },
): () => void {
  let current = true;
  const publish = (status: VcsStatusResult) => {
    if (current) on.status(status);
  };
  const refresh = () => {
    void api.vcs
      .refreshStatus({ cwd })
      .then(publish)
      .catch((error: unknown) => {
        if (current) on.failure(error);
      });
  };
  refresh();
  const unsubscribe = api.vcs.onStatus({ cwd }, publish, { onResubscribe: refresh });
  return () => {
    current = false;
    unsubscribe();
  };
}
