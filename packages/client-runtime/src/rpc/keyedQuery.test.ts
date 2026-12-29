import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@ryco/contracts";
import type { AppLifecycleEvent, AppLifecycleService } from "../platform/index.ts";

import {
  clearAccountScopedKeyedQueries,
  clearKeyedQueriesForEnvironment,
  createKeyedQueryRegistry,
  createRetainedKeyTracker,
  defineKeyedQueryByInput,
  defineKeyedQueryByKey,
  KEY_SEP,
  type KeyedQueryEnabledInput,
  type KeyedQueryRegistryConfig,
} from "./keyedQuery.ts";

interface State {
  readonly data: string | null;
  readonly fetching: boolean;
  readonly error: Error | null;
}

const initialState: State = { data: null, fetching: false, error: null };
const environmentId = EnvironmentId.make("environment-keyed-query-test");

function makeRegistry(input?: {
  readonly gcTime?: number;
  readonly maxEntries?: number;
  readonly lifecycle?: AppLifecycleService;
  readonly admission?: KeyedQueryRegistryConfig<State>["admission"];
}) {
  return createKeyedQueryRegistry<State>({
    labelPrefix: "keyed-query-test",
    initialState,
    gcTime: input?.gcTime ?? 20,
    maxEntries: input?.maxEntries ?? 16,
    ...(input?.lifecycle ? { lifecycle: input.lifecycle } : {}),
    ...(input?.admission ? { admission: input.admission } : {}),
    buildFetchingState: (current) => ({ ...current, fetching: true, error: null }),
    buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
    buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
    isErrorState: (state) => state.error !== null,
  });
}

function createLifecycleHarness() {
  let foreground = true;
  let online = true;
  const listeners = new Set<(event: AppLifecycleEvent) => void>();
  const lifecycle: AppLifecycleService = {
    isForeground: () => foreground,
    isOnline: () => online,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    lifecycle,
    emit(event: AppLifecycleEvent) {
      if (event === "background") foreground = false;
      if (event === "foreground" || event === "resume") foreground = true;
      if (event === "offline") online = false;
      if (event === "online") online = true;
      for (const listener of listeners) listener(event);
    },
    listenerCount: () => listeners.size,
  };
}

function makeBinding(
  registry: ReturnType<typeof makeRegistry>,
  run: (key: string) => Promise<string>,
  staleTime = 60_000,
) {
  return defineKeyedQueryByInput(
    registry,
    {
      label: "family",
      staleTime,
      isEnabled: (_input: { readonly key: string }) => true,
      buildKey: (input: { readonly key: string }) => `${environmentId}\u0000${input.key}`,
      resolveEnvironmentId: () => environmentId,
      createControllerFields: () => ({}),
      run: (input) => run(input.key),
    },
    (controller) => !controller.hasData,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("keyed query enabled guard", () => {
  interface NullableInput {
    readonly environmentId: EnvironmentId | null;
    readonly path: string | null;
  }
  type EnabledInput = KeyedQueryEnabledInput<NullableInput, "environmentId" | "path">;

  function defineGuarded(registry: ReturnType<typeof makeRegistry>) {
    const seen: Array<{ readonly environmentId: EnvironmentId; readonly path: string }> = [];
    const definition = {
      label: "guarded",
      staleTime: 60_000,
      isEnabled: (input: NullableInput): input is EnabledInput =>
        input.environmentId !== null && input.path !== null,
      buildKey: (input: EnabledInput) => `${input.environmentId}${KEY_SEP}${input.path}`,
      resolveEnvironmentId: (input: EnabledInput) => input.environmentId,
      createControllerFields: (input: EnabledInput) => ({ path: input.path }),
      run: (input: EnabledInput) => {
        // The guard's narrowing reaches `run`: no casts for the fields it checked.
        seen.push({ environmentId: input.environmentId, path: input.path });
        return Promise.resolve(input.path);
      },
    };
    return {
      seen,
      byInput: defineKeyedQueryByInput(registry, definition, (controller) => !controller.hasData),
      byKey: defineKeyedQueryByKey(
        registry,
        { ...definition, label: "guarded-by-key" },
        (controller) => !controller.hasData,
      ),
    };
  }

  it("never keys, watches or runs an input the guard rejects", async () => {
    const registry = makeRegistry();
    const { seen, byInput, byKey } = defineGuarded(registry);
    const disabled = { environmentId, path: null };

    expect(byInput.targetKey(disabled)).toBeNull();
    expect(byKey.keyOf(disabled)).toBeNull();
    byInput.watch(disabled)();
    byKey.watch(disabled)();
    await Promise.resolve();

    expect(seen).toEqual([]);
    expect(registry.controllers.size).toBe(0);
  });

  it("hands the narrowed input to every callback once the guard passes", async () => {
    const registry = makeRegistry();
    const { seen, byInput, byKey } = defineGuarded(registry);
    const enabled = { environmentId, path: "README.md" };

    const releaseByInput = byInput.watch(enabled);
    const releaseByKey = byKey.watch(enabled);
    await vi.waitFor(() => expect(seen).toHaveLength(2));

    const key = byInput.targetKey(enabled);
    expect(key).toBe(`guarded${KEY_SEP}${environmentId}${KEY_SEP}README.md`);
    expect(registry.controllers.get(key as string)?.path).toBe("README.md");
    expect(registry.controllers.get(key as string)?.environmentId).toBe(environmentId);
    expect(seen).toEqual([
      { environmentId, path: "README.md" },
      { environmentId, path: "README.md" },
    ]);
    releaseByInput();
    releaseByKey();
  });
});

describe("keyed query retention", () => {
  it("evicts released entries after gcTime and releases their payload", async () => {
    vi.useFakeTimers();
    const registry = makeRegistry();
    const binding = makeBinding(registry, (key) => Promise.resolve(`value:${key}`));
    const input = { key: "one" };
    const compositeKey = binding.targetKey(input) as string;

    const release = binding.watch(input);
    await vi.runAllTicks();
    await registry.controllers.get(compositeKey)?.inFlightPromise;
    expect(binding.snapshotFor(input).data).toBe("value:one");

    release();
    await vi.advanceTimersByTimeAsync(21);
    expect(registry.controllers.has(compositeKey)).toBe(false);
    expect(binding.snapshotFor(input)).toEqual(initialState);
  });

  it("pins active and in-flight entries until they become safely evictable", async () => {
    vi.useFakeTimers();
    let resolveRun: ((value: string) => void) | undefined;
    const registry = makeRegistry();
    const binding = makeBinding(
      registry,
      () =>
        new Promise<string>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const input = { key: "pending" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);

    await vi.advanceTimersByTimeAsync(100);
    expect(registry.evict(compositeKey)).toBe(false);
    release();
    expect(registry.evict(compositeKey)).toBe(false);

    resolveRun?.("done");
    await registry.controllers.get(compositeKey)?.inFlightPromise;
    await vi.advanceTimersByTimeAsync(21);
    expect(registry.controllers.has(compositeKey)).toBe(false);
  });

  it("uses indexed environment and family lookups", () => {
    const registry = makeRegistry();
    const binding = makeBinding(registry, (key) => Promise.resolve(key));
    const releaseOne = binding.watch({ key: "one" });
    const releaseTwo = binding.watch({ key: "two" });

    expect(registry.controllerKeys({ environmentId }).size).toBe(2);
    expect(registry.controllerKeys({ family: "family" }).size).toBe(2);
    registry.clearEnvironment(environmentId);
    expect(registry.controllerKeys({ environmentId }).size).toBe(0);

    releaseOne();
    releaseTwo();
  });

  it("evicts least-recent idle entries before active entries at capacity", async () => {
    vi.useFakeTimers();
    const registry = makeRegistry({ gcTime: 60_000, maxEntries: 2 });
    const binding = makeBinding(registry, (key) => Promise.resolve(key));
    const releaseOne = binding.watch({ key: "one" });
    await registry.controllers.get(binding.targetKey({ key: "one" }) as string)?.inFlightPromise;
    releaseOne();

    const releaseTwo = binding.watch({ key: "two" });
    const releaseThree = binding.watch({ key: "three" });
    expect(registry.controllers.has(binding.targetKey({ key: "one" }) as string)).toBe(false);
    expect(registry.controllers.has(binding.targetKey({ key: "two" }) as string)).toBe(true);
    expect(registry.controllers.has(binding.targetKey({ key: "three" }) as string)).toBe(true);

    releaseTwo();
    releaseThree();
  });

  it.each(["by input", "by key"] as const)(
    "delivers to every watcher beyond the entry budget and returns to it on release (%s)",
    async (form) => {
      const registry = makeRegistry({ gcTime: 60_000, maxEntries: 16 });
      const definition = {
        label: "family",
        staleTime: 60_000,
        isEnabled: (_input: { readonly key: string }) => true,
        buildKey: (input: { readonly key: string }) => `${environmentId}${KEY_SEP}${input.key}`,
        resolveEnvironmentId: () => environmentId,
        createControllerFields: () => ({}),
        run: (input: { readonly key: string }) => Promise.resolve(input.key),
      };
      const needsRead = (controller: { readonly hasData: boolean }) => !controller.hasData;
      const watch =
        form === "by input"
          ? defineKeyedQueryByInput(registry, definition, needsRead).watch
          : defineKeyedQueryByKey(registry, definition, needsRead).watch;
      const stateOf = (key: string) =>
        registry.getQueryState(`family${KEY_SEP}${environmentId}${KEY_SEP}${key}`);
      const settle = () =>
        Promise.all([...registry.controllers.values()].map((entry) => entry.inFlightPromise));

      // An idle entry is the one to go, before any watched entry.
      const releaseIdle = watch({ key: "idle" });
      await settle();
      releaseIdle();

      const keys = Array.from({ length: 17 }, (_, index) => String(index + 1));
      const releases = keys.map((key) => watch({ key }));
      await settle();
      expect(stateOf("idle")).toEqual(initialState);
      for (const key of keys) expect(stateOf(key)).toMatchObject({ data: key, fetching: false });
      expect(registry.controllers.size).toBe(17);

      for (const release of releases) release();
      expect(registry.controllers.size).toBe(16);
      expect(registry.controllerKeys({ environmentId }).size).toBe(16);
      expect(registry.controllerKeys({ family: "family" }).size).toBe(16);
      registry.dispose();
    },
  );

  it("discards a watched entry with its timers, indexes and read in flight", async () => {
    vi.useFakeTimers();
    const registry = makeRegistry();
    const answers: Array<(value: string) => void> = [];
    const binding = makeBinding(registry, () => new Promise((resolve) => answers.push(resolve)));
    const input = { key: "one" };
    const compositeKey = binding.targetKey(input) as string;

    const releaseDiscarded = binding.watch(input);
    registry.discard(compositeKey);
    expect(registry.controllerKeys({ environmentId }).size).toBe(0);
    expect(registry.controllerKeys({ family: "family" }).size).toBe(0);

    const release = binding.watch(input);
    // The discarded entry's watcher and read must not touch its replacement.
    releaseDiscarded();
    answers[0]?.("old");
    await vi.advanceTimersByTimeAsync(100);
    expect(binding.snapshotFor(input)).toMatchObject({ data: null, fetching: true });
    answers[1]?.("new");
    await vi.advanceTimersByTimeAsync(100);
    expect(binding.snapshotFor(input)).toMatchObject({ data: "new", fetching: false });

    release();
    registry.discard(compositeKey);
    expect(vi.getTimerCount()).toBe(0);
    registry.dispose();
  });
});

describe("retained key tracker", () => {
  const otherEnvironmentId = EnvironmentId.make("environment-keyed-query-other");

  function makeTracker(limit: number) {
    const evicted: string[] = [];
    const tracker = createRetainedKeyTracker({
      limit,
      onEvict: (compositeKey) => evicted.push(compositeKey),
      environmentPrefix: (id) => `${id}${KEY_SEP}`,
    });
    return { tracker, evicted };
  }

  it("keeps released keys up to the limit and evicts the oldest beyond it", () => {
    const { tracker, evicted } = makeTracker(2);

    tracker.release("a");
    tracker.release("b");
    expect(evicted).toEqual([]);

    tracker.release("c");
    expect(evicted).toEqual(["a"]);
    tracker.release("d");
    expect(evicted).toEqual(["a", "b"]);
  });

  it("moves a re-released key to the back of the eviction order", () => {
    const { tracker, evicted } = makeTracker(2);

    tracker.release("a");
    tracker.release("b");
    tracker.release("a");
    tracker.release("c");

    expect(evicted).toEqual(["b"]);
  });

  it("never evicts a key that was retained again after its release", () => {
    const { tracker, evicted } = makeTracker(1);

    tracker.release("a");
    tracker.retain("a");
    tracker.release("b");
    tracker.release("c");

    expect(evicted).toEqual(["b"]);
  });

  it("forgets one environment's released keys without evicting them", () => {
    const { tracker, evicted } = makeTracker(2);
    const kept = `${otherEnvironmentId}${KEY_SEP}kept`;

    tracker.release(`${environmentId}${KEY_SEP}one`);
    tracker.release(kept);
    tracker.forgetEnvironment(environmentId);
    expect(evicted).toEqual([]);

    // The forgotten key no longer counts toward the limit.
    tracker.release(`${otherEnvironmentId}${KEY_SEP}second`);
    tracker.release(`${otherEnvironmentId}${KEY_SEP}third`);
    expect(evicted).toEqual([kept]);
  });

  it("drops every released key on clear", () => {
    const { tracker, evicted } = makeTracker(1);

    tracker.release("a");
    tracker.clear();
    tracker.release("b");

    expect(evicted).toEqual([]);
  });
});

describe("keyed query reconnect refresh", () => {
  it("retries an active failed query once across duplicate refresh requests", async () => {
    const registry = makeRegistry();
    const run = vi
      .fn<(key: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("ready");
    const binding = makeBinding(registry, run);
    const input = { key: "failed" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);
    await registry.controllers.get(compositeKey)?.inFlightPromise;

    expect(binding.snapshotFor(input).error?.message).toBe("offline");
    await Promise.all([
      registry.refreshActiveEnvironment(environmentId),
      registry.refreshActiveEnvironment(environmentId),
    ]);

    expect(run).toHaveBeenCalledTimes(2);
    expect(binding.snapshotFor(input)).toEqual({ data: "ready", fetching: false, error: null });
    release();
    registry.dispose();
  });

  it("fences a late result from the superseded transport generation", async () => {
    const registry = makeRegistry();
    const resolvers: Array<(value: string) => void> = [];
    const binding = makeBinding(
      registry,
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const input = { key: "generation" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);
    const stale = registry.controllers.get(compositeKey)?.inFlightPromise;

    registry.fenceActiveEnvironment(environmentId);
    const current = registry.refreshActiveEnvironment(environmentId);
    expect(resolvers).toHaveLength(2);
    resolvers[1]?.("current");
    await current;
    resolvers[0]?.("stale");
    await stale;

    expect(binding.snapshotFor(input).data).toBe("current");
    release();
    registry.dispose();
  });

  async function settle(registry: ReturnType<typeof makeRegistry>, compositeKey: string) {
    await registry.controllers.get(compositeKey)?.inFlightPromise;
  }

  it("restores a fresh mounted query's poll after a reconnect without reading it twice", async () => {
    vi.useFakeTimers();
    const registry = makeRegistry();
    let finishNextRead!: (value: string) => void;
    const nextRead = new Promise<string>((resolve) => {
      finishNextRead = resolve;
    });
    const run = vi
      .fn<(key: string) => Promise<string>>()
      .mockResolvedValueOnce("before")
      .mockReturnValueOnce(nextRead)
      .mockResolvedValue("later");
    const binding = makeBinding(registry, run);
    const input = { key: "fresh-poll" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input, () => 10_000);
    await settle(registry, compositeKey);

    registry.fenceActiveEnvironment(environmentId);
    await registry.refreshActiveEnvironment(environmentId);
    expect(run).toHaveBeenCalledTimes(1);

    // Completing a duplicate refresh must not restart the restored timer.
    await vi.advanceTimersByTimeAsync(5_000);
    await registry.refreshActiveEnvironment(environmentId);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);

    // The next read is already running; let it rearm its own cadence.
    await registry.refreshActiveEnvironment(environmentId);
    expect(registry.controllers.get(compositeKey)?.pollTimer).toBeNull();
    finishNextRead("after");
    await settle(registry, compositeKey);
    expect(binding.snapshotFor(input).data).toBe("after");

    release();
    registry.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each(["background", "offline"] as const)(
    "restores a fresh query's cadence only when the %s lifecycle permits it",
    async (event) => {
      vi.useFakeTimers();
      const lifecycleHarness = createLifecycleHarness();
      const registry = makeRegistry({ lifecycle: lifecycleHarness.lifecycle });
      const run = vi.fn(() => Promise.resolve("sample"));
      const binding = makeBinding(registry, run);
      const input = { key: "paused-fresh-poll" };
      const compositeKey = binding.targetKey(input) as string;
      const release = binding.watch(input, {
        resolveIntervalMs: () => 10_000,
        shouldRefreshOnLifecycle: ({ hasData, lastFetchedAt, staleTime }) =>
          !hasData || Date.now() - lastFetchedAt >= staleTime,
      });
      await settle(registry, compositeKey);

      registry.fenceActiveEnvironment(environmentId);
      lifecycleHarness.emit(event);
      await registry.refreshActiveEnvironment(environmentId);
      expect(registry.controllers.get(compositeKey)?.pollTimer).toBeNull();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(run).toHaveBeenCalledTimes(1);

      lifecycleHarness.emit(event === "background" ? "foreground" : "online");
      await vi.advanceTimersByTimeAsync(9_999);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
      release();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(run).toHaveBeenCalledTimes(2);
      registry.dispose();
      expect(lifecycleHarness.listenerCount()).toBe(0);
    },
  );

  it("does not re-run a read published after the environment's fence", async () => {
    const registry = makeRegistry();
    const run = vi.fn((key: string) => Promise.resolve(`value:${key}`));
    const binding = makeBinding(registry, run, 0);
    const input = { key: "current-epoch" };
    const compositeKey = binding.targetKey(input) as string;

    registry.fenceActiveEnvironment(environmentId);
    const release = binding.watch(input);
    await settle(registry, compositeKey);
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(1);
    expect(binding.snapshotFor(input).data).toBe("value:current-epoch");
    release();
    registry.dispose();
  });

  it("re-runs a read published before the fence", async () => {
    const registry = makeRegistry();
    const run = vi
      .fn<(key: string) => Promise<string>>()
      .mockResolvedValueOnce("before")
      .mockResolvedValue("after");
    const binding = makeBinding(registry, run, 0);
    const input = { key: "before-fence" };
    const compositeKey = binding.targetKey(input) as string;

    const release = binding.watch(input);
    await settle(registry, compositeKey);
    registry.fenceActiveEnvironment(environmentId);
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(2);
    expect(binding.snapshotFor(input).data).toBe("after");
    release();
    registry.dispose();
  });

  it("re-runs after a local write", async () => {
    const registry = makeRegistry();
    const run = vi.fn(() => Promise.resolve("server"));
    const binding = makeBinding(registry, run, 0);
    const input = { key: "local-write" };
    const compositeKey = binding.targetKey(input) as string;

    registry.fenceActiveEnvironment(environmentId);
    const release = binding.watch(input);
    await settle(registry, compositeKey);
    binding.updateData(input, () => "local");
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(2);
    expect(binding.snapshotFor(input).data).toBe("server");
    release();
    registry.dispose();
  });

  it("re-runs after an explicit refresh reset that did not complete", async () => {
    const registry = makeRegistry();
    const run = vi.fn(() => Promise.resolve("server"));
    const binding = makeBinding(registry, run, 0);
    const input = { key: "refresh-reset" };
    const compositeKey = binding.targetKey(input) as string;

    registry.fenceActiveEnvironment(environmentId);
    const release = binding.watch(input);
    await settle(registry, compositeKey);
    // What an explicit refresh or an admission change does before its own read.
    registry.controllers.get(compositeKey)!.lastFetchedAt = 0;
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(2);
    release();
    registry.dispose();
  });

  it("re-runs a read that failed in the current epoch", async () => {
    const registry = makeRegistry();
    const run = vi
      .fn<(key: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("ready");
    const binding = makeBinding(registry, run, 0);
    const input = { key: "failed-current-epoch" };
    const compositeKey = binding.targetKey(input) as string;

    registry.fenceActiveEnvironment(environmentId);
    const release = binding.watch(input);
    await settle(registry, compositeKey);
    expect(binding.snapshotFor(input).error?.message).toBe("offline");
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(2);
    expect(binding.snapshotFor(input)).toEqual({ data: "ready", fetching: false, error: null });
    release();
    registry.dispose();
  });

  it("re-runs a read whose later run in the current epoch failed", async () => {
    const registry = makeRegistry();
    const run = vi
      .fn<(key: string) => Promise<string>>()
      .mockResolvedValueOnce("first")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("ready");
    const binding = makeBinding(registry, run, 0);
    const input = { key: "later-failure" };
    const compositeKey = binding.targetKey(input) as string;

    registry.fenceActiveEnvironment(environmentId);
    const release = binding.watch(input);
    await settle(registry, compositeKey);
    // A poll that fails keeps the data it had and reports the error.
    await registry.runController(registry.controllers.get(compositeKey)!);
    expect(binding.snapshotFor(input)).toMatchObject({ data: "first" });
    expect(binding.snapshotFor(input).error?.message).toBe("offline");
    await registry.refreshActiveEnvironment(environmentId);

    expect(run).toHaveBeenCalledTimes(3);
    expect(binding.snapshotFor(input)).toEqual({ data: "ready", fetching: false, error: null });
    release();
    registry.dispose();
  });
});

describe("keyed query polling", () => {
  it("cancels the last pending poll once all live subscribers report settled work", async () => {
    vi.useFakeTimers();
    const run = vi.fn((key: string) => Promise.resolve(`value:${key}`));
    const registry = makeRegistry({ gcTime: 60_000 });
    const binding = makeBinding(registry, run);
    const input = { key: "checks" };
    let runsActive = true;
    let jobsActive = true;
    const releaseRuns = binding.watch(input, () => (runsActive ? 10_000 : false));
    const releaseJobs = binding.watch(input, () => (jobsActive ? 10_000 : false));
    await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    runsActive = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
    jobsActive = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(2);
    releaseRuns();
    releaseJobs();
    registry.dispose();
  });

  it("shares one timer at the fastest subscriber cadence and reschedules after release", async () => {
    vi.useFakeTimers();
    const run = vi.fn((key: string) => Promise.resolve(`value:${key}`));
    const registry = makeRegistry({ gcTime: 60_000 });
    const binding = makeBinding(registry, run);
    const input = { key: "shared" };

    const releaseSlow = binding.watch(input, () => 30_000);
    const releaseFast = binding.watch(input, () => 10_000);
    await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);

    releaseFast();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);

    releaseSlow();
  });

  it("pauses timers in the background and performs one eligible stale refresh on recovery", async () => {
    vi.useFakeTimers();
    const lifecycleHarness = createLifecycleHarness();
    const run = vi.fn((key: string) => Promise.resolve(`value:${key}`));
    const registry = makeRegistry({ gcTime: 60_000, lifecycle: lifecycleHarness.lifecycle });
    const binding = makeBinding(registry, run);
    const input = { key: "lifecycle" };

    const release = binding.watch(input, {
      resolveIntervalMs: () => 10_000,
      shouldRefreshOnLifecycle: ({ hasData, lastFetchedAt, staleTime }) =>
        !hasData || Date.now() - lastFetchedAt >= staleTime,
    });
    await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    expect(run).toHaveBeenCalledTimes(1);

    lifecycleHarness.emit("background");
    await vi.advanceTimersByTimeAsync(70_000);
    expect(run).toHaveBeenCalledTimes(1);

    lifecycleHarness.emit("foreground");
    await vi.runAllTicks();
    expect(run).toHaveBeenCalledTimes(2);

    lifecycleHarness.emit("offline");
    await vi.advanceTimersByTimeAsync(70_000);
    expect(run).toHaveBeenCalledTimes(2);
    lifecycleHarness.emit("online");
    await vi.runAllTicks();
    expect(run).toHaveBeenCalledTimes(3);

    release();
    registry.dispose();
    expect(lifecycleHarness.listenerCount()).toBe(0);
  });

  it("does not schedule or lifecycle-refresh a manual subscriber", async () => {
    vi.useFakeTimers();
    const lifecycleHarness = createLifecycleHarness();
    const run = vi.fn((key: string) => Promise.resolve(`value:${key}`));
    const registry = makeRegistry({ gcTime: 60_000, lifecycle: lifecycleHarness.lifecycle });
    const binding = makeBinding(registry, run);
    const input = { key: "manual" };

    const release = binding.watch(input, {
      resolveIntervalMs: () => false,
      shouldRefreshOnLifecycle: () => false,
    });
    await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    await vi.advanceTimersByTimeAsync(120_000);
    lifecycleHarness.emit("background");
    lifecycleHarness.emit("foreground");
    await vi.runAllTicks();

    expect(run).toHaveBeenCalledTimes(1);
    release();
    registry.dispose();
  });
});

describe("keyed query local writes", () => {
  function deferredRuns() {
    const resolvers: Array<(value: string) => void> = [];
    const run = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    return { run, resolvers };
  }

  it("keeps a local write when a read that started before it resolves late", async () => {
    const registry = makeRegistry();
    const { run, resolvers } = deferredRuns();
    const binding = makeBinding(registry, run);
    const input = { key: "optimistic" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);
    const staleRead = registry.controllers.get(compositeKey)?.inFlightPromise;

    binding.updateData(input, () => "optimistic");
    resolvers[0]?.("server-before-write");
    await staleRead;

    expect(binding.snapshotFor(input).data).toBe("optimistic");
    expect(registry.controllers.get(compositeKey)?.inFlightPromise).toBeNull();
    release();
    registry.dispose();
  });

  it("starts a fresh read for a refresh after a local write instead of joining the stale one", async () => {
    const registry = makeRegistry();
    const { run, resolvers } = deferredRuns();
    const binding = makeBinding(registry, run);
    const input = { key: "refresh-after-write" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);
    const staleRead = registry.controllers.get(compositeKey)?.inFlightPromise;

    binding.updateData(input, () => "optimistic");
    const fresh = binding.refreshAsync(input);
    expect(run).toHaveBeenCalledTimes(2);

    resolvers[1]?.("server-after-write");
    await fresh;
    resolvers[0]?.("server-before-write");
    await staleRead;

    expect(binding.snapshotFor(input).data).toBe("server-after-write");
    release();
    registry.dispose();
  });

  it("still dedupes concurrent reads when no local write intervened", async () => {
    const registry = makeRegistry();
    const { run, resolvers } = deferredRuns();
    const binding = makeBinding(registry, run);
    const input = { key: "dedupe" };
    const release = binding.watch(input);

    const first = binding.refreshAsync(input);
    const second = binding.refreshAsync(input);
    expect(run).toHaveBeenCalledTimes(1);
    resolvers[0]?.("value");
    await Promise.all([first, second]);

    expect(binding.snapshotFor(input).data).toBe("value");
    release();
    registry.dispose();
  });

  it("reports the superseded read's outcome so run bookkeeping stays balanced", async () => {
    const outcomes: Array<string> = [];
    let running = 0;
    const registry = createKeyedQueryRegistry<State>({
      labelPrefix: "keyed-query-bookkeeping-test",
      initialState,
      gcTime: 20,
      buildFetchingState: (current) => ({ ...current, fetching: true, error: null }),
      buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
      buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
      onRunStart: () => {
        running += 1;
      },
      onRunEnd: (_controller, outcome) => {
        running -= 1;
        outcomes.push(outcome);
      },
    });
    const { run, resolvers } = deferredRuns();
    const binding = makeBinding(registry, run);
    const input = { key: "bookkeeping" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);
    const staleRead = registry.controllers.get(compositeKey)?.inFlightPromise;

    binding.updateData(input, () => "optimistic");
    resolvers[0]?.("server-before-write");
    await staleRead;

    expect(outcomes).toEqual(["success"]);
    expect(running).toBe(0);
    expect(binding.snapshotFor(input).data).toBe("optimistic");
    release();
    registry.dispose();
  });
});

describe("keyed query retry after a failure", () => {
  it("reads a failed entry nothing polls again at its retry time, for subscribers that allow it", async () => {
    vi.useFakeTimers();
    const registry = createKeyedQueryRegistry<State>({
      labelPrefix: "keyed-query-retry-test",
      initialState,
      gcTime: 60_000,
      pollJitterRatio: 0,
      buildFetchingState: (current) => ({ ...current, fetching: true, error: null }),
      buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
      buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
      isErrorState: (state) => state.error !== null,
      onRunEnd: (controller, outcome) => {
        controller.failed = outcome === "error";
      },
      // The registry knows when a failure may be retried; here, after 5 s.
      retryFailedReadAfterMs: (controller) => (controller.failed === true ? 5_000 : null),
    });
    const failing = new Set(["allowed", "declined"]);
    const run = vi.fn((key: string) =>
      failing.has(key) ? Promise.reject(new Error(`failed ${key}`)) : Promise.resolve("rows"),
    );
    const binding = makeBinding(registry, run);
    const allowed = { key: "allowed" };
    const declined = { key: "declined" };
    const releases = [
      binding.watch(allowed, {
        resolveIntervalMs: () => false,
        allowsRetryAfterFailure: () => true,
      }),
      binding.watch(declined, {
        resolveIntervalMs: () => false,
        allowsRetryAfterFailure: () => false,
      }),
    ];
    for (const input of [allowed, declined]) {
      await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    }
    expect(run).toHaveBeenCalledTimes(2);
    failing.clear();

    await vi.advanceTimersByTimeAsync(4_999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    // Only the subscriber that allows it got the read, and it succeeded.
    expect(run).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenLastCalledWith("allowed");
    expect(binding.snapshotFor(allowed)).toMatchObject({ data: "rows", error: null });
    expect(binding.snapshotFor(declined).error).not.toBeNull();
    // A success leaves nothing to retry, and nothing polls.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(3);

    for (const release of releases) release();
    registry.dispose();
  });
});

describe("keyed query run outcome hook", () => {
  it("hands the failed read's error to onRunEnd, and nothing after a success", async () => {
    const ends: Array<{ outcome: string; error: Error | undefined }> = [];
    const registry = createKeyedQueryRegistry<State>({
      labelPrefix: "keyed-query-run-end-test",
      initialState,
      gcTime: 20,
      buildFetchingState: (current) => ({ ...current, fetching: true, error: null }),
      buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
      buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
      onRunEnd: (_controller, outcome, error) => {
        ends.push({ outcome, error });
      },
    });
    const paused = Object.assign(new Error("paused"), { reason: "rate-limited" });
    let fail = true;
    const binding = makeBinding(registry, async () => {
      if (fail) throw paused;
      return "rows";
    });
    const input = { key: "run-end" };
    const release = binding.watch(input);
    await registry.controllers.get(binding.targetKey(input) as string)?.inFlightPromise;
    fail = false;
    await binding.refreshAsync(input);
    // A non-Error rejection arrives as the Error the state holds.
    const rejectWith = makeBinding(registry, () => Promise.reject("offline"));
    const stringInput = { key: "run-end-string" };
    const releaseString = rejectWith.watch(stringInput);
    await registry.controllers.get(rejectWith.targetKey(stringInput) as string)?.inFlightPromise;

    expect(ends[0]).toEqual({ outcome: "error", error: paused });
    expect(ends[0]?.error).toBe(paused);
    expect(ends[1]).toEqual({ outcome: "success", error: undefined });
    expect(ends[2]?.outcome).toBe("error");
    expect(ends[2]?.error?.message).toBe("offline");
    expect(rejectWith.snapshotFor(stringInput).error).toBe(ends[2]?.error);
    release();
    releaseString();
    registry.dispose();
  });
});

describe("keyed query publish hook", () => {
  it("reports published reads only, never superseded or fenced ones", async () => {
    const published: Array<{ key: string; data: unknown }> = [];
    const registry = createKeyedQueryRegistry<State>({
      labelPrefix: "keyed-query-publish-test",
      initialState,
      gcTime: 20,
      buildFetchingState: (current) => ({ ...current, fetching: true, error: null }),
      buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
      buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
      onPublish: (controller, data) => {
        published.push({ key: controller.compositeKey, data });
      },
    });
    const resolvers: Array<(value: string) => void> = [];
    const binding = makeBinding(
      registry,
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const input = { key: "publish" };
    const compositeKey = binding.targetKey(input) as string;
    const release = binding.watch(input);

    // Superseded by a local write: not published, not reported.
    const superseded = registry.controllers.get(compositeKey)?.inFlightPromise;
    binding.updateData(input, () => "local");
    resolvers[0]?.("before-write");
    await superseded;
    expect(published).toEqual([]);

    // Fenced by a cancel: not reported either.
    binding.refresh(input);
    const controller = registry.controllers.get(compositeKey)!;
    const fenced = controller.inFlightPromise;
    registry.cancel(controller);
    resolvers[1]?.("fenced");
    await fenced;
    expect(published).toEqual([]);

    const fresh = binding.refreshAsync(input);
    resolvers[2]?.("fresh");
    await fresh;
    expect(published).toEqual([{ key: compositeKey, data: "fresh" }]);
    release();
    registry.dispose();
  });
});

describe("keyed query state tracking", () => {
  it("resets a key written again after a previous reset", () => {
    const registry = makeRegistry();
    const binding = makeBinding(registry, () => Promise.resolve("unused"));
    const input = { key: "rewritten" };

    binding.updateData(input, () => "first");
    registry.resetForTests();
    expect(binding.snapshotFor(input).data).toBeNull();

    binding.updateData(input, () => "second");
    registry.resetForTests();
    expect(binding.snapshotFor(input).data).toBeNull();
    registry.dispose();
  });
});

describe("keyed query read admission", () => {
  it("pauses watch, refresh and lifecycle reads, resumes mounted reads, and releases the authority listener", async () => {
    vi.useFakeTimers();
    const lifecycle = createLifecycleHarness();
    let key: string | null = null;
    let notify = () => {};
    const unsubscribe = vi.fn();
    const registry = makeRegistry({
      lifecycle: lifecycle.lifecycle,
      admission: {
        readState: () => ({ key, scope: "test-scope" }),
        subscribe: (listener) => {
          notify = listener;
          return unsubscribe;
        },
        buildPausedState: (current) => ({ ...current, fetching: false, error: null }),
      },
    });
    const run = vi.fn(async () => "fresh");
    const binding = makeBinding(registry, run);
    const input = { key: "admitted" };
    const release = binding.watch(input, () => 1_000);
    binding.refresh(input);
    lifecycle.emit("online");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).not.toHaveBeenCalled();
    key = "generation-1";
    notify();
    await registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
    expect(run).toHaveBeenCalledOnce();
    key = null;
    notify();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledOnce();
    expect(binding.snapshotFor(input)).toEqual({ data: "fresh", fetching: false, error: null });
    release();
    registry.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("clears data when retention authority changes even while reads remain paused", async () => {
    let key: string | null = "generation-1";
    let scope: string | null = "account-1";
    let notify = () => {};
    const registry = makeRegistry({
      admission: {
        readState: () => ({ key, scope }),
        subscribe: (listener) => {
          notify = listener;
          return () => {};
        },
        buildPausedState: (current, _controller, retainData) => ({
          data: retainData ? current.data : null,
          fetching: false,
          error: null,
        }),
      },
    });
    const run = vi.fn(async () => "private");
    const binding = makeBinding(registry, run);
    const input = { key: "retention" };
    const release = binding.watch(input);
    await registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
    key = null;
    notify();
    expect(binding.snapshotFor(input).data).toBe("private");
    scope = null;
    notify();
    expect(binding.snapshotFor(input).data).toBeNull();
    expect(run).toHaveBeenCalledOnce();
    release();
    registry.dispose();
  });

  it("processes an authority change before joining an old read when notification is delayed", async () => {
    let key: string | null = "generation-1";
    let notify = () => {};
    const registry = makeRegistry({
      admission: {
        readState: () => ({ key, scope: "test-scope" }),
        subscribe: (listener) => {
          notify = listener;
          return () => {};
        },
        buildPausedState: (current) => ({ ...current, fetching: false, error: null }),
      },
    });
    let finish = (_value: string) => {};
    const run = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue("new");
    const binding = makeBinding(registry, run);
    const input = { key: "delayed-notification" };
    const release = binding.watch(input);
    const old = registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
    key = "generation-2";
    await binding.refreshAsync(input);
    notify();
    finish("old");
    await old;
    expect(run).toHaveBeenCalledTimes(2);
    expect(binding.snapshotFor(input).data).toBe("new");
    key = null;
    await binding.refreshAsync(input);
    notify();
    expect(binding.snapshotFor(input)).toEqual({ data: "new", fetching: false, error: null });
    release();
    registry.dispose();
  });

  it("defers resumed non-polling reads until the browser is foreground and online", async () => {
    const lifecycle = createLifecycleHarness();
    let key: string | null = null;
    let notify = () => {};
    const registry = makeRegistry({
      lifecycle: lifecycle.lifecycle,
      admission: {
        readState: () => ({ key, scope: "test-scope" }),
        subscribe: (listener) => {
          notify = listener;
          return () => {};
        },
        buildPausedState: (current) => ({ ...current, fetching: false, error: null }),
      },
    });
    const run = vi.fn(async () => "fresh");
    const binding = makeBinding(registry, run);
    const input = { key: "background" };
    const release = binding.watch(input, { shouldRefreshOnLifecycle: () => false });
    lifecycle.emit("background");
    lifecycle.emit("offline");
    key = "generation-1";
    notify();
    lifecycle.emit("foreground");
    expect(run).not.toHaveBeenCalled();
    lifecycle.emit("online");
    await registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
    expect(run).toHaveBeenCalledOnce();
    release();
    registry.dispose();
  });

  it("collects an unwatched pending read after admission cancels it", async () => {
    vi.useFakeTimers();
    let key: string | null = "generation-1";
    let notify = () => {};
    const registry = makeRegistry({
      admission: {
        readState: () => ({ key, scope: "test-scope" }),
        subscribe: (listener) => {
          notify = listener;
          return () => {};
        },
        buildPausedState: (current) => ({ ...current, fetching: false, error: null }),
      },
    });
    let finish = (_value: string) => {};
    const binding = makeBinding(
      registry,
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const input = { key: "unwatched" };
    const release = binding.watch(input);
    release();
    key = null;
    notify();
    await vi.advanceTimersByTimeAsync(21);
    expect(registry.controllers.size).toBe(0);
    finish("old");
    await Promise.resolve();
    expect(binding.snapshotFor(input)).toEqual(initialState);
    registry.dispose();
  });

  it.each(["success", "failure"] as const)(
    "fences an old %s when the authority generation changes while still admitted",
    async (outcome) => {
      let key = "generation-1";
      let notify = () => {};
      const registry = makeRegistry({
        admission: {
          readState: () => ({ key, scope: "test-scope" }),
          subscribe: (listener) => {
            notify = listener;
            return () => {};
          },
          buildPausedState: (current) => ({ ...current, fetching: false, error: null }),
        },
      });
      let resolve = (_value: string) => {};
      let reject = (_error: Error) => {};
      const run = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<string>((accept, refuse) => {
              resolve = accept;
              reject = refuse;
            }),
        )
        .mockResolvedValue("new");
      const binding = makeBinding(registry, run);
      const input = { key: "generation" };
      const release = binding.watch(input);
      const old = registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
      key = "generation-2";
      notify();
      await registry.controllers.get(binding.targetKey(input)!)!.inFlightPromise;
      if (outcome === "success") resolve("old");
      else reject(new Error("old failure"));
      await old;
      expect(binding.snapshotFor(input)).toEqual({ data: "new", fetching: false, error: null });
      expect(run).toHaveBeenCalledTimes(2);
      release();
      registry.dispose();
    },
  );
});

describe("account-scoped registries", () => {
  function registry(accountScoped: boolean) {
    return createKeyedQueryRegistry<State>({
      labelPrefix: `account-scope-${accountScoped}`,
      initialState,
      accountScoped,
      buildFetchingState: (current) => ({ ...current, fetching: true }),
      buildSuccessState: (data) => ({ data: data as string, fetching: false, error: null }),
      buildErrorState: (current, error) => ({ ...current, fetching: false, error }),
    });
  }

  it("keep their reads when one environment is cleared and drop all of them at account teardown", async () => {
    const scoped = registry(true);
    const other = registry(false);
    const run = vi.fn(async () => "read");
    const definition = {
      label: "read",
      staleTime: 60_000,
      isEnabled: () => true,
      buildKey: () => "key",
      resolveEnvironmentId: () => environmentId,
      createControllerFields: () => ({}),
      run,
    };
    const scopedQuery = defineKeyedQueryByKey(scoped, definition, (c) => !c.hasData);
    const otherQuery = defineKeyedQueryByKey(other, definition, (c) => !c.hasData);
    const release = scopedQuery.watch(undefined);
    const releaseOther = otherQuery.watch(undefined);
    await scoped.controllers.get(scopedQuery.keyOf(undefined)!)?.inFlightPromise;
    await other.controllers.get(otherQuery.keyOf(undefined)!)?.inFlightPromise;
    // A state written without any read (a seed) is kept and dropped the same way.
    scoped.setQueryState(`seed${KEY_SEP}${environmentId}`, { ...initialState, data: "seed" });

    clearKeyedQueriesForEnvironment(environmentId);
    expect(scopedQuery.getSnapshot(scopedQuery.keyOf(undefined)).data).toBe("read");
    expect(scoped.getQueryState(`seed${KEY_SEP}${environmentId}`).data).toBe("seed");
    expect(otherQuery.getSnapshot(otherQuery.keyOf(undefined)).data).toBeNull();

    const rewatchOther = otherQuery.watch(undefined);
    await other.controllers.get(otherQuery.keyOf(undefined)!)?.inFlightPromise;
    clearAccountScopedKeyedQueries();
    expect(scoped.controllers.size).toBe(0);
    expect(scopedQuery.getSnapshot(scopedQuery.keyOf(undefined)).data).toBeNull();
    expect(scoped.getQueryState(`seed${KEY_SEP}${environmentId}`).data).toBeNull();
    // Registries that are not account-scoped are left to their own clearing.
    expect(otherQuery.getSnapshot(otherQuery.keyOf(undefined)).data).toBe("read");

    rewatchOther();
    release();
    releaseOther();
    scoped.dispose();
    other.dispose();
  });
});
