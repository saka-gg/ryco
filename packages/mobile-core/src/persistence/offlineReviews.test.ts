import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import {
  createOfflineReview,
  OFFLINE_REVIEW_MAX_AGE_MS,
  type OfflineReviewIdentity,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import {
  createOfflineReviewStore,
  mayReadSavedReview,
  savedReviewAuthority,
  type OfflineReviewStore,
} from "./offlineReviews.ts";
import { purgeEnvironmentDeviceData } from "./environmentDevicePurge.ts";
import { createSavedQueryStore } from "./savedQueryStore.ts";
import { createTestClientCache } from "../../test/support/clientCache.ts";
import { createSnapshotDb, type SnapshotDb } from "./snapshotDb.ts";

const createTestSnapshotDb = async () => {
  const handle = createTestClientCache();
  return { handle, db: createSnapshotDb(async () => handle) };
};

const ENV = EnvironmentId.make("workstation");
const BASE = {
  environmentId: ENV,
  projectId: "app",
  cwd: "/app",
  number: 42,
  provider: "github",
  url: "https://github.com/acme/app/pull/42",
  viewer: "alex",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  baseRefName: "main",
} as const;
const PATCH = "diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+hello 世界";
const time = 10_000;
const review = (input: Partial<OfflineReviewIdentity> = {}, savedAt = time) =>
  createOfflineReview({ ...BASE, ...input }, "Ticket #42", PATCH, savedAt)!;
const stores: OfflineReviewStore[] = [];
const fresh = () => true;
async function setup(
  db: SnapshotDb,
  initial = true,
  now = () => time,
  initialAuthority: string | null = "paired",
  isTurnedOff?: () => boolean,
) {
  let enabled = initial;
  let authority = initialAuthority;
  let authorityChanged = () => {};
  let listener = () => {};
  const store = createOfflineReviewStore({
    db,
    now,
    readAuthority: () => authority,
    subscribeAuthority: (onChange) => {
      authorityChanged = onChange;
      return () => {};
    },
    setting: {
      isEnabled: () => enabled,
      ...(isTurnedOff ? { isTurnedOff } : {}),
      subscribe: (onChange) => {
        listener = onChange;
        return () => {};
      },
    },
  });
  stores.push(store);
  await store.hydrated;
  return {
    store,
    changeAuthority: (next: string | null) => {
      authority = next;
      authorityChanged();
    },
    entries: () => store.getSnapshot().entries,
    toggle: (next: boolean) => {
      enabled = next;
      listener();
    },
  };
}
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose());
  vi.useRealTimers();
});

describe("offline PR copies in the device cache", () => {
  it("binds saved source to the current account, Hub, node, role and direct pairing", () => {
    const node = { id: "node-1", effectiveRole: "owner", revokedAt: null } as const;
    const input = { hubOrigin: "https://hub.example", accountId: "alice", paired: null, node };
    const owner = savedReviewAuthority(input);
    expect(typeof owner).toBe("string");
    for (const change of [
      { accountId: "bob" },
      { hubOrigin: "https://other.example" },
      { node: { ...node, id: "node-2" } },
      { node: { ...node, effectiveRole: "operator" } },
    ] as const) {
      expect(savedReviewAuthority({ ...input, ...change })).not.toBe(owner);
    }
    expect(savedReviewAuthority({ ...input, node: { ...node, revokedAt: 12 } })).toBe(false);
    expect(savedReviewAuthority({ ...input, node: { ...node, effectiveRole: "viewer" } })).toBe(
      false,
    );
    expect(savedReviewAuthority({ ...input, accountId: null })).toBeNull();
    const paired = { role: "owner", createdAt: "first" } as const;
    expect(savedReviewAuthority({ ...input, paired })).toBeNull();
    const direct = savedReviewAuthority({ ...input, node: null, paired });
    expect(direct).not.toBe(owner);
    expect(
      savedReviewAuthority({ ...input, node: null, paired: { ...paired, createdAt: "new" } }),
    ).not.toBe(direct);
  });
  it("hides source pending verification and purges another account even on a reused machine id", async () => {
    const { db } = await createTestSnapshotDb();
    const previous = await setup(db);
    await previous.store.save(review(), fresh);
    previous.store.dispose();
    const { store, entries, changeAuthority } = await setup(db, true, () => time, null);
    expect(entries()).toHaveLength(0);
    expect(await store.save(review(), fresh)).toBe(false);
    changeAuthority("paired");
    const entry = entries()[0]!;
    expect(await store.read(entry)).toEqual(review());
    changeAuthority(null);
    expect(await store.read(entry)).toBeNull();
    changeAuthority("other-account");
    changeAuthority("paired");
    expect(entries()).toHaveLength(0);
    await vi.waitFor(async () => expect(await db.listSavedQueryStats()).toHaveLength(0));
  });
  it("discarding source for a different account also holds across process restarts", async () => {
    const { db } = await createTestSnapshotDb();
    const previous = await setup(db);
    await previous.store.save(review(), fresh);
    previous.store.dispose();
    const { entries } = await setup(db, true, () => time, "another-account");
    expect(entries()).toHaveLength(0);
    expect(await db.listSavedQueryStats()).toHaveLength(0);
  });
  it("uses the node's operator rule for source patches", () => {
    for (const role of ["viewer", "client", null, undefined] as const)
      expect(mayReadSavedReview(role)).toBe(false);
    for (const role of ["owner", "operator"] as const) expect(mayReadSavedReview(role)).toBe(true);
  });
  it("indexes only metadata at launch, reads on demand and removes the exact copy", async () => {
    const { db } = await createTestSnapshotDb();
    const first = await setup(db);
    expect(await first.store.save(review(), fresh)).toBe(true);
    first.store.dispose();
    const loadSavedQuery = vi.fn(db.loadSavedQuery);
    const { store, entries } = await setup({ ...db, loadSavedQuery });
    expect(loadSavedQuery).not.toHaveBeenCalled();
    expect(JSON.stringify(entries())).not.toContain("hello");
    const entry = entries()[0]!;
    expect(await store.read(entry)).toEqual(review());
    expect(loadSavedQuery).toHaveBeenCalledOnce();
    expect(await db.savedQueryBytes(ENV)).toBe(
      new TextEncoder().encode(JSON.stringify({ ...review(), authority: "paired" })).length,
    );
    await store.remove(entry);
    expect(entries()).toEqual([]);
    expect(await db.savedQueryBytes(ENV)).toBe(0);
    expect(await store.read(entry)).toBeNull();
  });
  it("replaces a revision even in the same millisecond, invalidating a stale remove", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    await store.save(review(), fresh);
    const first = entries()[0]!;
    const changed = review({ baseSha: "f".repeat(40) });
    expect(await store.save(changed, fresh)).toBe(true);
    await store.remove(first);
    expect(entries()).toHaveLength(1);
    expect(await store.read(entries()[0]!)).toEqual(changed);
    expect(await db.listSavedQueryStats()).toHaveLength(1);
  });
  it("keeps the newest four per machine and sixteen overall without evicting other machines' reviews early", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    for (let i = 0; i < 20; i++)
      await store.save(
        review({ environmentId: "env-" + Math.floor(i / 5), number: i + 1 }, time - 20 + i),
        fresh,
      );
    expect(entries()).toHaveLength(16);
    expect(
      entries()
        .filter((row) => row.environmentId === "env-0")
        .map((row) => row.number),
    ).toEqual([5, 4, 3, 2]);
    await store.save(review(), fresh);
    expect(entries()).toHaveLength(16);
    expect(entries().map((row) => row.number)).not.toContain(2);
    expect(await db.listSavedQueryStats()).toHaveLength(16);
  });
  it("purges foreign viewers on a different PR at that checkout, preserving other machines and folders", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    for (const fields of [{}, { number: 33 }, { environmentId: "other" }, { cwd: "/other" }])
      await store.save(review(fields), fresh);
    await store.observe({
      ...BASE,
      number: 8,
      activity: { provider: "github", number: 8, headSha: BASE.headSha, viewer: { login: "bob" } },
    });
    expect(entries()).toHaveLength(2);
    expect(entries().every((row) => row.environmentId !== ENV || row.cwd !== BASE.cwd)).toBe(true);
    expect(await db.listSavedQueryStats()).toHaveLength(2);
    await purgeEnvironmentDeviceData(ENV);
    expect(entries().map((row) => row.environmentId)).toEqual(["other"]);
    expect(await db.listSavedQueryStats()).toHaveLength(1);
  });
  it("separates reviews from accounts with the same display name", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    const provider = "bitbucket";
    await store.save(review({ provider, viewerId: "first" }), fresh);
    await store.save(review({ provider, viewerId: "second", number: 18 }), fresh);
    expect(entries().map((entry) => entry.viewerId)).toEqual(["second"]);
    await store.observe({
      ...BASE,
      activity: { ...BASE, provider, viewer: { login: BASE.viewer, id: "third" } },
    });
    expect(entries()).toHaveLength(0);
    expect(await db.listSavedQueryStats()).toHaveLength(0);
  });
  it("drops outdated bases, branches, heads, repositories and missing viewer identities", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    for (const fields of [
      { baseRefName: "release" },
      { headSha: "b".repeat(40) },
      { baseSha: "c".repeat(40) },
      { url: "https://github.com/new/app/pull/42" },
    ]) {
      await store.save(review(), fresh);
      await store.observe({ ...BASE, detail: BASE });
      expect(entries()).toHaveLength(1);
      await store.observe({ ...BASE, detail: { ...BASE, ...fields } });
      expect(entries()).toHaveLength(0);
    }
    await store.save(review(), fresh);
    await store.observe({ ...BASE, activity: { ...BASE, viewer: null } });
    expect(entries()).toHaveLength(0);
  });
  it("expires on the device even without another save", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(time);
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db, true, Date.now);
    await store.save(review(), fresh);
    await vi.advanceTimersByTimeAsync(OFFLINE_REVIEW_MAX_AGE_MS - 1);
    expect(entries()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(entries()).toHaveLength(0);
    expect(await db.listSavedQueryStats()).toHaveLength(0);
  });
  it("rejects cross-account payload substitution, invalid JSON and versions", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    for (const corrupted of [
      { payload: JSON.stringify(review({ viewer: "someone" })) },
      { payload: JSON.stringify({ ...review(), authority: "another-account" }) },
      { payload: "{" },
      { schemaVersion: 99999 },
    ]) {
      await store.save(review(), fresh);
      const entry = entries()[0]!;
      const row = (await db.loadSavedQuery(ENV, entry.key))!;
      await db.saveSavedQuery({
        ...row,
        environmentId: ENV,
        key: entry.key,
        payloadBytes: 200,
        ...corrupted,
      });
      expect(await store.read(entry)).toBeNull();
      expect(entries()).toHaveLength(0);
      expect(await db.listSavedQueryStats()).toHaveLength(0);
    }
  });
  it("discards a late SQLite read after opt-out and opt-in", async () => {
    const { db } = await createTestSnapshotDb();
    const loaded = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { store, entries, toggle } = await setup({
      ...db,
      loadSavedQuery: async (id, key) => {
        const row = await db.loadSavedQuery(id, key);
        loaded.resolve();
        await release.promise;
        return row;
      },
    });
    await store.save(review(), fresh);
    const opening = store.read(entries()[0]!);
    await loaded.promise;
    toggle(false);
    expect(entries()).toHaveLength(0);
    expect(await store.save(review(), fresh)).toBe(false);
    toggle(true);
    release.resolve();
    expect(await opening).toBeNull();
    await vi.waitFor(async () => expect(await db.listSavedQueryStats()).toHaveLength(0));
  });
  it.each(["purge", "opt-out", "session"] as const)(
    "fences a write and rolls it back on %s",
    async (reason) => {
      const { db } = await createTestSnapshotDb();
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let current = true;
      const { store, entries, toggle } = await setup({
        ...db,
        saveSavedQuery: async (row) => {
          started.resolve();
          await release.promise;
          await db.saveSavedQuery(row);
        },
      });
      const saving = store.save(review(), () => current);
      await started.promise;
      const cleared = reason === "purge" ? purgeEnvironmentDeviceData(ENV) : Promise.resolve();
      if (reason === "session") current = false;
      if (reason === "opt-out") {
        toggle(false);
        toggle(true);
      }
      release.resolve();
      await cleared;
      expect(await saving).toBe(false);
      expect(entries()).toHaveLength(0);
      expect(await db.listSavedQueryStats()).toHaveLength(0);
    },
  );
  it("keeps copies out of sight while the choice cannot be read, and shows them after", async () => {
    const { db } = await createTestSnapshotDb();
    const original = await setup(db);
    await original.store.save(review(), fresh);
    original.store.dispose();
    const { entries, toggle } = await setup(db, false, undefined, undefined, () => false);
    expect(entries()).toEqual([]);
    expect(await db.listSavedQueryStats()).toHaveLength(1);
    toggle(true);
    await vi.waitFor(() => expect(entries()).toHaveLength(1));
  });
  it("never revives a prior launch's records when retention is disabled at boot", async () => {
    const { db } = await createTestSnapshotDb();
    const original = await setup(db);
    await original.store.save(review(), fresh);
    original.store.dispose();
    const { store, entries } = await setup(db, false);
    expect(store.getSnapshot().enabled).toBe(false);
    expect(entries()).toEqual([]);
    expect(await db.listSavedQueryStats()).toEqual([]);
  });
  it("reflects eviction by regular screen answers and counts them in a shared cap", async () => {
    const { db } = await createTestSnapshotDb();
    const { store, entries } = await setup(db);
    await store.save(review(), fresh);
    const cap = { maxEntries: 1, maxBytes: 1024 };
    const queries = createSavedQueryStore({
      db,
      isEnabled: fresh,
      now: () => time + 1,
      caps: { perEnvironment: cap, overall: cap },
      onEvictions: store.forgetEvictions,
    });
    try {
      queries.save(ENV, "newer", 1, () => "{}");
      await queries.flush();
      expect(entries()).toEqual([]);
      expect((await db.listSavedQueryStats()).map((row) => row.key)).toEqual(["newer"]);
    } finally {
      queries.dispose();
    }
  });
});
