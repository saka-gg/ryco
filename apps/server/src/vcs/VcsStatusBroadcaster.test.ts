import { assert, it, describe } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Fiber,
  Layer,
  Option,
  Path,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import {
  SourceControlProviderError,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
  type VcsStatusResult,
  type VcsStatusStreamEvent,
} from "@ryco/contracts";

import { type LogOnceEveryDecision, LogOnceEveryLimiter } from "@ryco/shared/logOnceEvery";

import * as VcsStatusBroadcaster from "./VcsStatusBroadcaster.ts";
import type { VcsRefSummary } from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";

const baseLocalStatus: VcsStatusLocalResult = {
  isRepo: true,
  sourceControlProvider: {
    kind: "github",
    name: "GitHub",
    baseUrl: "https://github.com",
  },
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature/status-broadcast",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

const baseRemoteStatus: VcsStatusRemoteResult = {
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

const baseStatus: VcsStatusResult = {
  ...baseLocalStatus,
  ...baseRemoteStatus,
};

function makeTestLayer(state: {
  currentLocalStatus: VcsStatusLocalResult;
  currentRemoteStatus: VcsStatusRemoteResult | null;
  localStatusCalls: number;
  remoteStatusCalls: number;
  localInvalidationCalls: number;
  remoteInvalidationCalls: number;
}) {
  return VcsStatusBroadcaster.layer.pipe(
    Layer.provide(
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        localStatus: () =>
          Effect.sync(() => {
            state.localStatusCalls += 1;
            return state.currentLocalStatus;
          }),
        remoteStatus: () =>
          Effect.sync(() => {
            state.remoteStatusCalls += 1;
            return state.currentRemoteStatus;
          }),
        invalidateLocalStatus: () =>
          Effect.sync(() => {
            state.localInvalidationCalls += 1;
          }),
        invalidateRemoteStatus: () =>
          Effect.sync(() => {
            state.remoteInvalidationCalls += 1;
          }),
      }),
    ),
  );
}

describe("VcsStatusBroadcaster", () => {
  it("backs off remote refresh failures from the configured interval", () => {
    assert.equal(
      Duration.toMillis(VcsStatusBroadcaster.remoteRefreshFailureDelay(1, Duration.seconds(5))),
      30_000,
    );
    assert.equal(
      Duration.toMillis(VcsStatusBroadcaster.remoteRefreshFailureDelay(2, Duration.seconds(5))),
      60_000,
    );
    assert.equal(
      Duration.toMillis(VcsStatusBroadcaster.remoteRefreshFailureDelay(10, Duration.seconds(5))),
      Duration.toMillis(Duration.minutes(15)),
    );
    assert.equal(
      Duration.toMillis(
        VcsStatusBroadcaster.remoteRefreshFailureDelay(10_000, Duration.seconds(5)),
      ),
      Duration.toMillis(Duration.minutes(15)),
    );
  });

  it("logs a steadily failing remote refresh in full once, then as hourly summaries", () => {
    const limiter = new LogOnceEveryLimiter();
    const decisions: Array<LogOnceEveryDecision["kind"]> = [];
    let nowMs = 0;
    for (let failures = 1; failures <= 40; failures += 1) {
      const nextDelay = VcsStatusBroadcaster.remoteRefreshFailureDelay(
        failures,
        Duration.seconds(30),
      );
      const window = VcsStatusBroadcaster.remoteRefreshFailureLogWindow(nextDelay);
      decisions.push(
        limiter.admit("vcs.remoteStatusRefresh:/repo", Duration.toMillis(window), nowMs).kind,
      );
      nowMs += Duration.toMillis(nextDelay);
    }
    // About nine hours of 15-minute retries.
    assert.deepStrictEqual(
      decisions.filter((kind) => kind === "log"),
      ["log"],
    );
    assert.isAtMost(
      decisions.filter((kind) => kind === "summary").length,
      Math.ceil(nowMs / Duration.toMillis(Duration.hours(1))),
    );
  });

  it("waits out a forge's rate-limit pause before the next remote refresh", () => {
    const nowMs = 1_000_000;
    const rateLimited = (retryAt?: number) =>
      Cause.fail(
        new SourceControlProviderError({
          provider: "github",
          operation: "listChangeRequests",
          detail: "GitHub API rate limit exceeded.",
          reason: "rate-limited",
          ...(retryAt !== undefined ? { retryAt } : {}),
        }),
      );
    const delayMs = (cause: Cause.Cause<unknown>) =>
      Duration.toMillis(VcsStatusBroadcaster.remoteRefreshPauseDelay(cause, nowMs));
    assert.equal(delayMs(rateLimited(nowMs + 120_000)), 120_000);
    // Capped like the failure backoff; nothing for a past time, none, or another failure.
    assert.equal(delayMs(rateLimited(nowMs + 3_600_000)), Duration.toMillis(Duration.minutes(15)));
    assert.equal(delayMs(rateLimited(nowMs - 1)), 0);
    assert.equal(delayMs(rateLimited()), 0);
    assert.equal(delayMs(Cause.fail(new Error("offline"))), 0);
  });

  it.effect("asks a rate-limited forge once per pause while polling", () => {
    const pauseEnd = 5 * 60_000;
    const polls: Array<number> = [];
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          // The forge answers "rate limited until five minutes from now" until then.
          remoteStatus: () =>
            Effect.flatMap(Clock.currentTimeMillis, (now) =>
              now < pauseEnd
                ? Effect.fail(
                    new SourceControlProviderError({
                      provider: "github",
                      operation: "listChangeRequests",
                      detail: "GitHub API rate limit exceeded.",
                      reason: "rate-limited",
                      retryAt: pauseEnd,
                    }),
                  )
                : Effect.succeed(baseRemoteStatus),
            ),
          refreshRemoteTrackingRefs: () => Effect.succeed(false),
          invalidateLocalStatus: () => Effect.void,
          // Only the poll invalidates before it reads.
          invalidateRemoteStatus: () =>
            Effect.flatMap(Clock.currentTimeMillis, (now) => Effect.sync(() => polls.push(now))),
        }),
      ),
    );
    const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
      discard: true,
    });
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster
        .streamStatus(
          { cwd: "/repo" },
          { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)) },
        )
        .pipe(Stream.runDrain, Effect.forkScoped);
      yield* settle;
      for (let step = 0; step < 10; step += 1) {
        yield* TestClock.adjust(Duration.seconds(30));
        yield* settle;
      }
      assert.deepStrictEqual(polls, [0, pauseEnd]);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect("tells the workflow when a poll's fetch moved the remote refs", () => {
    let moved = false;
    const invalidations: Array<boolean | undefined> = [];
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          remoteStatus: () => Effect.succeed(baseRemoteStatus),
          refreshRemoteTrackingRefs: () => Effect.sync(() => moved),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: (_cwd, options) =>
            Effect.sync(() => invalidations.push(options?.periodic)),
        }),
      ),
    );
    const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
      discard: true,
    });
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster
        .streamStatus(
          { cwd: "/repo" },
          { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)) },
        )
        .pipe(Stream.runDrain, Effect.forkScoped);
      yield* settle;
      // A poll whose fetch found nothing new says so: cached row details may stand.
      assert.deepStrictEqual(invalidations, [true]);

      // A push from elsewhere: the next poll's fetch moves the refs, so rows must see newer
      // details.
      moved = true;
      yield* TestClock.adjust(Duration.seconds(30));
      yield* settle;
      assert.deepStrictEqual(invalidations, [true, false]);

      // An explicit refresh always asks for newer details.
      moved = false;
      yield* broadcaster.refreshStatus("/repo");
      assert.deepStrictEqual(invalidations, [true, false, false]);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect("keeps an explicit refresh's rule when it shares a poll's refresh", () => {
    const invalidations: Array<boolean | undefined> = [];
    let blocked: Deferred.Deferred<void> | null = null;
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          remoteStatus: () =>
            Effect.suspend(() => {
              const gate = blocked;
              blocked = null;
              return gate === null ? Effect.void : Deferred.await(gate);
            }).pipe(Effect.as(baseRemoteStatus)),
          refreshRemoteTrackingRefs: () => Effect.succeed(false),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: (_cwd, options) =>
            Effect.sync(() => invalidations.push(options?.periodic)),
        }),
      ),
    );
    const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
      discard: true,
    });
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster
        .streamStatus(
          { cwd: "/repo" },
          { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)) },
        )
        .pipe(Stream.runDrain, Effect.forkScoped);
      yield* settle;
      assert.deepStrictEqual(invalidations, [true]);

      // A refresh is reading the forge when a poll and then an explicit refresh come in: both
      // wait for it, and the poll's trailing refresh, first in line, serves both.
      const gate = yield* Deferred.make<void>();
      blocked = gate;
      const first = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(30));
      yield* settle;
      const second = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
      yield* settle;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);

      // The shared refresh still asks for newer details, as the explicit one did.
      assert.deepStrictEqual(invalidations, [true, false, false]);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect("reuses the cached VCS status across repeated reads", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

      const first = yield* broadcaster.getStatus({ cwd: "/repo" });
      const second = yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.deepStrictEqual(first, baseStatus);
      assert.deepStrictEqual(second, baseStatus);
      assert.equal(state.localStatusCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);
      assert.equal(state.localInvalidationCalls, 0);
      assert.equal(state.remoteInvalidationCalls, 0);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("expires local and remote broadcaster cache entries at their workflow TTLs", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

      yield* broadcaster.getStatus({ cwd: "/repo" });
      yield* TestClock.adjust(Duration.millis(4_999));
      yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.equal(state.localStatusCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);

      state.currentLocalStatus = {
        ...baseLocalStatus,
        refName: "feature/expired-local-status",
      };
      yield* TestClock.adjust(Duration.millis(1));
      const remountedSnapshot = yield* Stream.runHead(broadcaster.streamStatus({ cwd: "/repo" }));

      assert.deepStrictEqual(Option.getOrThrow(remountedSnapshot), {
        _tag: "snapshot",
        local: state.currentLocalStatus,
        remote: baseRemoteStatus,
      } satisfies VcsStatusStreamEvent);
      assert.equal(state.localStatusCalls, 2);
      assert.equal(state.remoteStatusCalls, 1);

      state.currentRemoteStatus = {
        ...baseRemoteStatus,
        behindCount: 3,
      };
      yield* TestClock.adjust(Duration.seconds(25));
      const expiredStreamSnapshot = yield* Stream.runHead(
        broadcaster.streamStatus({ cwd: "/repo" }),
      );

      assert.deepStrictEqual(Option.getOrThrow(expiredStreamSnapshot), {
        _tag: "snapshot",
        local: state.currentLocalStatus,
        remote: null,
      } satisfies VcsStatusStreamEvent);
      assert.equal(state.localStatusCalls, 3);
      assert.equal(state.remoteStatusCalls, 1);

      const expired = yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.deepStrictEqual(expired, {
        ...state.currentLocalStatus,
        ...state.currentRemoteStatus,
      });
      assert.equal(state.localStatusCalls, 3);
      assert.equal(state.remoteStatusCalls, 2);
      assert.equal(state.localInvalidationCalls, 0);
      assert.equal(state.remoteInvalidationCalls, 0);
    }).pipe(Effect.provide(Layer.merge(makeTestLayer(state), TestClock.layer())));
  });

  it.effect("refreshes the cached snapshot after explicit invalidation", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const initial = yield* broadcaster.getStatus({ cwd: "/repo" });

      state.currentLocalStatus = {
        ...baseLocalStatus,
        refName: "feature/updated-status",
      };
      state.currentRemoteStatus = {
        ...baseRemoteStatus,
        aheadCount: 2,
      };
      const refreshed = yield* broadcaster.refreshStatus("/repo");
      const cached = yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.deepStrictEqual(initial, baseStatus);
      assert.deepStrictEqual(refreshed, {
        ...state.currentLocalStatus,
        ...state.currentRemoteStatus,
      });
      assert.deepStrictEqual(cached, {
        ...state.currentLocalStatus,
        ...state.currentRemoteStatus,
      });
      assert.equal(state.localStatusCalls, 2);
      assert.equal(state.remoteStatusCalls, 2);
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 1);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("reuses a local refresh begun after the changes a second caller must observe", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* TestClock.adjust(Duration.millis(1_000));
      state.currentLocalStatus = { ...baseLocalStatus, hasWorkingTreeChanges: true };
      // A turn completed at 1,000: the checkpoint reactor refreshes.
      const first = yield* broadcaster.refreshLocalStatus("/repo", { observedSinceMs: 1_000 });
      // 18 ms later the thread's git sync refreshes after the same turn: no second git status
      // (two before).
      yield* TestClock.adjust(Duration.millis(18));
      const second = yield* broadcaster.refreshLocalStatus("/repo", { observedSinceMs: 1_000 });
      assert.deepStrictEqual(second, first);
      assert.equal(state.localStatusCalls, 1);

      // A change reported after that refresh began is read again, as is a refresh that names no
      // time (a git action from a client).
      yield* broadcaster.refreshLocalStatus("/repo", { observedSinceMs: 1_010 });
      assert.equal(state.localStatusCalls, 2);
      yield* broadcaster.refreshLocalStatus("/repo");
      assert.equal(state.localStatusCalls, 3);
      // Through the full refresh too.
      yield* broadcaster.refreshStatus("/repo", { observedSinceMs: 1_018 });
      assert.equal(state.localStatusCalls, 3);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("refreshes only the cached local snapshot when requested", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const initial = yield* broadcaster.getStatus({ cwd: "/repo" });

      state.currentLocalStatus = {
        ...baseLocalStatus,
        refName: "feature/local-only-refresh",
        hasWorkingTreeChanges: true,
      };

      const refreshedLocal = yield* broadcaster.refreshLocalStatus("/repo");
      const cached = yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.deepStrictEqual(initial, baseStatus);
      assert.deepStrictEqual(refreshedLocal, state.currentLocalStatus);
      assert.deepStrictEqual(cached, {
        ...state.currentLocalStatus,
        ...baseRemoteStatus,
      });
      assert.equal(state.localStatusCalls, 2);
      assert.equal(state.remoteStatusCalls, 1);
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 0);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("coalesces trailing refreshes across normalized CWD aliases after a mutation", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    let localStartedDeferred: Deferred.Deferred<void> | null = null;
    let remoteStartedDeferred: Deferred.Deferred<void> | null = null;
    let releaseLocalDeferred: Deferred.Deferred<void> | null = null;
    let releaseRemoteDeferred: Deferred.Deferred<void> | null = null;
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () =>
            Effect.gen(function* () {
              state.localStatusCalls += 1;
              const captured = state.currentLocalStatus;
              if (localStartedDeferred) {
                yield* Deferred.succeed(localStartedDeferred, undefined).pipe(Effect.ignore);
              }
              if (releaseLocalDeferred) {
                yield* Deferred.await(releaseLocalDeferred);
              }
              return captured;
            }),
          remoteStatus: () =>
            Effect.gen(function* () {
              state.remoteStatusCalls += 1;
              if (remoteStartedDeferred) {
                yield* Deferred.succeed(remoteStartedDeferred, undefined).pipe(Effect.ignore);
              }
              if (releaseRemoteDeferred) {
                yield* Deferred.await(releaseRemoteDeferred);
              }
              return state.currentRemoteStatus;
            }),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        } satisfies Partial<GitWorkflowService.GitWorkflowServiceShape>),
      ),
    );

    return Effect.gen(function* () {
      localStartedDeferred = yield* Deferred.make<void>();
      remoteStartedDeferred = yield* Deferred.make<void>();
      releaseLocalDeferred = yield* Deferred.make<void>();
      releaseRemoteDeferred = yield* Deferred.make<void>();

      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const realDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-vcs-status-coalesced-real-",
      });
      const linkParent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-vcs-status-coalesced-link-",
      });
      const linkDir = path.join(linkParent, "repo-link");
      yield* fileSystem.symlink(realDir, linkDir);

      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const first = yield* broadcaster.refreshStatus(linkDir).pipe(Effect.forkScoped);
      yield* Deferred.await(localStartedDeferred);

      state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/new-mutation" };
      const second = yield* broadcaster.refreshStatus(realDir).pipe(Effect.forkScoped);
      const third = yield* broadcaster.refreshStatus(linkDir).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.localStatusCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 0);
      assert.equal(state.remoteStatusCalls, 0);

      yield* Deferred.succeed(releaseLocalDeferred, undefined);
      yield* Deferred.await(remoteStartedDeferred);
      yield* Effect.yieldNow;

      assert.equal(state.remoteInvalidationCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);

      yield* Deferred.succeed(releaseRemoteDeferred, undefined);
      const [firstResult, secondResult, thirdResult] = yield* Effect.all([
        Fiber.join(first),
        Fiber.join(second),
        Fiber.join(third),
      ]);

      assert.deepStrictEqual(firstResult, baseStatus);
      assert.deepStrictEqual(secondResult, { ...state.currentLocalStatus, ...baseRemoteStatus });
      assert.deepStrictEqual(thirdResult, secondResult);

      state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/after-coalescing" };
      state.currentRemoteStatus = { ...baseRemoteStatus, aheadCount: 1 };
      const explicitlyRefreshed = yield* broadcaster.refreshStatus(realDir);

      assert.deepStrictEqual(explicitlyRefreshed, {
        ...state.currentLocalStatus,
        ...state.currentRemoteStatus,
      });
      assert.equal(state.localInvalidationCalls, 3);
      assert.equal(state.remoteInvalidationCalls, 3);
      assert.equal(state.localStatusCalls, 3);
      assert.equal(state.remoteStatusCalls, 3);
    }).pipe(Effect.provide(Layer.mergeAll(testLayer, NodeServices.layer)));
  });

  it.effect("keeps a shared refresh alive when its first caller is interrupted", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    let localStartedDeferred: Deferred.Deferred<void> | null = null;
    let localInterruptedDeferred: Deferred.Deferred<void> | null = null;
    let releaseLocalDeferred: Deferred.Deferred<void> | null = null;
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () =>
            Effect.gen(function* () {
              state.localStatusCalls += 1;
              if (localStartedDeferred) {
                yield* Deferred.succeed(localStartedDeferred, undefined).pipe(Effect.ignore);
              }
              if (releaseLocalDeferred) {
                yield* Deferred.await(releaseLocalDeferred);
              }
              return state.currentLocalStatus;
            }).pipe(
              Effect.onInterrupt(() =>
                localInterruptedDeferred
                  ? Deferred.succeed(localInterruptedDeferred, undefined).pipe(Effect.ignore)
                  : Effect.void,
              ),
            ),
          remoteStatus: () => Effect.succeed(state.currentRemoteStatus),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        } satisfies Partial<GitWorkflowService.GitWorkflowServiceShape>),
      ),
    );

    return Effect.gen(function* () {
      localStartedDeferred = yield* Deferred.make<void>();
      localInterruptedDeferred = yield* Deferred.make<void>();
      releaseLocalDeferred = yield* Deferred.make<void>();

      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const firstCaller = yield* broadcaster.refreshLocalStatus("/repo").pipe(Effect.forkScoped);
      yield* Deferred.await(localStartedDeferred);
      const joinedCaller = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      yield* Fiber.interrupt(firstCaller);

      assert.isTrue(Option.isNone(yield* Deferred.poll(localInterruptedDeferred)));
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.localStatusCalls, 1);

      yield* Deferred.succeed(releaseLocalDeferred, undefined);
      const result = yield* Fiber.join(joinedCaller);

      assert.deepStrictEqual(result, baseStatus);
      assert.isTrue(Option.isNone(yield* Deferred.poll(localInterruptedDeferred)));
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.localStatusCalls, 1);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect("serializes an explicit refresh behind a blocked initial load", () => {
    const initialLocalStatus = {
      ...baseLocalStatus,
      refName: "feature/initial-load",
    };
    const refreshedLocalStatus = {
      ...baseLocalStatus,
      refName: "feature/refreshed-after-load",
    };
    const state = {
      currentLocalStatus: initialLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    let initialLoadStartedDeferred: Deferred.Deferred<void> | null = null;
    let releaseInitialLoadDeferred: Deferred.Deferred<void> | null = null;
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () =>
            Effect.gen(function* () {
              state.localStatusCalls += 1;
              const statusAtStart = state.currentLocalStatus;
              if (state.localStatusCalls === 1) {
                if (initialLoadStartedDeferred) {
                  yield* Deferred.succeed(initialLoadStartedDeferred, undefined).pipe(
                    Effect.ignore,
                  );
                }
                if (releaseInitialLoadDeferred) {
                  yield* Deferred.await(releaseInitialLoadDeferred);
                }
              }
              return statusAtStart;
            }),
          remoteStatus: () =>
            Effect.sync(() => {
              state.remoteStatusCalls += 1;
              return state.currentRemoteStatus;
            }),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        } satisfies Partial<GitWorkflowService.GitWorkflowServiceShape>),
      ),
    );

    return Effect.gen(function* () {
      initialLoadStartedDeferred = yield* Deferred.make<void>();
      releaseInitialLoadDeferred = yield* Deferred.make<void>();

      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const initialRead = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
      yield* Deferred.await(initialLoadStartedDeferred);

      state.currentLocalStatus = refreshedLocalStatus;
      const refresh = yield* broadcaster.refreshLocalStatus("/repo").pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      assert.equal(state.localStatusCalls, 1);
      assert.equal(state.localInvalidationCalls, 0);

      yield* Deferred.succeed(releaseInitialLoadDeferred, undefined);
      const initial = yield* Fiber.join(initialRead);
      const refreshed = yield* Fiber.join(refresh);
      const cached = yield* broadcaster.getStatus({ cwd: "/repo" });

      assert.deepStrictEqual(initial, {
        ...initialLocalStatus,
        ...baseRemoteStatus,
      });
      assert.deepStrictEqual(refreshed, refreshedLocalStatus);
      assert.deepStrictEqual(cached, {
        ...refreshedLocalStatus,
        ...baseRemoteStatus,
      });
      assert.equal(state.localStatusCalls, 2);
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 0);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect("normalizes symlinked CWDs before cache lookup and workflow calls", () => {
    const seenCwds: string[] = [];
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: (input) =>
            Effect.sync(() => {
              seenCwds.push(input.cwd);
              state.localStatusCalls += 1;
              return state.currentLocalStatus;
            }),
          remoteStatus: (input) =>
            Effect.sync(() => {
              seenCwds.push(input.cwd);
              state.remoteStatusCalls += 1;
              return state.currentRemoteStatus;
            }),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        } satisfies Partial<GitWorkflowService.GitWorkflowServiceShape>),
      ),
    );

    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const realDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-vcs-status-real-",
      });
      const linkParent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-vcs-status-link-",
      });
      const linkDir = path.join(linkParent, "repo-link");
      yield* fileSystem.symlink(realDir, linkDir);
      const realPath = yield* fileSystem.realPath(realDir);

      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: linkDir });
      yield* broadcaster.getStatus({ cwd: realDir });

      assert.deepStrictEqual(seenCwds, [realPath, realPath]);
      assert.equal(state.localStatusCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);
    }).pipe(Effect.provide(Layer.mergeAll(testLayer, NodeServices.layer)));
  });

  it.effect("loads remote status once with polling disabled and preserves it after its TTL", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const events: VcsStatusStreamEvent[] = [];
      const loaded = yield* Deferred.make<void>();
      const changed = yield* Deferred.make<VcsStatusStreamEvent>();
      yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
        Stream.runForEach((event) => {
          events.push(event);
          if (event._tag === "remoteUpdated") return Deferred.succeed(loaded, undefined);
          if (event.local.refName === "feature/changed") return Deferred.succeed(changed, event);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* Deferred.await(loaded);
      assert.deepStrictEqual(events, [
        { _tag: "snapshot", local: baseLocalStatus, remote: null },
        { _tag: "remoteUpdated", remote: baseRemoteStatus },
      ]);
      yield* TestClock.adjust(Duration.seconds(31));
      state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/changed" };
      yield* broadcaster.refreshLocalStatus("/repo");
      assert.deepStrictEqual(yield* Deferred.await(changed), {
        _tag: "snapshot",
        local: state.currentLocalStatus,
        remote: baseRemoteStatus,
      });
      assert.equal(state.remoteStatusCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 0);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("keeps local updates flowing during a slow or failed initial remote load", () =>
    Effect.gen(function* () {
      const remoteStarted = yield* Deferred.make<void>();
      const releaseRemote = yield* Deferred.make<void>();
      const remoteFailed = yield* Deferred.make<void>();
      let local = baseLocalStatus;
      const testLayer = VcsStatusBroadcaster.layer.pipe(
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: () => Effect.sync(() => local),
            remoteStatus: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(remoteStarted, undefined);
                yield* Deferred.await(releaseRemote);
                yield* Deferred.succeed(remoteFailed, undefined);
                return yield* Effect.die("Remote unavailable");
              }),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const during = yield* Deferred.make<void>();
        const after = yield* Deferred.make<void>();
        yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
          Stream.runForEach((event) => {
            if (event._tag !== "snapshot") return Effect.void;
            if (event.local.refName === "during") return Deferred.succeed(during, undefined);
            if (event.local.refName === "after") return Deferred.succeed(after, undefined);
            return Effect.void;
          }),
          Effect.forkScoped,
        );
        yield* Deferred.await(remoteStarted);
        local = { ...baseLocalStatus, refName: "during" };
        yield* broadcaster.refreshLocalStatus("/repo");
        yield* Deferred.await(during);
        yield* Deferred.succeed(releaseRemote, undefined);
        yield* Deferred.await(remoteFailed);
        yield* Effect.yieldNow;
        local = { ...baseLocalStatus, refName: "after" };
        yield* broadcaster.refreshLocalStatus("/repo");
        yield* Deferred.await(after);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("publishes unchanged remote status to a subscriber after cache expiration", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      yield* TestClock.adjust(Duration.seconds(31));
      const events = yield* broadcaster
        .streamStatus(
          { cwd: "/repo" },
          {
            automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)),
          },
        )
        .pipe(Stream.take(2), Stream.runCollect);
      assert.deepStrictEqual(Array.from(events), [
        { _tag: "snapshot", local: baseLocalStatus, remote: null },
        { _tag: "snapshot", local: baseLocalStatus, remote: baseRemoteStatus },
      ]);
      assert.equal(state.remoteStatusCalls, 2);
      assert.equal(state.remoteInvalidationCalls, 1);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect(
    "hydrates stale subscribers without repeating remote metadata for existing ones",
    () => {
      const state = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: baseRemoteStatus as VcsStatusRemoteResult | null,
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
      };
      return Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const events: VcsStatusStreamEvent[] = [];
        const hydrated = yield* Deferred.make<void>();
        const changed = yield* Deferred.make<void>();
        const cleared = yield* Deferred.make<void>();
        yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
          Stream.runForEach((event) => {
            events.push(event);
            if (event._tag === "localUpdated") return Effect.void;
            if (event.remote?.behindCount === 2) return Deferred.succeed(changed, undefined);
            if (event.remote !== null) return Deferred.succeed(hydrated, undefined);
            if (events.length > 2) return Deferred.succeed(cleared, undefined);
            return Effect.void;
          }),
          Effect.forkScoped,
        );
        yield* Deferred.await(hydrated);
        yield* TestClock.adjust(Duration.seconds(31));

        const newSubscriberEvents = yield* broadcaster
          .streamStatus(
            { cwd: "/repo" },
            { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)) },
          )
          .pipe(Stream.take(2), Stream.runCollect);
        assert.deepStrictEqual(Array.from(newSubscriberEvents), [
          { _tag: "snapshot", local: baseLocalStatus, remote: null },
          { _tag: "snapshot", local: baseLocalStatus, remote: baseRemoteStatus },
        ]);

        // Let the local cache expire too: the next poll then emits remoteUpdated
        // instead of snapshot. Equality must compare status, not the event tag.
        yield* TestClock.adjust(Duration.seconds(31));
        state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/updated" };
        yield* broadcaster.refreshLocalStatus("/repo");
        yield* broadcaster.refreshStatus("/repo");
        yield* TestClock.adjust(Duration.seconds(31));
        const pollScope = yield* Scope.make();
        yield* broadcaster
          .streamStatus(
            { cwd: "/repo" },
            { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)) },
          )
          .pipe(Stream.runDrain, Effect.forkIn(pollScope));
        yield* TestClock.adjust(Duration.seconds(30));
        yield* Scope.close(pollScope, Exit.void);
        state.currentRemoteStatus = { ...baseRemoteStatus, behindCount: 2 };
        yield* broadcaster.refreshStatus("/repo");
        yield* Deferred.await(changed);
        assert.equal(events.length, 4);
        assert.equal(events[2]?._tag, "snapshot");
        assert.deepStrictEqual(events[3], {
          _tag: "snapshot",
          local: state.currentLocalStatus,
          remote: state.currentRemoteStatus,
        });

        state.currentRemoteStatus = null;
        yield* broadcaster.refreshStatus("/repo");
        yield* Deferred.await(cleared);
        assert.deepStrictEqual(events[4], {
          _tag: "snapshot",
          local: state.currentLocalStatus,
          remote: null,
        });
        assert.equal(events.length, 5);
      }).pipe(Effect.provide(makeTestLayer(state)));
    },
  );

  it.effect("releases a remote poller when stream construction is interrupted", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    let firstRemoteStartedDeferred: Deferred.Deferred<void> | null = null;
    let releaseFirstRemoteDeferred: Deferred.Deferred<void> | null = null;
    let firstRemoteCompletedDeferred: Deferred.Deferred<void> | null = null;
    let secondRemoteStartedDeferred: Deferred.Deferred<void> | null = null;
    const testLayer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          remoteStatus: () =>
            Effect.gen(function* () {
              state.remoteStatusCalls += 1;
              if (state.remoteStatusCalls === 1) {
                if (firstRemoteStartedDeferred) {
                  yield* Deferred.succeed(firstRemoteStartedDeferred, undefined);
                }
                if (releaseFirstRemoteDeferred) {
                  yield* Deferred.await(releaseFirstRemoteDeferred);
                }
                if (firstRemoteCompletedDeferred) {
                  yield* Deferred.succeed(firstRemoteCompletedDeferred, undefined);
                }
              } else if (secondRemoteStartedDeferred) {
                yield* Deferred.succeed(secondRemoteStartedDeferred, undefined);
              }
              return baseRemoteStatus;
            }),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        }),
      ),
    );

    return Effect.gen(function* () {
      const retained = yield* Deferred.make<void>();
      const firstRemoteStarted = yield* Deferred.make<void>();
      const releaseFirstRemote = yield* Deferred.make<void>();
      const firstRemoteCompleted = yield* Deferred.make<void>();
      const secondRemoteStarted = yield* Deferred.make<void>();
      firstRemoteStartedDeferred = firstRemoteStarted;
      releaseFirstRemoteDeferred = releaseFirstRemote;
      firstRemoteCompletedDeferred = firstRemoteCompleted;
      secondRemoteStartedDeferred = secondRemoteStarted;
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const firstScope = yield* Scope.make();
      const secondScope = yield* Scope.make();
      const interval = Effect.succeed(Duration.seconds(30));
      yield* Stream.runDrain(
        broadcaster.streamStatus(
          { cwd: "/repo" },
          {
            automaticRemoteRefreshInterval: interval,
            afterRemotePollerRetained: Deferred.succeed(retained, undefined).pipe(
              Effect.andThen(Effect.never),
            ),
          },
        ),
      ).pipe(Effect.forkIn(firstScope));
      yield* Deferred.await(retained);
      yield* Deferred.await(firstRemoteStarted);
      assert.equal(state.remoteStatusCalls, 1);

      yield* Scope.close(firstScope, Exit.void);
      yield* Deferred.succeed(releaseFirstRemote, undefined);
      yield* Deferred.await(firstRemoteCompleted);
      yield* Stream.runDrain(
        broadcaster.streamStatus({ cwd: "/repo" }, { automaticRemoteRefreshInterval: interval }),
      ).pipe(Effect.forkIn(secondScope));
      yield* Deferred.await(secondRemoteStarted).pipe(Effect.timeout("1 second"));

      assert.equal(state.remoteInvalidationCalls, 2);
      assert.equal(state.remoteStatusCalls, 2);
      yield* Scope.close(secondScope, Exit.void);
    }).pipe(Effect.provide(testLayer));
  });

  it.effect(
    "stops an enabled remote poller without cancelling its shared in-flight refresh",
    () => {
      const state = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: baseRemoteStatus,
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
      };
      let releaseRemoteDeferred: Deferred.Deferred<void, never> | null = null;
      let remoteCompletedDeferred: Deferred.Deferred<void, never> | null = null;
      let remoteStartedDeferred: Deferred.Deferred<void, never> | null = null;
      const testLayer = VcsStatusBroadcaster.layer.pipe(
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: () =>
              Effect.sync(() => {
                state.localStatusCalls += 1;
                return state.currentLocalStatus;
              }),
            remoteStatus: () =>
              Effect.gen(function* () {
                state.remoteStatusCalls += 1;
                if (remoteStartedDeferred) {
                  yield* Deferred.succeed(remoteStartedDeferred, undefined).pipe(Effect.ignore);
                }
                if (releaseRemoteDeferred) {
                  yield* Deferred.await(releaseRemoteDeferred);
                }
                if (remoteCompletedDeferred) {
                  yield* Deferred.succeed(remoteCompletedDeferred, undefined).pipe(Effect.ignore);
                }
                return state.currentRemoteStatus;
              }),
            invalidateLocalStatus: () =>
              Effect.sync(() => {
                state.localInvalidationCalls += 1;
              }),
            invalidateRemoteStatus: () =>
              Effect.sync(() => {
                state.remoteInvalidationCalls += 1;
              }),
          } satisfies Partial<GitWorkflowService.GitWorkflowServiceShape>),
        ),
      );

      return Effect.gen(function* () {
        const releaseRemote = yield* Deferred.make<void>();
        const remoteCompleted = yield* Deferred.make<void>();
        const remoteStarted = yield* Deferred.make<void>();
        releaseRemoteDeferred = releaseRemote;
        remoteCompletedDeferred = remoteCompleted;
        remoteStartedDeferred = remoteStarted;

        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const firstSnapshot = yield* Deferred.make<VcsStatusStreamEvent>();
        const secondSnapshot = yield* Deferred.make<VcsStatusStreamEvent>();
        const firstScope = yield* Scope.make();
        const secondScope = yield* Scope.make();
        const options = {
          automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(30)),
        };
        yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }, options), (event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(firstSnapshot, event).pipe(Effect.ignore)
            : Effect.void,
        ).pipe(Effect.forkIn(firstScope));
        yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }, options), (event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(secondSnapshot, event).pipe(Effect.ignore)
            : Effect.void,
        ).pipe(Effect.forkIn(secondScope));

        yield* Deferred.await(firstSnapshot);
        yield* Deferred.await(secondSnapshot);
        yield* Deferred.await(remoteStarted);

        assert.equal(state.remoteStatusCalls, 1);

        yield* Scope.close(firstScope, Exit.void);
        assert.isTrue(Option.isNone(yield* Deferred.poll(releaseRemote)));

        yield* Scope.close(secondScope, Exit.void);
        assert.isTrue(Option.isNone(yield* Deferred.poll(releaseRemote)));

        yield* Deferred.succeed(releaseRemote, undefined);
        yield* Deferred.await(remoteCompleted);

        assert.equal(state.remoteStatusCalls, 1);
      }).pipe(Effect.provide(testLayer));
    },
  );
  it.effect("streams the summary view from the ref summary without git status or a fetch", () =>
    Effect.gen(function* () {
      let summary: VcsRefSummary = {
        isRepo: true,
        refName: "feature/badge",
        isDefaultRef: false,
        hasPrimaryRemote: true,
        hasUpstream: true,
        sourceControlProvider: baseLocalStatus.sourceControlProvider ?? null,
        pr: null,
      };
      const calls = { summary: 0, local: 0, remote: 0, fetch: 0 };
      const testLayer = VcsStatusBroadcaster.layer.pipe(
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            refSummary: () =>
              Effect.sync(() => {
                calls.summary += 1;
                return summary;
              }),
            localStatus: () =>
              Effect.sync(() => {
                calls.local += 1;
                return baseLocalStatus;
              }),
            remoteStatus: () =>
              Effect.sync(() => {
                calls.remote += 1;
                return baseRemoteStatus;
              }),
            refreshRemoteTrackingRefs: () =>
              Effect.sync(() => {
                calls.fetch += 1;
                return false;
              }),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const first = yield* Deferred.make<VcsStatusStreamEvent>();
        const updated = yield* Deferred.make<VcsStatusStreamEvent>();
        yield* broadcaster.streamStatus({ cwd: "/repo", view: "summary" }).pipe(
          Stream.runForEach((event) =>
            event._tag === "snapshot" && event.remote?.pr
              ? Deferred.succeed(updated, event)
              : Deferred.succeed(first, event),
          ),
          Effect.forkScoped,
        );

        assert.deepStrictEqual(
          yield* Deferred.await(first),
          VcsStatusBroadcaster.refSummaryToStatusEvent(summary),
        );
        assert.deepStrictEqual(calls, { summary: 1, local: 0, remote: 0, fetch: 0 });

        // A refresh of the folder (after a git action) re-reads the summary.
        summary = {
          ...summary,
          pr: {
            number: 7,
            title: "Badge",
            url: "https://github.com/acme/repo/pull/7",
            baseRef: "main",
            headRef: "feature/badge",
            state: "open",
          },
        };
        yield* broadcaster.refreshLocalStatus("/repo");
        // Let the stream see the publication, then pass its debounce window.
        for (let step = 0; step < 20 && !(yield* Deferred.isDone(updated)); step += 1) {
          yield* Effect.yieldNow;
          yield* TestClock.adjust(Duration.millis(100));
        }
        const event = yield* Deferred.await(updated);
        assert.strictEqual(event._tag === "snapshot" ? event.remote?.pr?.number : null, 7);
        assert.strictEqual(calls.remote, 0);
        assert.strictEqual(calls.fetch, 0);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("shares one summary source per folder across streams and keeps it briefly", () =>
    Effect.gen(function* () {
      const summary: VcsRefSummary = {
        isRepo: true,
        refName: "feature/badge",
        isDefaultRef: false,
        hasPrimaryRemote: true,
        hasUpstream: true,
        sourceControlProvider: baseLocalStatus.sourceControlProvider ?? null,
        pr: null,
      };
      const calls = { summary: 0 };
      const testLayer = VcsStatusBroadcaster.layer.pipe(
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            refSummary: () =>
              Effect.sync(() => {
                calls.summary += 1;
                return summary;
              }),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const settle = Effect.gen(function* () {
          for (let step = 0; step < 10; step += 1) yield* Effect.yieldNow;
        });
        /** A row's summary stream (polling every 30 s, as the setting asks), open until closed. */
        const openRow = Effect.gen(function* () {
          const scope = yield* Scope.make();
          const first = yield* Deferred.make<void>();
          yield* broadcaster
            .streamStatus({
              cwd: "/repo",
              view: "summary",
              automaticRemoteRefreshIntervalMs: 30_000,
            })
            .pipe(
              Stream.runForEach(() => Deferred.succeed(first, undefined)),
              Effect.forkIn(scope),
            );
          yield* Deferred.await(first);
          return scope;
        });

        // Three rows (two clients, two threads of one checkout) of one folder: one read.
        const rows = [yield* openRow, yield* openRow, yield* openRow];
        assert.strictEqual(calls.summary, 1);

        // The slow poll (at least a minute) reads once for all of them, not once per row.
        yield* TestClock.adjust(Duration.seconds(61));
        yield* settle;
        assert.strictEqual(calls.summary, 2);

        // Rows scrolled away and back within the linger find the source running.
        for (const scope of rows) yield* Scope.close(scope, Exit.void);
        yield* TestClock.adjust(Duration.seconds(10));
        const back = yield* openRow;
        assert.strictEqual(calls.summary, 2);
        yield* Scope.close(back, Exit.void);

        // Past the linger nothing polls the folder any more.
        yield* TestClock.adjust(Duration.seconds(31));
        yield* settle;
        yield* TestClock.adjust(Duration.minutes(5));
        yield* settle;
        assert.strictEqual(calls.summary, 2);
        const later = yield* openRow;
        assert.strictEqual(calls.summary, 3);

        yield* Scope.close(later, Exit.void);

        // Without polling, a stream joining a source whose summary is older than a minute
        // reads it again; a recent one answers at once.
        const quietRow = Effect.gen(function* () {
          const scope = yield* Scope.make();
          const first = yield* Deferred.make<void>();
          yield* broadcaster.streamStatus({ cwd: "/quiet", view: "summary" }).pipe(
            Stream.runForEach(() => Deferred.succeed(first, undefined)),
            Effect.forkIn(scope),
          );
          yield* Deferred.await(first);
          return scope;
        });
        const quiet = yield* quietRow;
        assert.strictEqual(calls.summary, 4);
        yield* TestClock.adjust(Duration.seconds(30));
        const recent = yield* quietRow;
        assert.strictEqual(calls.summary, 4);
        yield* TestClock.adjust(Duration.seconds(31));
        const stale = yield* quietRow;
        assert.strictEqual(calls.summary, 5);
        for (const scope of [quiet, recent, stale]) yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("delivers a folder's own events however busy other folders are", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const quietEvents: VcsStatusStreamEvent[] = [];
      const quietReady = yield* Deferred.make<void>();
      const quietChanged = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd: "/quiet" }).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => quietEvents.push(event)).pipe(
            Effect.andThen(
              event._tag === "remoteUpdated"
                ? Deferred.succeed(quietReady, undefined)
                : event._tag === "snapshot" && event.local.refName === "quiet/changed"
                  ? Deferred.succeed(quietChanged, undefined)
                  : Effect.void,
            ),
          ),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(quietReady);
      const before = quietEvents.length;

      // A burst far past any shared buffer, on another folder.
      for (let index = 0; index < 100; index += 1) {
        state.currentLocalStatus = { ...baseLocalStatus, refName: `busy/${index}` };
        yield* broadcaster.refreshLocalStatus("/busy");
      }
      assert.strictEqual(quietEvents.length, before);

      state.currentLocalStatus = { ...baseLocalStatus, refName: "quiet/changed" };
      yield* broadcaster.refreshLocalStatus("/quiet");
      yield* Deferred.await(quietChanged);
      assert.isTrue(
        quietEvents.every(
          (event) => event._tag !== "snapshot" || !event.local.refName?.startsWith("busy/"),
        ),
      );
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect(
    "fetches in the background after the first remote status and publishes moved refs",
    () =>
      Effect.gen(function* () {
        let remote: VcsStatusRemoteResult = baseRemoteStatus;
        const fetchStarted = yield* Deferred.make<void>();
        const releaseFetch = yield* Deferred.make<void>();
        const testLayer = VcsStatusBroadcaster.layer.pipe(
          Layer.provide(
            Layer.mock(GitWorkflowService.GitWorkflowService)({
              localStatus: () => Effect.succeed(baseLocalStatus),
              remoteStatus: () => Effect.sync(() => remote),
              refreshRemoteTrackingRefs: () =>
                Effect.gen(function* () {
                  yield* Deferred.succeed(fetchStarted, undefined);
                  yield* Deferred.await(releaseFetch);
                  remote = { ...baseRemoteStatus, behindCount: 3 };
                  return true;
                }),
              invalidateLocalStatus: () => Effect.void,
              invalidateRemoteStatus: () => Effect.void,
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const events: VcsStatusStreamEvent[] = [];
          const behind = yield* Deferred.make<void>();
          yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => events.push(event)).pipe(
                Effect.andThen(
                  (event._tag === "remoteUpdated" || event._tag === "snapshot") &&
                    event.remote?.behindCount === 3
                    ? Deferred.succeed(behind, undefined)
                    : Effect.void,
                ),
              ),
            ),
            Effect.forkScoped,
          );

          // The first remote status does not wait for the network.
          yield* Deferred.await(fetchStarted);
          yield* Effect.yieldNow;
          assert.deepStrictEqual(events.slice(0, 2), [
            { _tag: "snapshot", local: baseLocalStatus, remote: null },
            { _tag: "remoteUpdated", remote: baseRemoteStatus },
          ]);

          yield* Deferred.succeed(releaseFetch, undefined);
          yield* Deferred.await(behind);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  /** A workflow whose fetch (either way it is asked for) waits for `releaseFetch`. */
  const makeBlockedFetchLayer = (input: {
    readonly fetchStarted: Deferred.Deferred<void>;
    readonly releaseFetch: Deferred.Deferred<void>;
    readonly remote: () => VcsStatusRemoteResult;
    readonly afterFetch?: () => void;
    readonly fetchExit?: Deferred.Deferred<Exit.Exit<boolean>>;
  }) => {
    const fetch = Effect.gen(function* () {
      yield* Deferred.succeed(input.fetchStarted, undefined);
      yield* Deferred.await(input.releaseFetch);
      input.afterFetch?.();
      return true;
    }).pipe(
      Effect.onExit((exit) =>
        input.fetchExit ? Deferred.succeed(input.fetchExit, exit) : Effect.void,
      ),
    );
    return VcsStatusBroadcaster.layer.pipe(
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          remoteStatus: (_input, options) =>
            options?.fetch === true
              ? fetch.pipe(Effect.map(input.remote))
              : Effect.sync(input.remote),
          refreshRemoteTrackingRefs: () => fetch,
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: () => Effect.void,
        }),
      ),
    );
  };

  it.effect("serves a polled stream's first remote status before the poller's fetch", () =>
    Effect.gen(function* () {
      let remote: VcsStatusRemoteResult = baseRemoteStatus;
      const fetchStarted = yield* Deferred.make<void>();
      const releaseFetch = yield* Deferred.make<void>();
      const testLayer = makeBlockedFetchLayer({
        fetchStarted,
        releaseFetch,
        remote: () => remote,
        afterFetch: () => {
          remote = { ...baseRemoteStatus, behindCount: 3 };
        },
      });

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const firstRemote = yield* Deferred.make<void>();
        const behind = yield* Deferred.make<void>();
        yield* broadcaster
          .streamStatus(
            { cwd: "/repo" },
            { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(60)) },
          )
          .pipe(
            Stream.runForEach((event) => {
              const eventRemote = event._tag === "localUpdated" ? null : event.remote;
              if (eventRemote?.behindCount === 0) return Deferred.succeed(firstRemote, undefined);
              if (eventRemote?.behindCount === 3) return Deferred.succeed(behind, undefined);
              return Effect.void;
            }),
            Effect.forkScoped,
          );

        yield* Deferred.await(fetchStarted);
        // The poller is still fetching; the stream already has its remote status.
        yield* Deferred.await(firstRemote);
        assert.isTrue(Option.isNone(yield* Deferred.poll(releaseFetch)));

        yield* Deferred.succeed(releaseFetch, undefined);
        yield* Deferred.await(behind);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("lets a released poller's in-flight fetch finish instead of interrupting it", () =>
    Effect.gen(function* () {
      const fetchStarted = yield* Deferred.make<void>();
      const releaseFetch = yield* Deferred.make<void>();
      const fetchExit = yield* Deferred.make<Exit.Exit<boolean>>();
      const testLayer = makeBlockedFetchLayer({
        fetchStarted,
        releaseFetch,
        fetchExit,
        remote: () => baseRemoteStatus,
      });

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const stream = yield* broadcaster
          .streamStatus(
            { cwd: "/repo" },
            { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(60)) },
          )
          .pipe(Stream.runDrain, Effect.forkChild);

        yield* Deferred.await(fetchStarted);
        // The last stream ends mid-fetch, which releases (interrupts) the poller.
        yield* Fiber.interrupt(stream);
        assert.isTrue(Option.isNone(yield* Deferred.poll(fetchExit)));

        // A killed `git fetch` can leave ref lockfiles behind: it must finish.
        yield* Deferred.succeed(releaseFetch, undefined);
        const exit = yield* Deferred.await(fetchExit);
        assert.isTrue(Exit.isSuccess(exit));
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("serves a stale remote status at once to a stream joining a retained poller", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus as VcsStatusRemoteResult | null,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const pollInterval = { automaticRemoteRefreshInterval: Effect.succeed(Duration.seconds(60)) };
      const hydrated = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd: "/repo" }, pollInterval).pipe(
        Stream.runForEach((event) =>
          event._tag !== "localUpdated" && event.remote !== null
            ? Deferred.succeed(hydrated, undefined)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(hydrated);

      // The cached remote status goes stale well before the poller's next tick.
      yield* TestClock.adjust(Duration.seconds(31));
      const remoteCallsBefore = state.remoteStatusCalls;
      state.currentRemoteStatus = { ...baseRemoteStatus, behindCount: 4 };

      const events = yield* broadcaster
        .streamStatus({ cwd: "/repo" }, pollInterval)
        .pipe(Stream.take(2), Stream.runCollect);
      assert.deepStrictEqual(Array.from(events), [
        { _tag: "snapshot", local: baseLocalStatus, remote: null },
        { _tag: "remoteUpdated", remote: state.currentRemoteStatus },
      ]);
      assert.equal(state.remoteStatusCalls, remoteCallsBefore + 1);
    }).pipe(Effect.provide(makeTestLayer(state)));
  });

  it.effect("loads remote status for a new stream while a refresh is fetching", () =>
    Effect.gen(function* () {
      const fetchStarted = yield* Deferred.make<void>();
      const releaseFetch = yield* Deferred.make<void>();
      const testLayer = makeBlockedFetchLayer({
        fetchStarted,
        releaseFetch,
        remote: () => baseRemoteStatus,
      });

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const refresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Deferred.await(fetchStarted);

        const events = yield* broadcaster
          .streamStatus({ cwd: "/repo" })
          .pipe(Stream.take(2), Stream.runCollect);
        assert.deepStrictEqual(Array.from(events), [
          { _tag: "snapshot", local: baseLocalStatus, remote: null },
          { _tag: "remoteUpdated", remote: baseRemoteStatus },
        ]);
        assert.isTrue(Option.isNone(yield* Deferred.poll(releaseFetch)));

        yield* Deferred.succeed(releaseFetch, undefined);
        assert.deepStrictEqual(yield* Fiber.join(refresh), baseStatus);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("starts no further background fetch for a stream served from a fresh remote", () =>
    Effect.gen(function* () {
      const calls = { remote: 0, fetch: 0 };
      const testLayer = VcsStatusBroadcaster.layer.pipe(
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: () => Effect.succeed(baseLocalStatus),
            remoteStatus: () =>
              Effect.sync(() => {
                calls.remote += 1;
                return baseRemoteStatus;
              }),
            refreshRemoteTrackingRefs: () =>
              Effect.sync(() => {
                calls.fetch += 1;
                return false;
              }),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const firstRemote = yield* Deferred.make<void>();
        yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
          Stream.runForEach((event) =>
            event._tag === "remoteUpdated" ? Deferred.succeed(firstRemote, undefined) : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(firstRemote);
        for (let step = 0; step < 10 && calls.fetch === 0; step += 1) yield* Effect.yieldNow;
        assert.deepStrictEqual(calls, { remote: 1, fetch: 1 });

        // Thread switches re-subscribe within the cache window: no spawns, no network.
        const second = yield* broadcaster
          .streamStatus({ cwd: "/repo" })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.strictEqual(second.length, 1);
        for (let step = 0; step < 10; step += 1) yield* Effect.yieldNow;
        assert.deepStrictEqual(calls, { remote: 1, fetch: 1 });
      }).pipe(Effect.provide(testLayer));
    }),
  );
});
