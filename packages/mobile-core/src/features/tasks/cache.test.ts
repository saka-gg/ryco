import { selectLocalTasksEnvironment, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  encodeSavedTaskList,
  parseSavedTaskList,
} from "@ryco/client-runtime/state/tasks/savedTaskList";
import { EnvironmentId, type LocalTask } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const db = vi.hoisted(() => {
  const values = new Map<string, string>();
  const getItem = vi.fn(async (key: string) => values.get(key) ?? null);
  const setItem = vi.fn(async (key: string, value: string) => {
    values.set(key, value);
  });
  return { values, getItem, setItem };
});
import { createPreferencesStore } from "../../preferences/preferences.ts";
import { createTaskCache } from "./cache.ts";
import { createTaskCacheStorage } from "./cacheStorage.ts";

const kv = new Map<string, string>();
const preferences = createPreferencesStore({
  getItem: async (key) => kv.get(key) ?? null,
  setItem: async (key, value) => void kv.set(key, value),
  removeItem: async (key) => void kv.delete(key),
});
const { updatePreferences, resetPreferencesStoreForTests, whenPreferencesHydrated } = preferences;
const storage = createTaskCacheStorage({
  read: db.getItem,
  write: async (id, copy) => {
    if (copy === null) db.values.delete(id);
    else await db.setItem(id, copy);
  },
  removeAll: async () => db.values.clear(),
});
const { purgeTaskCache, readTaskCache, readTaskCacheBytes } = storage;
const { hydrateTaskCache, installTaskCache, isOfflineTaskCopy } = createTaskCache({
  storage,
  preferences,
});

const a = EnvironmentId.make("tasks-a");
const b = EnvironmentId.make("tasks-b");
const task: LocalTask = {
  taskId: "task",
  title: "木 🧭",
  notes: "",
  priority: "normal",
  dueAt: null,
  projectId: null,
  links: [],
  files: [],
  state: "todo",
  status: "todo",
  delegations: [],
  revision: 1,
  createdAt: "2026-10-10T00:00:00.000Z",
  updatedAt: "2026-10-10T00:00:00.000Z",
};
const saved = encodeSavedTaskList([task], 1)!;
const stateOf = (id: EnvironmentId) =>
  selectLocalTasksEnvironment(useLocalTasksStore.getState(), id);
const live = (id: EnvironmentId, title: string, revision = 2) =>
  useLocalTasksStore
    .getState()
    .applyList(id, [{ ...task, title, revision }], { since: 0, readAt: revision });

describe("mobile task copies", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    resetPreferencesStoreForTests();
    await whenPreferencesHydrated();
    installTaskCache();
    db.getItem.mockClear();
    db.setItem.mockClear();
  });
  afterEach(async () => {
    await purgeTaskCache(null);
    useLocalTasksStore.getState().clear(a);
    useLocalTasksStore.getState().clear(b);
    db.values.clear();
    vi.useRealTimers();
  });

  it("shares a pending read, shows it offline without rewriting it and measures actual bytes", async () => {
    db.values.set(a, saved);
    await Promise.all([hydrateTaskCache(a), hydrateTaskCache(a)]);
    expect(db.getItem).toHaveBeenCalledTimes(1);
    expect(isOfflineTaskCopy(a)).toBe(true);
    expect(stateOf(a).tasks.task?.title).toBe(task.title);
    expect(await readTaskCacheBytes(a)).toBe(new TextEncoder().encode(saved).byteLength);
    await vi.advanceTimersByTimeAsync(2100);
    expect(db.setItem).not.toHaveBeenCalled();
    await purgeTaskCache(a);
    expect(stateOf(a).order).toEqual([]);
    expect(isOfflineTaskCopy(a)).toBe(false);
  });

  it("recognizes a live answer even when its timestamp matches the copy", async () => {
    db.values.set(a, saved);
    await hydrateTaskCache(a);
    live(a, "live", 1);
    expect(isOfflineTaskCopy(a)).toBe(false);
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseSavedTaskList(await readTaskCache(a))?.tasks[0]?.title).toBe("live");
    await purgeTaskCache(a);
    expect(stateOf(a).tasks.task?.title).toBe("live");
  });

  it("removes both machines after simultaneous updates without clearing live views", async () => {
    // As every screen does before it reads: an earlier test removed them.
    await Promise.all([hydrateTaskCache(a), hydrateTaskCache(b)]);
    live(a, "first");
    live(b, "second");
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseSavedTaskList(await readTaskCache(a))?.tasks[0]?.title).toBe("first");
    expect(parseSavedTaskList(await readTaskCache(b))?.tasks[0]?.title).toBe("second");
    await purgeTaskCache(null);
    expect(db.values.size).toBe(0);
    expect(stateOf(a).tasks.task?.title).toBe("first");
    expect(stateOf(b).tasks.task?.title).toBe("second");
  });

  it("does not save a removed machine again when a late write settles", async () => {
    await hydrateTaskCache(a);
    live(a, "first");
    await vi.advanceTimersByTimeAsync(2100);
    await purgeTaskCache(a);
    live(a, "late");
    await vi.advanceTimersByTimeAsync(2100);
    expect(await readTaskCache(a)).toBeNull();
    // Added again, it is saved again.
    await hydrateTaskCache(a);
    live(a, "back");
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseSavedTaskList(await readTaskCache(a))?.tasks).toHaveLength(1);
  });

  it.each(["remove machine", "off and on", "live read"])(
    "discards late hydration on %s",
    async (mode) => {
      const held = Promise.withResolvers<string | null>();
      const started = Promise.withResolvers<void>();
      db.getItem.mockImplementationOnce(() => {
        started.resolve();
        return held.promise;
      });
      const read = hydrateTaskCache(a);
      await started.promise;
      if (mode === "live read") live(a, "latest");
      else if (mode === "off and on") {
        updatePreferences({ rememberThreadContent: false });
        const purge = purgeTaskCache(null);
        updatePreferences({ rememberThreadContent: true });
        await purge;
      } else await purgeTaskCache(a);
      held.resolve(saved);
      await read;
      expect(isOfflineTaskCopy(a)).toBe(false);
      await vi.advanceTimersByTimeAsync(2100);
      const expected = mode === "live read" ? "latest" : undefined;
      expect(stateOf(a).tasks.task?.title).toBe(expected);
      expect(parseSavedTaskList(await readTaskCache(a))?.tasks[0]?.title).toBe(expected);
    },
  );

  it("finishes a purge after a pending write and makes later reads wait", async () => {
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    db.setItem.mockImplementationOnce(async (key, value) => {
      started.resolve();
      await held.promise;
      db.values.set(key, value);
    });
    live(a, "old");
    await vi.advanceTimersByTimeAsync(2100);
    await started.promise;
    const purge = purgeTaskCache(a);
    useLocalTasksStore.getState().clear(a);
    const read = hydrateTaskCache(a);
    held.resolve();
    await Promise.all([read, purge]);
    expect(await readTaskCache(a)).toBeNull();
    expect(stateOf(a).order).toEqual([]);
    live(a, "new");
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseSavedTaskList(await readTaskCache(a))?.tasks[0]?.title).toBe("new");
  });

  it("keeps the write queue usable after a storage failure", async () => {
    db.setItem.mockRejectedValueOnce(new Error("storage full"));
    live(a, "old");
    await vi.advanceTimersByTimeAsync(2100);
    live(a, "new", 3);
    await vi.advanceTimersByTimeAsync(2100);
    expect(parseSavedTaskList(await readTaskCache(a))?.tasks[0]?.title).toBe("new");
  });
});
