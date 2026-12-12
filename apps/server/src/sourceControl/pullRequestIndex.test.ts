import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { type ChangeRequest, SourceControlProviderError } from "@ryco/contracts";

import { inBackgroundProcessLane } from "../processGovernor.ts";
import {
  ForgeRateLimitStore,
  ForgeRateLimits,
  withForgeRateLimitGuards,
} from "./forgeRateLimit.ts";
import { pausedUntilOf } from "./lastGoodWhilePaused.ts";
import { makePullRequestIndex } from "./pullRequestIndex.ts";
import type {
  SourceControlProviderContext,
  SourceControlProviderShape,
} from "./SourceControlProvider.ts";
import { bindProviderContext } from "./SourceControlProviderRegistry.ts";

const T0 = 1_000_000_000_000;
const repository = "github\u0000https://github.com/acme/repo";
const context: SourceControlProviderContext = {
  provider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
  remoteName: "origin",
  remoteUrl: "git@github.com:acme/repo.git",
};

const changeRequest = (number: number): ChangeRequest => ({
  provider: "github",
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/repo/pull/${number}`,
  baseRefName: "main",
  headRefName: "feature",
  state: "open",
  updatedAt: Option.none(),
});

const rateLimited = (retryAt?: number) =>
  new SourceControlProviderError({
    provider: "github",
    operation: "listChangeRequests",
    detail: "GitHub API rate limit exceeded. Wait for the reset window and retry.",
    reason: "rate-limited",
    ...(retryAt !== undefined ? { retryAt } : {}),
  });

/** A guarded GitHub provider (as the registry hands it out) whose list reads are counted. */
function countingProvider(
  calls: { count: number },
  answer: () => Effect.Effect<ReadonlyArray<ChangeRequest>, SourceControlProviderError> = () =>
    Effect.succeed([]),
): SourceControlProviderShape {
  const loaded = {
    kind: "github",
    listChangeRequests: () =>
      Effect.suspend(() => {
        calls.count += 1;
        return answer();
      }),
  } as unknown as SourceControlProviderShape;
  return bindProviderContext(withForgeRateLimitGuards(loaded), context);
}

/** A store with a running 30 s pause for github.com. */
function pausedStore(): ForgeRateLimitStore {
  const store = new ForgeRateLimitStore();
  const key = { provider: "github" as const, host: "github.com", account: "" };
  store.recordRateLimit(store.lease(key), T0);
  return store;
}

/**
 * A forge that answers `[#1]` until `limit` is set, then "rate limited" (until `limit.retryAt`
 * when given), and again once `limit` is cleared.
 */
function limitingForge() {
  const calls = { count: 0 };
  const forge: { limit: { readonly retryAt?: number } | null } = { limit: null };
  const provider = countingProvider(calls, () =>
    forge.limit === null
      ? Effect.succeed([changeRequest(1)])
      : Effect.fail(rateLimited(forge.limit.retryAt)),
  );
  return { calls, forge, provider };
}

describe("pull request index invalidation", () => {
  it.effect(
    "only refreshes the selected scope and shares a live refresh even at a fixed version",
    () =>
      Effect.gen(function* () {
        const index = yield* makePullRequestIndex;
        const calls = { count: 0 };
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const provider = {
          ...countingProvider(calls, () =>
            calls.count === 4
              ? Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as([changeRequest(4)]),
                )
              : Effect.succeed([changeRequest(calls.count)]),
          ),
          getChangeRequestListVersion: () => Effect.succeed("same"),
        };
        const input = { repository, cwd: "/repo", provider };
        const open = index.read({ ...input, scope: "open" });
        const all = index.read({ ...input, scope: "all" });
        const branch = index.readBranch({ ...input, headSelector: "feature" });
        const fresh = index.read({ ...input, scope: "open", fresh: true });
        yield* open;
        yield* all;
        yield* branch;
        const first = yield* Effect.forkChild(fresh);
        yield* Deferred.await(started);
        const joined = yield* Effect.forkChild(
          Effect.all([fresh, open], { concurrency: "unbounded" }),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        const newest = yield* Fiber.join(first);
        assert.strictEqual(newest.items[0]?.number, 4);
        assert.deepStrictEqual(yield* Fiber.join(joined), [newest, newest]);
        assert.strictEqual((yield* all).items[0]?.number, 2);
        assert.strictEqual((yield* branch)[0]?.number, 3);
        assert.deepStrictEqual(yield* index.peek(repository), [yield* all, newest]);
        assert.strictEqual((yield* fresh).items[0]?.number, 5);
        assert.strictEqual((yield* open).items[0]?.number, 5);
        assert.strictEqual(calls.count, 5);
      }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  for (const scope of ["open", "all", "branch"] as const) {
    it.effect(`ignores a superseded ${scope} read for both live and rate-limited readers`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const index = yield* makePullRequestIndex;
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const calls = { count: 0 };
        let version: string | null = "same";
        const provider = {
          ...countingProvider(calls, () => {
            if (calls.count === 1)
              return Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as([changeRequest(1)]),
              );
            if (calls.count === 2) return Effect.succeed([changeRequest(2)]);
            return Effect.fail(rateLimited(T0 + 60_000));
          }),
          getChangeRequestListVersion: () => Effect.succeed(version),
        };
        const input = { repository, cwd: "/repo", provider };
        const read =
          scope === "branch"
            ? index.readBranch({ ...input, headSelector: "feature" })
            : index.read({ ...input, scope }).pipe(Effect.map((listing) => listing.items));
        const first = yield* Effect.forkChild(read);
        yield* Deferred.await(started);
        yield* index.invalidate(repository);
        assert.strictEqual((yield* read)[0]?.number, 2);
        yield* Deferred.succeed(release, undefined);
        assert.strictEqual((yield* Fiber.join(first))[0]?.number, 1);
        assert.strictEqual((yield* read)[0]?.number, 2);
        if (scope !== "branch") {
          assert.strictEqual((yield* index.peek(repository))[0]?.items[0]?.number, 2);
          // The version retained over an invalidation must refer to the newer list.
          yield* index.invalidate(repository);
          assert.deepStrictEqual(yield* index.peek(repository), []);
          assert.strictEqual((yield* read)[0]?.number, 2);
        }
        version = null;
        yield* index.invalidate(repository);
        const paused = yield* inBackgroundProcessLane(read);
        assert.strictEqual(paused[0]?.number, 2);
        assert.strictEqual(pausedUntilOf(paused), T0 + 60_000);
        assert.strictEqual(calls.count, 3);
      }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
    );
  }

  it.effect("a late automatic listing cannot replace the last good explicit refresh", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls = { count: 0 };
      const provider = countingProvider(calls, () => {
        if (calls.count === 1)
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as([changeRequest(1)]),
          );
        if (calls.count === 2) return Effect.succeed([changeRequest(2)]);
        return Effect.fail(rateLimited(T0 + 60_000));
      });
      const input = { repository, scope: "open" as const, cwd: "/repo", provider };
      const old = yield* Effect.forkChild(index.read(input));
      yield* Deferred.await(started);
      const fresh = index.read({ ...input, fresh: true });
      const latest = yield* fresh;
      assert.strictEqual(latest.items[0]?.number, 2);
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(old)).items[0]?.number, 1);
      assert.deepStrictEqual(yield* index.peek(repository), [latest]);
      yield* Effect.flip(fresh);
      const paused = yield* inBackgroundProcessLane(index.read(input));
      assert.strictEqual(paused.items[0]?.number, 2);
      assert.strictEqual(pausedUntilOf(paused), T0 + 60_000);
      assert.strictEqual(calls.count, 3);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("an evicted read cannot publish over its replacement in the same generation", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls = { count: 0 };
      const provider = {
        ...countingProvider(calls, () =>
          calls.count === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as([changeRequest(1)]),
              )
            : Effect.succeed([changeRequest(2)]),
        ),
        getChangeRequestListVersion: () => Effect.succeed("same"),
      };
      const read = index.read({ repository, scope: "open", cwd: "/repo", provider });
      const first = yield* Effect.forkChild(read);
      yield* Deferred.await(started);
      // The cache starts the provider before installing the in-flight entry.
      yield* Effect.yieldNow;
      // The 256 listing slots hold two scopes per repository. Filling those
      // slots can evict a running read without evicting its repository.
      const competing = { count: 0 };
      const other = countingProvider(competing);
      for (let i = 0; i < 128; i++) {
        for (const scope of ["open", "all"] as const) {
          yield* index.read({ repository: `r${i}`, scope, cwd: `/r${i}`, provider: other });
        }
      }
      assert.strictEqual(competing.count, 256);
      const replacement = yield* Effect.forkChild(read);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(replacement)).items[0]?.number, 2);
      assert.strictEqual((yield* Fiber.join(first)).items[0]?.number, 1);
      yield* index.invalidate(repository);
      assert.strictEqual((yield* read).items[0]?.number, 2);
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("a late pause check cannot clear a newer hold", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const { calls, forge, provider } = limitingForge();
      const read = index.read({ repository, scope: "open", cwd: "/repo", provider });
      forge.limit = { retryAt: T0 + 120_000 };
      yield* Effect.flip(read);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<boolean>();
      const invalidating = yield* Effect.forkChild(
        index.invalidate(repository, {
          keepHeldWhile: Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
        }),
      );
      yield* Deferred.await(started);
      yield* index.invalidate(repository);
      forge.limit = { retryAt: T0 + 180_000 };
      yield* Effect.flip(read);
      yield* Deferred.succeed(release, false);
      yield* Fiber.join(invalidating);
      yield* TestClock.adjust("12 seconds");
      assert.strictEqual((yield* Effect.flip(read)).retryAt, T0 + 180_000);
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("a late rate-limit failure cannot hide a success after invalidation", () =>
    Effect.gen(function* () {
      const index = yield* makePullRequestIndex;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls = { count: 0 };
      const provider = countingProvider(calls, () =>
        calls.count === 1
          ? Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(Effect.fail(rateLimited())),
            )
          : Effect.succeed([changeRequest(2)]),
      );
      const read = index.read({ repository, scope: "all", cwd: "/repo", provider });
      const first = yield* Effect.forkChild(Effect.flip(read));
      yield* Deferred.await(started);
      yield* index.invalidate(repository);
      assert.strictEqual((yield* read).items[0]?.number, 2);
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(first)).reason, "rate-limited");
      assert.strictEqual((yield* read).items[0]?.number, 2);
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );
});

describe("pull request index during a rate-limit pause", () => {
  it.effect("does not answer an interactive reader with a refused background read", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const calls = { count: 0 };
      const provider = countingProvider(calls);
      const input = { repository, scope: "all" as const, cwd: "/repo", provider };

      const refused = yield* index.read(input).pipe(inBackgroundProcessLane, Effect.flip);
      assert.strictEqual(refused.reason, "rate-limited");
      const branchRefused = yield* index
        .readBranch({ repository, headSelector: "feature", cwd: "/repo", provider })
        .pipe(inBackgroundProcessLane, Effect.flip);
      assert.strictEqual(branchRefused.reason, "rate-limited");
      assert.strictEqual(calls.count, 0);

      // Within the 10 s a failed listing is kept for, the focused thread reads live.
      yield* TestClock.adjust("2 seconds");
      const listing = yield* index.read(input);
      assert.deepStrictEqual(listing, { items: [], complete: true });
      yield* index.readBranch({ repository, headSelector: "feature", cwd: "/repo", provider });
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, pausedStore())),
  );

  it.effect("holds what the forge answered until its pause ends", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const calls = { count: 0 };
      const provider = countingProvider(calls, () => Effect.fail(rateLimited()));
      const input = { repository, scope: "all" as const, cwd: "/repo", provider };

      // No time named: the guessed pause (30 s) is the hold.
      const error = yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(error.retryAt, T0 + 30_000);
      yield* index.read(input).pipe(Effect.flip);
      yield* index.read({ ...input, fresh: true }).pipe(Effect.flip);
      yield* TestClock.adjust("11 seconds");
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 1);
      yield* TestClock.adjust("20 seconds");
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("serves the last good listing to background readers only", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const { calls, forge, provider } = limitingForge();
      const input = { repository, scope: "all" as const, cwd: "/repo", provider };

      const fresh = yield* index.read(input);
      assert.strictEqual(pausedUntilOf(fresh), null);
      forge.limit = {};
      yield* TestClock.adjust("61 seconds");

      // The focused thread gets the typed error, so it can say the forge is paused.
      const error = yield* index.read(input).pipe(Effect.flip);
      const retryAt = T0 + 61_000 + 30_000;
      assert.strictEqual(error.retryAt, retryAt);
      // Sidebar badges and sweeps keep the last listing, marked as served while paused.
      const served = yield* index.read(input).pipe(inBackgroundProcessLane);
      assert.deepStrictEqual(served.items, fresh.items);
      assert.strictEqual(pausedUntilOf(served), retryAt);
      assert.strictEqual(pausedUntilOf(served.items), retryAt);
      // It is never a known state for link writes.
      assert.deepStrictEqual(yield* index.peek(repository), []);
      assert.strictEqual(calls.count, 2);

      // After the pause the forge is asked again, and a fresh listing is unmarked.
      forge.limit = null;
      yield* TestClock.adjust("31 seconds");
      const again = yield* index.read(input).pipe(inBackgroundProcessLane);
      assert.strictEqual(pausedUntilOf(again), null);
      assert.strictEqual(calls.count, 3);
      assert.strictEqual((yield* index.peek(repository)).length, 1);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("serves nothing older than an hour, and nothing for other failures", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      let answer: Effect.Effect<
        ReadonlyArray<ChangeRequest>,
        SourceControlProviderError
      > = Effect.succeed([changeRequest(1)]);
      const calls = { count: 0 };
      const provider = countingProvider(calls, () => answer);
      const input = { repository, scope: "open" as const, cwd: "/repo", provider };

      yield* index.read(input);
      answer = Effect.fail(
        new SourceControlProviderError({
          provider: "github",
          operation: "listChangeRequests",
          detail: "host unreachable",
        }),
      );
      yield* TestClock.adjust("61 seconds");
      const offline = yield* index.read(input).pipe(inBackgroundProcessLane, Effect.flip);
      assert.strictEqual(offline.detail, "host unreachable");

      answer = Effect.fail(rateLimited());
      yield* TestClock.adjust("60 minutes");
      const tooOld = yield* index.read(input).pipe(inBackgroundProcessLane, Effect.flip);
      assert.strictEqual(tooOld.reason, "rate-limited");
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("keeps a held answer through invalidations while the pause runs", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const { calls, forge, provider } = limitingForge();
      const input = { repository, scope: "all" as const, cwd: "/repo", provider };
      let pauseChecks = 0;
      const stillPaused = (paused: boolean) =>
        Effect.sync(() => {
          pauseChecks += 1;
          return paused;
        });

      yield* index.read(input);
      // Nothing held: an invalidation drops as before and does not ask about a pause.
      yield* index.invalidate(repository, { keepHeldWhile: stillPaused(true) });
      assert.strictEqual(pauseChecks, 0);

      // The forge names a reset five minutes out.
      forge.limit = { retryAt: T0 + 5 * 60_000 };
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 2);

      // The periodic remote refresh invalidates before every read: while the
      // pause runs, the held answer survives it and the forge is not asked.
      for (let poll = 0; poll < 9; poll += 1) {
        yield* TestClock.adjust("30 seconds");
        yield* index.invalidate(repository, { keepHeldWhile: stillPaused(true) });
        const error = yield* index.read(input).pipe(Effect.flip);
        assert.strictEqual(error.retryAt, T0 + 5 * 60_000);
        const served = yield* index.read(input).pipe(inBackgroundProcessLane);
        assert.strictEqual(served.items[0]?.number, 1);
      }
      assert.strictEqual(calls.count, 2);
      assert.strictEqual(pauseChecks, 9);

      // A request of the user's ended the pause: the next invalidation drops the hold.
      yield* index.invalidate(repository, { keepHeldWhile: stillPaused(false) });
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 3);
      // Without a pause check an invalidation drops it too.
      yield* index.invalidate(repository);
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 4);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("keeps a branch's last good answer and hold across invalidations", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const { calls, forge, provider } = limitingForge();
      const input = { repository, headSelector: "feature", cwd: "/repo", provider };

      yield* index.readBranch(input);
      // The generation bump drops the cached answer, not the last good one.
      yield* index.invalidate(repository);
      forge.limit = { retryAt: T0 + 120_000 };
      yield* index.readBranch(input).pipe(Effect.flip);
      const served = yield* index.readBranch(input).pipe(inBackgroundProcessLane);
      assert.deepStrictEqual(
        served.map((item) => item.number),
        [1],
      );
      assert.strictEqual(pausedUntilOf(served), T0 + 120_000);

      yield* index.invalidate(repository, { keepHeldWhile: Effect.succeed(true) });
      yield* index.readBranch(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 2);
      yield* index.invalidate(repository, { keepHeldWhile: Effect.succeed(false) });
      yield* index.readBranch(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 3);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );
});

/** A provider with a list version (`getChangeRequestListVersion`); both reads are counted. */
function versionedProvider(state: { version: string | null; lists: number; versions: number }) {
  return {
    kind: "github",
    listChangeRequests: () =>
      Effect.sync(() => {
        state.lists += 1;
        return [changeRequest(state.lists)];
      }),
    getChangeRequestListVersion: () =>
      Effect.sync(() => {
        state.versions += 1;
        return state.version;
      }),
  } as unknown as SourceControlProviderShape;
}

describe("pull request index revalidation by list version", () => {
  it.effect("keeps an expired listing while the host's list version has not moved", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const state = { version: "7@2026-11-10T00:00:00Z" as string | null, lists: 0, versions: 0 };
      const input = {
        repository,
        scope: "all" as const,
        cwd: "/repo",
        provider: versionedProvider(state),
      };

      const first = yield* index.read(input);
      // Both scopes of a repository read back to back share one version read.
      yield* index.read({ ...input, scope: "open" });
      assert.deepStrictEqual([state.lists, state.versions], [2, 1]);

      // Expired, unchanged: the same listing, no list read.
      yield* TestClock.adjust("61 seconds");
      assert.strictEqual(yield* index.read(input), first);
      assert.deepStrictEqual([state.lists, state.versions], [2, 2]);

      // Kept at most 10 minutes on one version, whatever it says.
      yield* TestClock.adjust("8 minutes");
      assert.strictEqual(yield* index.read(input), first);
      yield* TestClock.adjust("61 seconds");
      const relisted = yield* index.read(input);
      assert.notStrictEqual(relisted, first);
      assert.deepStrictEqual([state.lists, state.versions], [3, 4]);

      // A pull request opened or changed moves the version: listed again.
      state.version = "8@2026-11-10T00:01:00Z";
      yield* TestClock.adjust("61 seconds");
      const next = yield* index.read(input);
      assert.notStrictEqual(next, relisted);
      assert.deepStrictEqual([state.lists, state.versions], [4, 5]);
    }),
  );

  it.effect("lists again when the host cannot tell its list version", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const state = { version: null as string | null, lists: 0, versions: 0 };
      const input = {
        repository,
        scope: "all" as const,
        cwd: "/repo",
        provider: versionedProvider(state),
      };
      yield* index.read(input);
      yield* TestClock.adjust("61 seconds");
      yield* index.read(input);
      assert.strictEqual(state.lists, 2);
    }),
  );

  it.effect("a poll keeps the listing; a git action or turn asks for the version again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const state = { version: "7@2026-11-10T00:00:00Z" as string | null, lists: 0, versions: 0 };
      const input = {
        repository,
        scope: "all" as const,
        cwd: "/repo",
        provider: versionedProvider(state),
      };
      yield* index.read(input);

      yield* index.invalidate(repository, { periodic: true });
      yield* index.read(input);
      assert.deepStrictEqual([state.lists, state.versions], [1, 1]);

      // Within the version's own short life, an invalidation still asks the host again.
      yield* index.invalidate(repository);
      yield* index.read(input);
      assert.deepStrictEqual([state.lists, state.versions], [1, 2]);

      state.version = "8@2026-11-10T00:01:00Z";
      yield* index.invalidate(repository);
      yield* index.read(input);
      assert.deepStrictEqual([state.lists, state.versions], [2, 3]);
    }),
  );
});

describe("pull request index polls and rate-limit holds", () => {
  it.effect("a poll keeps the listing but releases a hold whose pause has ended", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const index = yield* makePullRequestIndex;
      const { calls, forge, provider } = limitingForge();
      const input = { repository, scope: "all" as const, cwd: "/repo", provider };

      forge.limit = { retryAt: T0 + 15 * 60_000 };
      yield* index.read(input).pipe(Effect.flip);
      assert.strictEqual(calls.count, 1);

      // The forge recovered early: a poll that learns so lets the next read through.
      forge.limit = null;
      yield* TestClock.adjust("11 seconds");
      yield* index.invalidate(repository, { periodic: true, keepHeldWhile: Effect.succeed(false) });
      const listing = yield* index.read(input);
      assert.strictEqual(listing.items.length, 1);
      assert.strictEqual(calls.count, 2);
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );
});
