import type { EnvironmentId } from "@ryco/contracts";
import { KEY_SEP } from "@ryco/client-runtime/rpc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMobileQueryCache } from "./mobileQueryCache";
import {
  resetSavedQueryStoreForTests,
  setSavedQueryStore,
  type SavedQueryCodec,
} from "@ryco/mobile-core/persistence/savedQueries";
import { createMemorySavedQueryStore } from "./savedQueries.testSupport";

const ENV = "env-1" as EnvironmentId;

const codec: SavedQueryCodec<{ readonly value: number }> = {
  version: 1,
  encode: (data) => JSON.stringify(data),
  decode: (payload) => JSON.parse(payload) as { value: number },
};

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const cache = createMobileQueryCache("test-cache");
let answer = deferred<{ value: number }>();
const query = cache.defineQuery<{ readonly id: string }, { readonly value: number }>({
  label: "value",
  staleTime: 60_000,
  retainedKeyLimit: 4,
  isEnabled: () => true,
  buildKey: (input) => `${ENV}${KEY_SEP}${input.id}`,
  resolveEnvironmentId: () => ENV,
  run: () => answer.promise,
  persist: codec,
});
const mirror = cache.defineSavedMirror<{ readonly id: string }, { readonly value: number }>({
  label: "mirror",
  retainedKeyLimit: 4,
  isEnabled: () => true,
  buildKey: (input) => `${ENV}${KEY_SEP}${input.id}`,
  resolveEnvironmentId: () => ENV,
  persist: codec,
});

beforeEach(() => {
  cache.resetForTests();
  resetSavedQueryStoreForTests();
  answer = deferred();
});

describe("saved answers", () => {
  it("shows the saved answer while the live read runs, then the live one", async () => {
    const store = createMemorySavedQueryStore({ now: () => 5 });
    setSavedQueryStore(store);
    const key = query.keyOf({ id: "a" });
    store.save(ENV, `test-cache${KEY_SEP}${key}`, 1, () => '{"value":1}');
    const release = query.watch({ id: "a" });
    await flush();
    expect(query.getSnapshot(key)).toMatchObject({
      data: { value: 1 },
      savedAt: 5,
      isLoading: false,
      isFetching: true,
    });
    answer.resolve({ value: 2 });
    await flush();
    expect(query.getSnapshot(key)).toMatchObject({ data: { value: 2 }, savedAt: null });
    await store.flush();
    expect(store.rows.get(`${ENV}|test-cache${KEY_SEP}${key}`)?.payload).toBe('{"value":2}');
    release();
  });

  it("never lets a late saved answer replace a live one", async () => {
    const store = createMemorySavedQueryStore();
    store.save(ENV, `test-cache${KEY_SEP}${query.keyOf({ id: "b" })}`, 1, () => '{"value":1}');
    const release = query.watch({ id: "b" });
    answer.resolve({ value: 3 });
    await flush();
    // The store is installed only after the live answer landed.
    setSavedQueryStore(store);
    await flush();
    expect(query.getSnapshot(query.keyOf({ id: "b" })).data).toEqual({ value: 3 });
    release();
  });

  it("drops a saved answer that arrives after the environment was torn down", async () => {
    const store = createMemorySavedQueryStore();
    const key = query.keyOf({ id: "c" });
    store.save(ENV, `test-cache${KEY_SEP}${key}`, 1, () => '{"value":1}');
    const release = query.watch({ id: "c" });
    cache.clearEnvironment(ENV);
    setSavedQueryStore(store);
    await flush();
    expect(query.getSnapshot(key).data).toBeNull();
    release();
  });

  it("keeps an optimistic write until a live answer, and never saves it", async () => {
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    const key = query.keyOf({ id: "d" });
    const release = query.watch({ id: "d" });
    query.writeData(key, () => ({ value: 9 }));
    // The read issued before the write must not publish over it.
    answer.resolve({ value: 1 });
    await flush();
    expect(query.getSnapshot(key).data).toEqual({ value: 9 });
    await store.flush();
    expect(store.rows.size).toBe(0);
    release();
  });
});

describe("live pushes", () => {
  it.each(["resolves", "rejects"] as const)(
    "settle the read they supersede, also once it %s",
    async (outcome) => {
      const key = query.keyOf({ id: "pushed" });
      const release = query.watch({ id: "pushed" });
      expect(query.getSnapshot(key).isFetching).toBe(true);
      query.writeData(key, () => ({ value: 9 }), { live: true });
      const settled = { data: { value: 9 }, isLoading: false, isFetching: false, error: null };
      expect(query.getSnapshot(key)).toMatchObject(settled);
      if (outcome === "resolves") answer.resolve({ value: 1 });
      else answer.reject(new Error("The connection closed."));
      await flush();
      expect(query.getSnapshot(key)).toMatchObject(settled);
      release();
    },
  );

  it("leave a newer read fetching until it answers", async () => {
    const key = query.keyOf({ id: "reconnected" });
    const release = query.watch({ id: "reconnected" });
    query.writeData(key, () => ({ value: 9 }), { live: true });
    const superseded = answer;
    answer = deferred();
    query.refresh(key);
    superseded.resolve({ value: 1 });
    await flush();
    expect(query.getSnapshot(key)).toMatchObject({ data: { value: 9 }, isFetching: true });
    answer.resolve({ value: 10 });
    await flush();
    expect(query.getSnapshot(key)).toMatchObject({ data: { value: 10 }, isFetching: false });
    release();
  });
});

describe("retained-key eviction", () => {
  const GC_TIME = 5 * 60_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets a re-read entry live to its own deadline, not its evicted predecessor's", async () => {
    vi.useFakeTimers();
    const evicting = createMobileQueryCache("test-eviction", { storage: "own" });
    let reads = 0;
    const search = evicting.defineQuery<string, string>({
      label: "search",
      staleTime: 60_000,
      retainedKeyLimit: 1,
      isEnabled: () => true,
      buildKey: (term) => `${ENV}${KEY_SEP}${term}`,
      resolveEnvironmentId: () => ENV,
      run: (term) => Promise.resolve(`${term}-${++reads}`),
    });
    const openAndRelease = async (term: string) => {
      const release = search.watch(term);
      await vi.advanceTimersByTimeAsync(1_000);
      release();
    };
    const dataOf = (term: string) => search.getSnapshot(search.keyOf(term)).data;

    await openAndRelease("A");
    await openAndRelease("B"); // The budget of one drops the first A.
    await openAndRelease("A");
    expect(dataOf("A")).toBe("A-3");

    await vi.advanceTimersByTimeAsync(GC_TIME - 1);
    expect(dataOf("A")).toBe("A-3");
    await vi.advanceTimersByTimeAsync(1);
    expect(dataOf("A")).toBeNull();
    evicting.resetForTests();
  });
});

describe("saved mirrors", () => {
  it("never reads by itself, saves what its screen writes, and survives a refresh", async () => {
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    const key = mirror.keyOf({ id: "m" });
    const release = mirror.watch({ id: "m" });
    await flush();
    expect(mirror.getSnapshot(key)).toMatchObject({ data: null, isFetching: false, error: null });
    mirror.writeData(key, () => ({ value: 4 }), { live: true });
    cache.invalidate();
    await flush();
    expect(mirror.getSnapshot(key)).toMatchObject({ data: { value: 4 }, error: null });
    await store.flush();
    expect(store.rows.size).toBe(1);
    release();
  });
});
