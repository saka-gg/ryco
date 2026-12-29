import { appAtomRegistry } from "@ryco/client-runtime/rpc";
import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  selectProjectByRef,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, VcsStatusResult } from "@ryco/contracts";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";

import { createShared, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { errorMessage } from "../composer/errorMessage.ts";
import { createOverlay } from "../thread/overlay.ts";
import { threadServices } from "../thread/services.ts";
import { resolveCheckoutCwd } from "./model/checkoutModel.ts";
import { createSourceControlReads } from "./sourceControlReads.ts";

export interface CheckoutParams {
  readonly environmentId: string;
  readonly projectId: string;
  readonly worktreeId: string | null;
}

/** What the last read of a checkout came to, beside the answers the cache keeps. */
interface Session {
  /** The status the connection there is now answered with; any other is from before. */
  readonly live: { readonly status: VcsStatusResult; readonly api: EnvironmentApi } | null;
  /** When that was, for once the machine is away. */
  readonly checkedAt: number | null;
  /** The connection the uncommitted patch was read over. */
  readonly changesFrom: EnvironmentApi | null;
  readonly changesReadAt: number | null;
  readonly changesError: string | null;
  readonly changesLoading: boolean;
}

const NEW: Session = {
  live: null,
  checkedAt: null,
  changesFrom: null,
  changesReadAt: null,
  changesError: null,
  changesLoading: false,
};
/** Sessions nobody looks at any more; the query cache keeps as many answers. */
const MAX_SESSIONS = 12;

/**
 * Whether the machine answers now. It keeps its api while the connection is tried again, so that
 * alone says nothing; what a screen shows meanwhile is what was last known. After a send nobody
 * confirmed, a Hub machine is listed as offline for writing and still answers reads.
 */
export function isReachable(
  api: EnvironmentApi | undefined,
  environment: Pick<InboxEnvironment, "connectionState" | "deliveryUnknown"> | null,
): boolean {
  if (api === undefined) return false;
  const state = environment?.connectionState;
  if (state === "offline") return environment?.deliveryUnknown === true;
  return state !== "reconnecting";
}

interface Checkout {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
}

/**
 * What the machines say of the checkouts on screen: the status, streamed while somebody looks, the
 * uncommitted patch, read again when the status moved, and the branches. Each shows its last answer
 * at once, kept on this phone as the Expo app keeps it (`sourceControlReads.ts`): only while saved
 * content is on, gone with the machine. A saved answer is for reading; actions wait for a live one.
 */
function createCheckouts(core: PhoneCore) {
  const services = threadServices(core);
  const { supervisor } = services;
  const environments = homeEnvironmentsSource(core);
  const reads = createSourceControlReads({ ensureApi: services.requireApi });
  const { vcsStatusQuery: statuses, localChangesMirror: patches } = reads;
  const sessions = new Map<string, Session>();
  const watches = new Map<string, (listener: () => void) => () => void>();
  const listeners = new Set<() => void>();
  const busy = createOverlay<{ readonly action: string; readonly label: string }>();

  const keyOf = ({ environmentId, cwd }: Checkout) => JSON.stringify([environmentId, cwd]);
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const sessionOf = (key: string) => sessions.get(key) ?? NEW;
  const note = (key: string, change: Partial<Session>) => {
    const next = { ...sessionOf(key), ...change };
    sessions.delete(key);
    sessions.set(key, next);
    for (const known of sessions.keys()) {
      if (sessions.size <= MAX_SESSIONS) break;
      if (!watches.has(known)) sessions.delete(known);
    }
  };

  const read = (checkout: Checkout) => {
    const session = sessionOf(keyOf(checkout));
    const api = services.readApi(checkout.environmentId);
    const status = statuses.getSnapshot(statuses.keyOf(checkout));
    const changes = patches.getSnapshot(patches.keyOf(checkout));
    const live = api !== undefined && status.error === null && session.live?.api === api;
    return {
      status: status.data,
      // Without a connection the read fails too, and the screen says so better.
      statusFailed: api !== undefined && status.error !== null,
      statusError: status.error === null ? "" : errorMessage(status.error, ""),
      /** The status came over the connection there is now. */
      live: live && session.live.status === status.data,
      /** When what is shown was true. */
      checkedAt: status.savedAt ?? session.checkedAt,
      changes: changes.data,
      changesLive: api !== undefined && session.changesFrom === api,
      changesCheckedAt: changes.savedAt ?? session.changesReadAt,
      changesError: session.changesError,
      changesLoading: session.changesLoading,
    };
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
      key: cwd === null ? null : keyOf({ environmentId, cwd }),
      machineLabel: environment?.label ?? "",
      connected: isReachable(services.readApi(environmentId), environment),
      mutable: environment?.mutationReady === true,
    };
  };

  const owed = new Set<string>();
  const readChanges = async (checkout: Checkout): Promise<void> => {
    const { environmentId, cwd } = checkout;
    const key = keyOf(checkout);
    if (sessionOf(key).changesLoading) {
      // The answer on its way may be older than what asks for this one.
      owed.add(key);
      return;
    }
    const api = services.readApi(environmentId);
    if (api === undefined) return;
    note(key, { changesLoading: true });
    try {
      const known = read(checkout).changes;
      const answer = await api.vcs.readLocalChanges({
        cwd,
        ...(known === null ? {} : { knownRevision: known.revision }),
      });
      note(key, {
        changesFrom: api,
        changesReadAt: Date.now(),
        changesError: null,
        changesLoading: false,
      });
      patches.writeData(
        patches.keyOf(checkout),
        () => (answer.unchanged && known !== null ? known : answer),
        { live: true },
      );
    } catch (error) {
      note(key, { changesError: errorMessage(error, ""), changesLoading: false });
    }
    notify();
    if (owed.delete(key) && watches.has(key)) await readChanges(checkout);
  };

  /** Follows the status on whichever connection the machine has now. */
  const watchStatus = (checkout: Checkout) => {
    const key = keyOf(checkout);
    let watch = watches.get(key);
    if (watch === undefined) {
      watch = createShared((changed) => {
        const { environmentId, cwd } = checkout;
        const queryKey = statuses.keyOf(checkout);
        let api: EnvironmentApi | undefined;
        let stopStream: () => void = () => undefined;
        /** The last answer looked at. One from before this watch or connection stays an old one. */
        let seen = statuses.getSnapshot(queryKey).data;
        const forgetLive = () => {
          seen = statuses.getSnapshot(queryKey).data;
          if (sessionOf(key).live !== null) note(key, { live: null });
        };
        const settle = () => {
          const { data, savedAt } = statuses.getSnapshot(queryKey);
          if (data !== null && savedAt === null && data !== seen && api !== undefined) {
            seen = data;
            note(key, { live: { status: data, api }, checkedAt: Date.now() });
            changed();
          }
          notify();
        };
        const follow = () => {
          const next = services.readApi(environmentId);
          if (next === api) return;
          stopStream();
          forgetLive();
          api = next;
          stopStream =
            next?.vcs.onStatus(
              { cwd },
              (status) => statuses.writeData(queryKey, () => status, { live: true }),
              {
                onResubscribe: () => {
                  forgetLive();
                  statuses.refresh(queryKey);
                  notify();
                },
              },
            ) ?? (() => undefined);
          settle();
        };
        // Its saved answer first, then the read, and another one after each reconnect.
        const reader = createMobileQueryReader(statuses, {
          supervisor,
          isFocused: () => true,
          onChange: settle,
        });
        reader.show(checkout, environmentId);
        const stopSupervisor = supervisor.subscribe(follow);
        follow();
        return () => {
          stopSupervisor();
          stopStream();
          reader.stop();
          watches.delete(key);
          // Nobody hears of a change from here on.
          forgetLive();
        };
      });
      watches.set(key, watch);
    }
    return watch;
  };

  /** Follows a checkout while something is done with it, whatever is on screen. */
  const hold = (params: CheckoutParams): (() => void) => {
    const { environmentId, cwd } = resolve(params);
    return cwd === null ? () => undefined : watchStatus({ environmentId, cwd })(() => undefined);
  };

  return {
    services,
    reads,
    hold,
    busy,
    read,
    resolve,
    readChanges,
    refresh: async (params: CheckoutParams) => {
      const { environmentId, cwd } = resolve(params);
      if (cwd === null || services.readApi(environmentId) === undefined) return;
      // A read on its way may be from before whatever asks for this one.
      reads.refreshCheckoutReads(environmentId, cwd);
      await statuses.refreshAsync(statuses.keyOf({ environmentId, cwd }));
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
        const checkout = cwd === null ? null : { environmentId, cwd };
        if (key !== watched) {
          stopWatch?.();
          stopWatch = null;
          watched = key;
          if (checkout !== null) {
            const stops = [
              watchStatus(checkout)(() => {
                if (options.changes) void readChanges(checkout);
              }),
            ];
            if (options.changes) {
              stops.push(
                patches.watch(checkout),
                appAtomRegistry.subscribe(patches.getAtom(patches.keyOf(checkout)), onChange),
              );
            }
            stopWatch = () => {
              for (const stop of stops) stop();
            };
          }
        }
        // Without a status yet to ask for them, or after a reconnect that brought the same one.
        if (options.changes && checkout !== null && connected) {
          const { changesLive, changesError, changesLoading } = read(checkout);
          if (!changesLive && changesError === null && !changesLoading) void readChanges(checkout);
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
