import {
  OFFLINE_REVIEW_MAX_AGE_MS,
  OFFLINE_REVIEW_MAX_BYTES,
  decodeOfflineReview,
  decodeOfflineReviewIdentity,
  offlineReviewKey,
  sameOfflineReview,
  type OfflineReview,
  type OfflineReviewIdentity,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import type {
  ChangeRequestActivity,
  NodeSessionRole,
  SourceControlChangeRequestDetail,
} from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { nodeRoleAllows } from "../connection/nodeRoleAccess.ts";
import { registerEnvironmentDevicePurge } from "./environmentDevicePurge.ts";
import { isContentTurnedOff, type ThreadContentCacheSetting } from "./threadContentSetting.ts";
import { planSavedQueryEvictions, storedSavedQueryVersion } from "./savedQueryStore.ts";
import { payloadByteLength, type SavedQueryStat, type SnapshotDb } from "./snapshotDb.ts";

/**
 * An explicitly saved comparison shares the client cache's SQLite table, storage
 * meter and eviction budget. It is never a live query result. Only the identity
 * and date are indexed on the phone. Opening a copy reads its patch once.
 */
export const OFFLINE_REVIEW_KEY_PREFIX = "offline-review:";
const SCHEMA = storedSavedQueryVersion(1);
export const MAX_OFFLINE_REVIEWS_PER_MACHINE = 4;
const MAX_OFFLINE_REVIEWS = 16;

/** A missing or downgraded grant cannot open a cached source patch. */
export function mayReadSavedReview(role: NodeSessionRole | null | undefined): boolean {
  return (
    role != null &&
    nodeRoleAllows(role, WS_METHODS.sourceControlGetChangeRequestDiff) &&
    nodeRoleAllows(role, WS_METHODS.sourceControlGetChangeRequestActivity)
  );
}

export interface SavedReviewEntry extends OfflineReviewIdentity {
  readonly key: string;
  readonly authority: string;
  readonly savedAt: number;
}

/** A checkout id alone cannot distinguish a re-pairing, another Hub account
 * or a replacement node. Never use a bearer token as an identity. */
export function savedReviewAuthority(input: {
  readonly paired: { readonly createdAt: string; readonly role: NodeSessionRole | null } | null;
  readonly hubOrigin: string | null;
  readonly accountId: string | null;
  readonly node: {
    readonly id: string;
    readonly effectiveRole: NodeSessionRole;
    readonly revokedAt: number | null;
  } | null;
}): string | false | null {
  const { paired, hubOrigin, accountId, node } = input;
  if (paired) {
    if (node || !paired.role) return null;
    return mayReadSavedReview(paired.role)
      ? JSON.stringify(["direct", paired.createdAt, paired.role])
      : false;
  }
  if (!node || !accountId || !hubOrigin) return null;
  if (node.revokedAt !== null || !mayReadSavedReview(node.effectiveRole)) return false;
  return JSON.stringify(["hub", hubOrigin, accountId, node.id, node.effectiveRole]);
}

export interface SavedReviewsSnapshot {
  readonly enabled: boolean;
  readonly entries: ReadonlyArray<SavedReviewEntry>;
}
const DISABLED: SavedReviewsSnapshot = { enabled: false, entries: [] };

type ObservedReview = {
  readonly environmentId: string;
  readonly cwd: string;
  readonly number: number;
  /** Only accepted, settled reads from the current socket. */
  readonly detail?:
    | Pick<
        SourceControlChangeRequestDetail,
        "provider" | "number" | "url" | "headSha" | "baseSha" | "baseRefName"
      >
    | undefined;
  readonly activity?:
    | (Pick<ChangeRequestActivity, "provider" | "number" | "headSha"> & {
        readonly viewer: { readonly login: string; readonly id?: string } | null;
      })
    | undefined;
};

export function savedReviewIsStale(entry: OfflineReviewIdentity, seen: ObservedReview): boolean {
  if (entry.environmentId !== seen.environmentId || entry.cwd !== seen.cwd) return false;
  const { activity, detail } = seen;
  // A different account invalidates every copy through that checkout.
  if (
    activity &&
    (activity.viewer?.login !== entry.viewer ||
      activity.viewer?.id !== entry.viewerId ||
      activity.provider !== entry.provider)
  )
    return true;
  if (entry.number !== seen.number) return false;
  return Boolean(
    (activity && (activity.number !== entry.number || activity.headSha !== entry.headSha)) ||
    (detail &&
      (detail.provider !== entry.provider ||
        detail.number !== entry.number ||
        detail.url !== entry.url ||
        detail.headSha !== entry.headSha ||
        detail.baseSha !== entry.baseSha ||
        detail.baseRefName !== entry.baseRefName)),
  );
}

function entryFor(stat: SavedQueryStat, now: number): SavedReviewEntry | null {
  if (
    !Number.isSafeInteger(stat.updatedAt) ||
    stat.payloadBytes > OFFLINE_REVIEW_MAX_BYTES ||
    stat.updatedAt > now ||
    now - stat.updatedAt >= OFFLINE_REVIEW_MAX_AGE_MS
  )
    return null;
  try {
    const raw = JSON.parse(stat.key.slice(OFFLINE_REVIEW_KEY_PREFIX.length));
    const identity = decodeOfflineReviewIdentity(raw);
    if (typeof raw?.authority !== "string" || !raw.authority || raw.authority.length > 4096)
      return null;
    return identity && identity.environmentId === stat.environmentId
      ? { ...identity, authority: raw.authority, key: stat.key, savedAt: stat.updatedAt }
      : null;
  } catch {
    return null;
  }
}

export function createOfflineReviewStore(deps: {
  readonly db: SnapshotDb;
  readonly setting: ThreadContentCacheSetting;
  readonly now: () => number;
  /** null while account state is unknown, false when access was removed. */
  readonly readAuthority: (environmentId: string) => string | null | false;
  readonly subscribeAuthority?: (onChange: () => void) => () => void;
}) {
  const { db, setting, now } = deps;
  const listeners = new Set<() => void>();
  let snapshot: SavedReviewsSnapshot = DISABLED;
  let indexed: readonly SavedReviewEntry[] = [];
  let disposed = false;
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let serial = Promise.resolve();
  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    const result = serial.then(run);
    serial = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const enabled = () => !disposed && setting.isEnabled();
  const turnedOff = () => isContentTurnedOff(setting);
  const allowed = (row: SavedReviewEntry) =>
    row.authority === deps.readAuthority(row.environmentId);
  const denied = (row: SavedReviewEntry) => {
    const current = deps.readAuthority(row.environmentId);
    return current !== null && current !== row.authority;
  };
  const publish = (entries: ReadonlyArray<SavedReviewEntry>) => {
    if (disposed) return;
    if (timer !== null) clearTimeout(timer);
    indexed = enabled() ? entries : [];
    snapshot = enabled() ? { enabled: true, entries: indexed.filter(allowed) } : DISABLED;
    const oldest = indexed.at(-1);
    if (oldest) {
      timer = setTimeout(
        () => {
          void discardWhere((entry) => now() - entry.savedAt >= OFFLINE_REVIEW_MAX_AGE_MS).catch(
            warn,
          );
        },
        Math.max(1, oldest.savedAt + OFFLINE_REVIEW_MAX_AGE_MS - now()),
      );
    }
    for (const listener of listeners) listener();
  };

  const warn = () => console.warn("[offline-reviews] Unable to update saved copies");
  const discardWhere = async (matches: (entry: SavedReviewEntry) => boolean) => {
    const removed = indexed.filter(matches);
    if (!removed.length) return;
    epoch++;
    // A visible reader goes away immediately, even behind a pending write.
    publish(indexed.filter((entry) => !matches(entry)));
    await enqueue(() => db.removeSavedQueries(removed));
  };

  const reload = async (generation: number, valid?: () => boolean) => {
    // The choice cannot be read: the copies are not shown, and stay for when it can be.
    if (!enabled() && !turnedOff()) return;
    const stats = await db.listSavedQueryStats(OFFLINE_REVIEW_KEY_PREFIX);
    if (generation !== epoch || disposed) return;
    const retained: SavedReviewEntry[] = [];
    const drop: SavedQueryStat[] = [];
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    for (const stat of stats
      .filter((row) => row.key.startsWith(OFFLINE_REVIEW_KEY_PREFIX))
      .toSorted((left, right) => right.updatedAt - left.updatedAt)) {
      const row = enabled() ? entryFor(stat, now()) : null;
      const count = counts.get(stat.environmentId) ?? 0;
      if (
        row === null ||
        denied(row) ||
        seen.has(offlineReviewKey(row)) ||
        count >= MAX_OFFLINE_REVIEWS_PER_MACHINE ||
        retained.length >= MAX_OFFLINE_REVIEWS
      ) {
        drop.push(stat);
        continue;
      }
      seen.add(offlineReviewKey(row));
      counts.set(row.environmentId, count + 1);
      retained.push(row);
    }
    await db.removeSavedQueries(drop);
    if (generation === epoch && (!valid || valid())) publish(retained);
  };

  // Preference changes and machine removals invalidate in-flight reads and
  // writes synchronously. A later opt-in cannot undo an earlier deletion.
  const purge = async (environmentId?: string) => {
    const generation = ++epoch;
    publish(indexed.filter((entry) => environmentId && entry.environmentId !== environmentId));
    await enqueue(async () => {
      const rows = await db.listSavedQueryStats(OFFLINE_REVIEW_KEY_PREFIX);
      await db.removeSavedQueries(
        rows.filter(
          (row) =>
            row.key.startsWith(OFFLINE_REVIEW_KEY_PREFIX) &&
            (environmentId === undefined || row.environmentId === environmentId),
        ),
      );
      if (generation === epoch && enabled()) await reload(generation);
    });
  };
  const unregister = registerEnvironmentDevicePurge(purge);
  const stopAuthority = deps.subscribeAuthority?.(() => {
    if (!indexed.length) return;
    if (indexed.some(denied)) void discardWhere(denied).catch(warn);
    else if (indexed.some((entry) => allowed(entry) !== snapshot.entries.includes(entry)))
      publish(indexed);
  });
  let ready = false;
  let wasTurnedOff = false;
  const unsubscribe = setting.subscribe?.(() => {
    if (!ready) return;
    const off = turnedOff();
    const turned = off && !wasTurnedOff;
    wasTurnedOff = off;
    if (turned) void purge().catch(warn);
    if (off || snapshot.enabled === enabled()) return;
    publish([]);
    // Copies kept while the choice could not be read; none after it was off.
    const generation = epoch;
    if (enabled()) void enqueue(() => reload(generation)).catch(warn);
  });
  const hydrated = Promise.resolve(setting.ready)
    .then(async () => {
      if (disposed) return;
      ready = true;
      wasTurnedOff = turnedOff();
      publish([]);
      const generation = epoch;
      await enqueue(() => reload(generation));
    })
    .catch(warn);
  return {
    hydrated,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    purgeMachine: (environmentId: string) => purge(environmentId),
    forgetEvictions(evictions: readonly SavedQueryStat[]) {
      const removed = new Set(
        evictions
          .filter((row) => row.key.startsWith(OFFLINE_REVIEW_KEY_PREFIX))
          .map((row) => row.key),
      );
      if (removed.size) publish(indexed.filter((entry) => !removed.has(entry.key)));
    },
    async save(review: OfflineReview, stillCurrent: () => boolean): Promise<boolean> {
      const generation = epoch;
      const authority = deps.readAuthority(review.environmentId);
      if (!authority) return false;
      const valid = () =>
        enabled() &&
        ready &&
        generation === epoch &&
        authority === deps.readAuthority(review.environmentId) &&
        stillCurrent();
      if (!valid()) return false;
      const safe = decodeOfflineReview(review, review, now());
      if (!safe) return false;
      const payload = JSON.stringify({ ...safe, authority });
      if (payloadByteLength(payload) > OFFLINE_REVIEW_MAX_BYTES) return false;
      const key =
        OFFLINE_REVIEW_KEY_PREFIX +
        JSON.stringify({ ...decodeOfflineReviewIdentity(safe), authority });
      const environmentId = safe.environmentId;
      return enqueue(async () => {
        if (!valid()) return false;
        await db.saveSavedQuery({
          environmentId,
          key,
          schemaVersion: SCHEMA,
          payload,
          payloadBytes: payloadByteLength(payload),
          updatedAt: safe.savedAt,
        });
        let committed = false;
        try {
          if (!valid()) return false;
          // A second explicit save in the same clock tick must replace the first.
          await db.removeSavedQueries(
            indexed.filter(
              (entry) =>
                entry.key !== key &&
                entry.environmentId === environmentId &&
                entry.cwd === safe.cwd &&
                (entry.viewer !== safe.viewer ||
                  entry.viewerId !== safe.viewerId ||
                  entry.provider !== safe.provider ||
                  offlineReviewKey(entry) === offlineReviewKey(safe)),
            ),
          );
          // Match the saved-answer budget, evicting older reads first.
          await db.removeSavedQueries(
            planSavedQueryEvictions(
              await db.listSavedQueryStats(),
              new Set([environmentId + "\u0000" + key]),
            ),
          );
          if (valid()) await reload(generation, valid);
          committed = valid() && snapshot.entries.some((entry) => entry.key === key);
          return committed;
        } finally {
          if (!committed) {
            publish(indexed.filter((entry) => entry.key !== key));
            await db.removeSavedQueries([{ environmentId, key }]);
          }
        }
      });
    },
    async read(entry: SavedReviewEntry): Promise<OfflineReview | null> {
      const generation = epoch;
      const available = () =>
        enabled() && generation === epoch && snapshot.entries.includes(entry) && allowed(entry);
      if (!available()) return null;
      const row = await db.loadSavedQuery(entry.environmentId, entry.key);
      if (!available()) return null;
      if (row && row.schemaVersion === SCHEMA && row.updatedAt === entry.savedAt) {
        try {
          const raw = JSON.parse(row.payload);
          const decoded =
            raw?.authority === entry.authority ? decodeOfflineReview(raw, entry, now()) : null;
          if (decoded && decoded.savedAt === entry.savedAt && sameOfflineReview(decoded, entry))
            return decoded;
        } catch {
          // A malformed copy is a miss. Never display raw stored text.
        }
      }
      await discardWhere((other) => entry === other);
      return null;
    },
    remove: (entry: SavedReviewEntry) => discardWhere((other) => entry === other),
    async observe(seen: ObservedReview) {
      await hydrated;
      if (enabled()) await discardWhere((entry) => savedReviewIsStale(entry, seen));
    },
    dispose() {
      disposed = true;
      epoch++;
      if (timer !== null) clearTimeout(timer);
      unregister();
      stopAuthority?.();
      unsubscribe?.();
      listeners.clear();
      snapshot = DISABLED;
      indexed = [];
    },
  };
}

export type OfflineReviewStore = ReturnType<typeof createOfflineReviewStore>;
let active: OfflineReviewStore | null = null;
const watchers = new Set<() => void>();
function notify() {
  for (const watcher of watchers) watcher();
}
export function installOfflineReviewStore(store: OfflineReviewStore | null) {
  active?.dispose();
  active = store;
  store?.subscribe(notify);
  notify();
}
export function subscribeOfflineReviews(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
export function offlineReviewsSnapshot(): SavedReviewsSnapshot {
  return active?.getSnapshot() ?? DISABLED;
}
export function offlineReviewStore(): OfflineReviewStore | null {
  return active;
}
