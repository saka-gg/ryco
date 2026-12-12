/**
 * Per-repository index of recent change requests.
 *
 * Status, sidebar badges and worktree discovery all need "the change request
 * for this branch". Asking the forge once per branch and head selector costs a
 * CLI process and a network round trip each; one lean repository-wide list
 * answers every branch of every checkout of that repository instead. The index
 * holds the most recent change requests in any state and, only when that list
 * is full, every open one; a branch it cannot answer for falls back to a
 * per-branch query, cached here too: in a busy repository the same old or
 * PR-less branches miss the recent window on every read.
 *
 * An expired or invalidated listing is not simply listed again: when the
 * provider has a list version (`getChangeRequestListVersion`, on GitHub one
 * conditional request answered with a free 304 while nothing changed), the
 * version is compared with the one seen before the last listing, and the
 * listing is kept while it has not moved. A periodic status poll does not drop
 * the listing at all (its TTL already bounds its age); git actions and agent
 * turns do, so the next read asks for the version again.
 *
 * While the forge is rate limiting (see `lastGoodWhilePaused`), background
 * readers get the last good listing, marked, and the forge's rate-limited
 * answer is held until its pause ends, through invalidations while the pause
 * runs, so interactive readers share it instead of asking again.
 */
import { Cache, Clock, Duration, Effect, Equal, Exit, Option } from "effect";
import type {
  ChangeRequest,
  ChangeRequestState,
  SourceControlProviderError,
} from "@ryco/contracts";

import { isForgeRequestRefusedWhilePaused } from "./forgeRequestPaused.ts";
import {
  heldUntil,
  invalidateRepositoryEntries,
  type LastGood,
  makeLastGood,
  markServedWhilePaused,
} from "./lastGoodWhilePaused.ts";
import type { SourceControlProviderShape } from "./SourceControlProvider.ts";

export const PULL_REQUEST_INDEX_LIMIT = 100;
const PULL_REQUEST_INDEX_TTL = Duration.seconds(60);
/** A failed listing (offline, no auth) is retried after a short pause, not on every read. */
const PULL_REQUEST_INDEX_FAILURE_TTL = Duration.seconds(10);

/**
 * How long a failed listing is kept. A read Ryco refused itself while the
 * forge was paused after a rate limit is not kept: it reached no forge, and the
 * cache runs a lookup in the lane of the reader that started it, so a refused
 * background read would otherwise answer interactive readers, which the pause
 * lets through.
 */
const failureTimeToLive = (exit: Exit.Exit<unknown, unknown>) =>
  isForgeRequestRefusedWhilePaused(Option.getOrUndefined(Exit.findErrorOption(exit)))
    ? Duration.zero
    : PULL_REQUEST_INDEX_FAILURE_TTL;
const PULL_REQUEST_INDEX_CAPACITY = 256;
/**
 * One list version answers both scopes of a repository (read back to back) and every
 * checkout reading it at the same moment.
 */
const LIST_VERSION_TTL = Duration.seconds(5);
/**
 * A listing kept on an unchanged version is listed again after this long anyway: the
 * version has one-second precision and comes from a REST replica, so two changes within a
 * second, or a replica a moment behind, must not pin a listing for hours in a quiet repository.
 */
const LISTING_MAX_AGE_MS = 10 * 60_000;

export const BRANCH_CHANGE_REQUEST_LIMIT = 20;
/**
 * Per-branch answers only matter for branches the recent window misses, and a
 * new change request on such a branch enters that window first, so they can
 * live longer than the index itself. An open one still changes state soon.
 */
const BRANCH_OPEN_TTL = Duration.seconds(60);
const BRANCH_FINISHED_TTL = Duration.minutes(15);
const BRANCH_NONE_TTL = Duration.minutes(3);
const BRANCH_CAPACITY = 2048;

export type PullRequestIndexScope = "all" | "open";

export interface PullRequestIndexListing {
  readonly items: ReadonlyArray<ChangeRequest>;
  /** The forge returned fewer than the limit: no other change request matches the scope. */
  readonly complete: boolean;
}

/** Identifies a forge repository: provider kind plus normalized remote URL. */
export function pullRequestIndexRepositoryKey(input: {
  readonly providerKind: string;
  readonly remoteUrl: string;
}): string {
  const url = input.remoteUrl
    .trim()
    .replace(/\/+$/g, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  return `${input.providerKind}\u0000${url}`;
}

/** The lowercase host name (no port) of a provider's base URL; null when it has none. */
export function changeRequestHostName(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Identifies a forge host (provider kind plus host name), for reads that span every
 * repository there; null without a host name.
 */
export function changeRequestHostKey(input: {
  readonly providerKind: string;
  readonly baseUrl: string;
}): string | null {
  const host = changeRequestHostName(input.baseUrl);
  return host === null ? null : `host\u0000${input.providerKind}\u0000${host}`;
}

export interface PullRequestIndex {
  /**
   * The repository's listing for `scope`. While the forge is rate limiting, a
   * background reader may get the last good listing instead, marked (its
   * `items` too) with the pause's end (`pausedUntilOf`).
   */
  readonly read: (input: {
    readonly repository: string;
    readonly scope: PullRequestIndexScope;
    /** Supersede just this listing, even when the host still reports the old version. */
    readonly fresh?: boolean;
    readonly cwd: string;
    readonly provider: SourceControlProviderShape;
  }) => Effect.Effect<PullRequestIndexListing, SourceControlProviderError>;
  /**
   * Change requests whose head matches one selector, for a branch the index
   * cannot answer for. Cached per repository and selector; dropped with the
   * index on `invalidate` (their last good answers and holds stay keyed by
   * selector, like the index's).
   */
  readonly readBranch: (input: {
    readonly repository: string;
    readonly headSelector: string;
    readonly cwd: string;
    readonly provider: SourceControlProviderShape;
  }) => Effect.Effect<ReadonlyArray<ChangeRequest>, SourceControlProviderError>;
  /**
   * Listings loaded from the forge only (never one served while it is paused);
   * never asks the forge.
   */
  readonly peek: (
    repository: string,
  ) => Effect.Effect<ReadonlyArray<PullRequestIndexListing>, never>;
  /**
   * Drops the repository's listings and branch answers. A held rate-limited
   * answer stays when `keepHeldWhile` (asked only when one is held) says the
   * forge's pause still runs. A `periodic` invalidation (a status poll, which
   * knows of no change) keeps them: their TTL already bounds their age. A
   * dropped listing whose list version has not moved is kept on the next read.
   */
  readonly invalidate: (
    repository: string,
    options?: {
      readonly keepHeldWhile?: Effect.Effect<boolean>;
      readonly periodic?: boolean;
    },
  ) => Effect.Effect<void>;
}

const indexKey = (repository: string, scope: PullRequestIndexScope) =>
  `${scope}\u0000${repository}`;

/** A listing served while paused: it and its rows carry the mark. */
const markListing = (listing: PullRequestIndexListing, pausedUntilMs: number) =>
  markServedWhilePaused(
    { ...listing, items: markServedWhilePaused(listing.items, pausedUntilMs) },
    pausedUntilMs,
  );

export const makePullRequestIndex = Effect.gen(function* () {
  // Every checkout of a repository shares a generation. Its identity keys all three
  // caches, so invalidating or evicting it isolates even a lookup still in flight.
  // Only the current generation can update state retained across invalidations.
  interface Lookup {
    readonly repository: string;
    cwd: string;
    provider: SourceControlProviderShape;
    readonly refreshes: Partial<Record<PullRequestIndexScope, { pending: boolean }>>;
  }
  const lookups = new Map<string, Lookup>();
  const isCurrent = (lookup: Lookup) => lookups.get(lookup.repository) === lookup;

  // Last good answers by index key and by branch key without the generation,
  // so they outlive invalidations.
  const lastGoodListings = makeLastGood<PullRequestIndexListing>(
    PULL_REQUEST_INDEX_CAPACITY,
    markListing,
  );
  const lastGoodBranches = makeLastGood<ReadonlyArray<ChangeRequest>>(BRANCH_CAPACITY);
  // The forge's rate-limited answers, held until their pause ends: "i" + index
  // key, "b" + branch key without the generation.
  const holds = new Map<
    string,
    {
      readonly repository: string;
      readonly error: SourceControlProviderError;
      readonly untilMs: number;
    }
  >();

  // Capacity pressure can evict a running read without evicting its
  // repository generation (two list scopes, many branches). Its replacement
  // owns the fallback and hold from then on. Keep markers only while active.
  const publishing = new Map<string, symbol>();
  const learn = <V extends object>(
    read: (current: () => boolean) => Effect.Effect<V, SourceControlProviderError>,
    lastGood: LastGood<V>,
    lastGoodKey: string,
    holdKey: string,
    lookup: Lookup,
    currentScope?: () => boolean,
  ) =>
    Effect.suspend(() => {
      const attempt = Symbol();
      const active = () => isCurrent(lookup) && currentScope?.() !== false;
      if (active()) publishing.set(holdKey, attempt);
      const current = () => active() && publishing.get(holdKey) === attempt;
      return read(current).pipe(
        Effect.tap((value) =>
          Effect.map(Clock.currentTimeMillis, (nowMs) => {
            if (current()) lastGood.remember(lastGoodKey, value, nowMs);
          }),
        ),
        Effect.tapError((error) =>
          Effect.map(Clock.currentTimeMillis, (nowMs) => {
            const untilMs = heldUntil(error, nowMs);
            if (untilMs === null || !current()) return;
            for (const [key, hold] of holds) if (hold.untilMs <= nowMs) holds.delete(key);
            holds.set(holdKey, { repository: lookup.repository, error, untilMs });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (publishing.get(holdKey) === attempt) publishing.delete(holdKey);
          }),
        ),
      );
    });

  /**
   * A cached read through a pause: a held answer instead of the read, then
   * for a rate limit the last good value to a background reader.
   */
  const throughPause = <V extends object>(
    read: Effect.Effect<V, SourceControlProviderError>,
    lastGood: LastGood<V>,
    lastGoodKey: string,
    holdKey: string,
  ) =>
    Effect.flatMap(Clock.currentTimeMillis, (nowMs) => {
      const hold = holds.get(holdKey);
      return hold !== undefined && hold.untilMs > nowMs ? Effect.fail(hold.error) : read;
    }).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
          lastGood.serve(lastGoodKey, error, nowMs),
        ),
      ),
    );

  // The last listing the forge returned per index key, with the list version read before
  // it: kept through expiry and invalidation, so an unchanged version answers without a list.
  const listed = new Map<
    string,
    {
      readonly listing: PullRequestIndexListing;
      readonly version: string | null;
      readonly listedAtMs: number;
    }
  >();

  // The repository's list version, shared by both scopes and concurrent readers; never fails
  // (a host that cannot tell, or a failure, answers null: list again).
  const versions = yield* Cache.makeWith(
    (lookup: Lookup) =>
      Effect.suspend(() => {
        if (!lookup.provider.getChangeRequestListVersion) return Effect.succeed(null);
        return lookup.provider
          .getChangeRequestListVersion({ cwd: lookup.cwd })
          .pipe(Effect.orElseSucceed(() => null));
      }),
    { capacity: PULL_REQUEST_INDEX_CAPACITY, timeToLive: () => LIST_VERSION_TTL },
  );

  // A manual refresh supersedes a pending automatic read of the same listing. Keep the
  // other scope and the branch answers warm. Ordinary reads follow the latest refresh.
  const listingKey = (lookup: Lookup, scope: PullRequestIndexScope, fresh = false) => {
    if (fresh && !lookup.refreshes[scope]?.pending) {
      lookup.refreshes[scope] = Equal.byReference({ pending: true });
    }
    return { lookup, scope, refresh: lookup.refreshes[scope] };
  };
  const listIndex = ({ lookup, scope, refresh }: ReturnType<typeof listingKey>) =>
    Effect.suspend(() => {
      const key = indexKey(lookup.repository, scope);
      const { provider, cwd } = lookup;
      const force = refresh?.pending === true;
      const read = (current: () => boolean) =>
        Effect.gen(function* () {
          // Read before the list, so the listing is at least as new as the version kept with it.
          const version = force ? null : yield* Cache.get(versions, lookup);
          const nowMs = yield* Clock.currentTimeMillis;
          const previous = listed.get(key);
          if (
            version !== null &&
            previous !== undefined &&
            previous.version === version &&
            nowMs - previous.listedAtMs < LISTING_MAX_AGE_MS
          ) {
            return previous.listing;
          }
          const items = yield* provider.listChangeRequests({
            cwd,
            headSelector: "",
            state: scope satisfies ChangeRequestState | "all",
            limit: PULL_REQUEST_INDEX_LIMIT,
            includeStackSummary: false,
            fields: "summary",
          });
          const listing: PullRequestIndexListing = {
            items,
            complete: items.length < PULL_REQUEST_INDEX_LIMIT,
          };
          if (!current()) return listing;
          listed.delete(key);
          listed.set(key, { listing, version, listedAtMs: nowMs });
          for (const oldest of listed.keys()) {
            if (listed.size <= PULL_REQUEST_INDEX_CAPACITY) break;
            listed.delete(oldest);
          }
          return listing;
        });
      const listing = learn(
        read,
        lastGoodListings,
        key,
        `i${key}`,
        lookup,
        () => lookup.refreshes[scope] === refresh,
      );
      return force
        ? listing.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                refresh.pending = false;
              }),
            ),
          )
        : listing;
    });

  const cache = yield* Cache.makeWith(listIndex, {
    capacity: PULL_REQUEST_INDEX_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? PULL_REQUEST_INDEX_TTL : failureTimeToLive(exit)),
  });

  const listBranch = ({ lookup, headSelector }: { lookup: Lookup; headSelector: string }) =>
    Effect.suspend(() => {
      const read = lookup.provider.listChangeRequests({
        cwd: lookup.cwd,
        headSelector,
        state: "all",
        limit: BRANCH_CHANGE_REQUEST_LIMIT,
        includeStackSummary: false,
        fields: "summary",
      });
      const stableKey = `${headSelector}\u0000${lookup.repository}`;
      return learn(() => read, lastGoodBranches, stableKey, `b${stableKey}`, lookup);
    });

  const branchCache = yield* Cache.makeWith(listBranch, {
    capacity: BRANCH_CAPACITY,
    timeToLive: (exit) => {
      if (!Exit.isSuccess(exit)) return failureTimeToLive(exit);
      if (exit.value.length === 0) return BRANCH_NONE_TTL;
      return exit.value.some((item) => item.state === "open")
        ? BRANCH_OPEN_TTL
        : BRANCH_FINISHED_TTL;
    },
  });

  const rememberLookup = (input: {
    readonly repository: string;
    readonly cwd: string;
    readonly provider: SourceControlProviderShape;
  }) => {
    const { repository, cwd, provider } = input;
    const lookup: Lookup =
      lookups.get(repository) ?? Equal.byReference({ repository, cwd, provider, refreshes: {} });
    lookup.cwd = cwd;
    lookup.provider = provider;
    lookups.delete(repository);
    lookups.set(repository, lookup);
    for (const oldest of lookups.keys()) {
      if (lookups.size <= PULL_REQUEST_INDEX_CAPACITY) break;
      lookups.delete(oldest);
    }
    return lookup;
  };

  return {
    read: (input) =>
      Effect.suspend(() => {
        const lookup = rememberLookup(input);
        const key = indexKey(input.repository, input.scope);
        return throughPause(
          Effect.suspend(() => Cache.get(cache, listingKey(lookup, input.scope, input.fresh))),
          lastGoodListings,
          key,
          `i${key}`,
        );
      }),
    readBranch: (input) =>
      Effect.suspend(() => {
        const lookup = rememberLookup(input);
        const stableKey = `${input.headSelector}\u0000${input.repository}`;
        return throughPause(
          Cache.get(branchCache, { lookup, headSelector: input.headSelector }),
          lastGoodBranches,
          stableKey,
          `b${stableKey}`,
        );
      }),
    peek: (repository) =>
      Effect.gen(function* () {
        const lookup = lookups.get(repository);
        if (!lookup) return [];
        const listings = yield* Effect.forEach(["all", "open"] as const, (scope) => {
          const key = listingKey(lookup, scope);
          return Cache.getSuccess(cache, key).pipe(Effect.map((listing) => ({ key, listing })));
        });
        if (!isCurrent(lookup)) return [];
        return listings.flatMap(({ key, listing }) =>
          key.refresh === lookup.refreshes[key.scope] ? Option.toArray(listing) : [],
        );
      }),
    invalidate: (repository, options?) =>
      Effect.gen(function* () {
        // A poll keeps the listings and branch answers; it still releases holds whose pause
        // the forge has ended (below).
        if (options?.periodic !== true) {
          lookups.delete(repository);
        }
        const nowMs = yield* Clock.currentTimeMillis;
        yield* invalidateRepositoryEntries(
          holds,
          repository,
          (hold) => hold.untilMs > nowMs,
          options?.keepHeldWhile,
        );
      }),
  } satisfies PullRequestIndex;
});

/** Newest open match, else the newest match; `updatedAt` orders, unknown last. */
export function pickLatestChangeRequest<T extends { readonly state: string }>(
  matches: ReadonlyArray<T>,
  updatedAtMs: (item: T) => number | null,
): T | null {
  let latestOpen: T | null = null;
  let latest: T | null = null;
  const newer = (candidate: T, current: T | null) => {
    if (current === null) return true;
    return (updatedAtMs(candidate) ?? -Infinity) > (updatedAtMs(current) ?? -Infinity);
  };
  for (const item of matches) {
    if (item.state === "open" && newer(item, latestOpen)) latestOpen = item;
    if (newer(item, latest)) latest = item;
  }
  return latestOpen ?? latest;
}

export type IndexedChangeRequestLookup<T> =
  | { readonly resolved: true; readonly match: T | null }
  | { readonly resolved: false };

/**
 * Answers "the change request for this branch" from the index when it can.
 * An open match is final. Otherwise the answer is final only when the
 * listings prove nothing newer exists: the recent list is complete, or the
 * open list is complete and either a finished match was found or only open
 * change requests matter (`openOnly`, the default branch). A failed listing
 * fails the lookup: a per-branch query would ask the same unreachable forge.
 */
export const lookupIndexedChangeRequest = Effect.fn("lookupIndexedChangeRequest")(function* <
  T extends { readonly state: string },
  E,
>(input: {
  readonly readListing: (scope: PullRequestIndexScope) => Effect.Effect<PullRequestIndexListing, E>;
  readonly matches: (item: ChangeRequest) => T | null;
  readonly updatedAtMs: (item: T) => number | null;
  readonly openOnly: boolean;
}) {
  const select = (listing: PullRequestIndexListing) =>
    pickLatestChangeRequest(
      listing.items.flatMap((item) => {
        const matched = input.matches(item);
        return matched === null ? [] : [matched];
      }),
      input.updatedAtMs,
    );

  const recent = yield* input.readListing("all");
  const recentMatch = select(recent);
  if (recentMatch?.state === "open" || recent.complete) {
    return { resolved: true, match: recentMatch } as IndexedChangeRequestLookup<T>;
  }

  const open = yield* input.readListing("open");
  const openMatch = select(open);
  if (openMatch !== null) {
    return { resolved: true, match: openMatch } as IndexedChangeRequestLookup<T>;
  }
  if (open.complete && (recentMatch !== null || input.openOnly)) {
    return { resolved: true, match: recentMatch } as IndexedChangeRequestLookup<T>;
  }
  return { resolved: false } as IndexedChangeRequestLookup<T>;
});
