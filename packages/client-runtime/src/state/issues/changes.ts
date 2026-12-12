import type { IssueChange, IssueChangeScope, IssueRef } from "@ryco/contracts";

interface IssueChangeClient {
  readonly subscribeChanges: (
    input: { scope: IssueChangeScope },
    onChange: (change: IssueChange) => void,
  ) => () => void;
}

interface IssueWatch {
  readonly stop: () => void;
  users: number;
}

interface WatchRegistry {
  readonly watches: Map<string, IssueWatch>;
  readonly resets: Map<string, string>;
}

const byClient = new WeakMap<IssueChangeClient, WatchRegistry>();

/**
 * List and detail views share a cache and a single listener per checkout or
 * project. The callback must invalidate the entire matching cache family. A
 * replacement client has its own subscriptions. The first empty node reports
 * no prior writes; subsequent resets cover a reconnect or a slow reader.
 */
export function retainIssueChanges(
  client: IssueChangeClient,
  scope: IssueChangeScope,
  invalidate: (ref: IssueRef | null) => void,
  options?: {
    /** The same visible scope lost its client or permission and just resumed. */
    readonly reattaching: boolean;
    /** Authority may move before a framework runs the listener's cleanup. */
    readonly isCurrent: () => boolean;
  },
): () => void {
  let registry = byClient.get(client);
  if (!registry) {
    registry = { watches: new Map(), resets: new Map() };
    byClient.set(client, registry);
  }
  const { watches, resets } = registry;
  const key = JSON.stringify([
    scope.kind,
    scope.kind === "repository" ? null : scope.projectId,
    scope.kind === "jira" ? null : scope.cwd,
  ]);
  let watch = watches.get(key);
  if (!watch) {
    let active = true;
    let first = true;
    const stop = client.subscribeChanges({ scope }, (change) => {
      if (!active || (options && !options.isCurrent())) return;
      const initial = first;
      first = false;
      if (change.kind !== "resync") {
        invalidate(change.ref);
        return;
      }
      // Only a new mount may reuse a previous reset. A reconnect of an
      // active stream or a slow consumer always revalidates its visible data.
      const prior = resets.get(key);
      const position = change.feed ? JSON.stringify([change.feed, change.sequence]) : null;
      if (position !== null) {
        resets.delete(key);
        resets.set(key, position);
        if (resets.size > 128) {
          const oldest = resets.keys().next().value;
          if (oldest !== undefined) resets.delete(oldest);
        }
      }
      if (
        initial &&
        !options?.reattaching &&
        ((prior === undefined && change.sequence === 0) || prior === position)
      )
        return;
      invalidate(null);
    });
    watch = {
      users: 0,
      stop: () => {
        active = false;
        stop();
      },
    };
    watches.set(key, watch);
  }
  watch.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--watch.users !== 0) return;
    watches.delete(key);
    watch.stop();
  };
}
