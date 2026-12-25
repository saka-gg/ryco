import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  selectProjectByRef,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { GitLocalChangesResult, VcsStatusResult } from "@ryco/contracts";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";

import { createShared, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import { errorMessage } from "../composer/errorMessage.ts";
import { createOverlay } from "../thread/overlay.ts";
import { threadServices } from "../thread/services.ts";
import { watchRepositoryStatus } from "../newTask/repositoryWatch.ts";
import { resolveCheckoutCwd } from "./model/checkoutModel.ts";

export interface CheckoutParams {
  readonly environmentId: string;
  readonly projectId: string;
  readonly worktreeId: string | null;
}

/** Checkouts a reader goes back and forth between; what they answered shows at once. */
const RETAINED_CHECKOUTS = 6;

interface CheckoutData {
  readonly status: VcsStatusResult | null;
  readonly statusError: string | null;
  /** The status came over the connection there is now. */
  readonly live: boolean;
  readonly changes: GitLocalChangesResult | null;
  readonly changesError: string | null;
  readonly changesLoading: boolean;
}

const EMPTY: CheckoutData = {
  status: null,
  statusError: null,
  live: false,
  changes: null,
  changesError: null,
  changesLoading: false,
};

/**
 * What the machines say of the checkouts on screen: the status, streamed while somebody looks, and
 * the uncommitted patch, read again when the status moved. Memory only.
 */
function createCheckouts(core: PhoneCore) {
  const services = threadServices(core);
  const { supervisor } = services;
  const environments = homeEnvironmentsSource(core);
  const data = new Map<string, CheckoutData>();
  const watches = new Map<string, (listener: () => void) => () => void>();
  const listeners = new Set<() => void>();
  const busy = createOverlay<{ readonly action: string; readonly label: string }>();

  const keyOf = (environmentId: string, cwd: string) => JSON.stringify([environmentId, cwd]);
  const read = (key: string) => data.get(key) ?? EMPTY;
  const write = (key: string, change: Partial<CheckoutData>) => {
    const next = { ...read(key), ...change };
    data.delete(key);
    data.set(key, next);
    for (const known of data.keys()) {
      if (data.size <= RETAINED_CHECKOUTS) break;
      if (!watches.has(known)) data.delete(known);
    }
    for (const listener of [...listeners]) listener();
  };

  /** The folder on its machine, or null while this phone does not know it. */
  const resolve = (params: CheckoutParams) => {
    const state = useStore.getState();
    const environmentId = EnvironmentId.make(params.environmentId);
    const projectId = ProjectId.make(params.projectId);
    const project = selectProjectByRef(state, scopeProjectRef(environmentId, projectId)) ?? null;
    const worktree =
      params.worktreeId === null
        ? null
        : (selectSidebarWorktreesAcrossEnvironments(state).find(
            (candidate) =>
              candidate.environmentId === environmentId &&
              candidate.projectId === projectId &&
              candidate.id === params.worktreeId,
          ) ?? null);
    const environment =
      environments.read().find((candidate) => candidate.environmentId === environmentId) ?? null;
    const cwd = resolveCheckoutCwd({ worktreeId: params.worktreeId, worktree, project });
    return {
      environmentId,
      project,
      worktree,
      cwd,
      key: cwd === null ? null : keyOf(environmentId, cwd),
      machineLabel: environment?.label ?? "",
      connected: services.readApi(environmentId) !== undefined,
      mutable: environment?.mutationReady === true,
    };
  };

  const readChanges = async (environmentId: EnvironmentId, cwd: string) => {
    const key = keyOf(environmentId, cwd);
    if (read(key).changesLoading) return;
    write(key, { changesLoading: true });
    try {
      const known = read(key).changes;
      const answer = await services.requireApi(environmentId).vcs.readLocalChanges({
        cwd,
        ...(known === null ? {} : { knownRevision: known.revision as never }),
      });
      write(key, {
        changes: answer.unchanged && known !== null ? known : answer,
        changesError: null,
        changesLoading: false,
      });
    } catch (error) {
      write(key, { changesError: errorMessage(error, ""), changesLoading: false });
    }
  };

  /** Follows the status on whichever connection the machine has now. */
  const watchStatus = (environmentId: EnvironmentId, cwd: string) => {
    const key = keyOf(environmentId, cwd);
    let watch = watches.get(key);
    if (watch === undefined) {
      const shared = createShared((changed) => {
        let api = services.readApi(environmentId);
        let stop: (() => void) | null = null;
        const start = () => {
          stop?.();
          stop = null;
          if (api === undefined) {
            write(key, { live: false });
            return;
          }
          stop = watchRepositoryStatus(api, cwd, {
            status: (status) => {
              write(key, { status, statusError: null, live: true });
              changed();
            },
            failure: (error) => write(key, { statusError: errorMessage(error, "") }),
          });
        };
        start();
        const unsubscribe = supervisor.subscribe(() => {
          const next = services.readApi(environmentId);
          if (next === api) return;
          api = next;
          start();
        });
        return () => {
          unsubscribe();
          stop?.();
          watches.delete(key);
          write(key, { live: false });
        };
      });
      watch = shared;
      watches.set(key, watch);
    }
    return watch;
  };

  return {
    services,
    busy,
    read: (key: string | null) => (key === null ? EMPTY : read(key)),
    resolve,
    readChanges,
    refresh: async (params: CheckoutParams) => {
      const { environmentId, cwd, key } = resolve(params);
      if (cwd === null || key === null) return;
      try {
        const status = await services.requireApi(environmentId).vcs.refreshStatus({ cwd });
        write(key, { status, statusError: null, live: true });
      } catch (error) {
        write(key, { statusError: errorMessage(error, "") });
      }
    },
    /** Follows a checkout while it is on screen, also when its folder is only known later. */
    subscribe: (
      params: CheckoutParams,
      options: { readonly changes: boolean },
      onChange: () => void,
    ) => {
      let watched: string | null = null;
      let stopWatch: (() => void) | null = null;
      const sync = () => {
        const { environmentId, cwd, key, connected } = resolve(params);
        if (key !== watched) {
          stopWatch?.();
          stopWatch = null;
          watched = key;
          if (cwd !== null) {
            stopWatch = watchStatus(
              environmentId,
              cwd,
            )(() => {
              if (options.changes) void readChanges(environmentId, cwd);
            });
          }
        }
        // Without a status yet to ask for them.
        if (options.changes && cwd !== null && connected) {
          const { changes, changesError, changesLoading } = read(key!);
          if (changes === null && changesError === null && !changesLoading) {
            void readChanges(environmentId, cwd);
          }
        }
      };
      const changed = () => {
        sync();
        onChange();
      };
      const stop = subscribeAll(
        [
          (listener) => useStore.subscribe(listener),
          environments.subscribe,
          (listener) => supervisor.subscribe(listener),
          busy.subscribe,
          (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        ],
        changed,
      );
      sync();
      return () => {
        stop();
        stopWatch?.();
      };
    },
  };
}

export type Checkouts = ReturnType<typeof createCheckouts>;

const checkoutsOf = new WeakMap<PhoneCore, Checkouts>();

/** The core's one set: Source control and the diff viewer read the same answers. */
export function checkouts(core: PhoneCore): Checkouts {
  const known = checkoutsOf.get(core);
  if (known !== undefined) return known;
  const created = createCheckouts(core);
  checkoutsOf.set(core, created);
  return created;
}
