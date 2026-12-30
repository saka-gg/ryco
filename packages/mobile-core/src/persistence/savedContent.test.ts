import type { AppLifecycleEvent } from "@ryco/client-runtime/platform";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { afterEach, expect, it } from "vite-plus/test";

import { eventually, settle } from "../../test/support/eventually.ts";
import { createTestClientCache } from "../../test/support/clientCache.ts";
import { createPreferencesStore } from "../preferences/preferences.ts";
import { OFFLINE_REVIEW_KEY_PREFIX } from "./offlineReviews.ts";
import { createSavedContent } from "./savedContent.ts";
import { saveProjectIcon } from "./savedProjectIcons.ts";
import { storedSavedQueryVersion } from "./savedQueryStore.ts";
import { createSnapshotDb } from "./snapshotDb.ts";

const STUDIO = EnvironmentId.make("studio");
const LAPTOP = EnvironmentId.make("laptop");
let stop = () => {};
afterEach(() => stop());

function start(getItem: () => Promise<string | null> = async () => null) {
  const cache = createTestClientCache();
  let background = () => {};
  const preferences = createPreferencesStore({
    getItem,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  });
  const content = createSavedContent({
    db: createSnapshotDb(async () => cache),
    catalog: { get: () => null, requireStoredRecords: async () => undefined },
    preferences,
    firstScreen: () => [],
    reviewAccess: { hubOrigin: () => null, paired: () => null, subscribe: () => () => undefined },
    appLifecycle: {
      isForeground: () => true,
      isOnline: () => true,
      subscribe: (listener: (event: AppLifecycleEvent) => void) => {
        background = () => listener("background");
        return () => undefined;
      },
    },
  });
  stop = content.start();
  return {
    content,
    preferences,
    cache,
    background: () => background(),
    machines: async () =>
      (
        await cache.getAllAsync<{ environment_id: string }>(
          "SELECT environment_id FROM saved_queries ORDER BY environment_id",
          [],
        )
      ).map((row) => row.environment_id),
  };
}

const save = (environmentId: EnvironmentId, source: string) =>
  saveProjectIcon(environmentId, ProjectId.make("p"), null, source);

it("keeps what is waiting when the app leaves the front, and forgets a machine with its rows", async () => {
  const { background, content, machines } = start();
  save(STUDIO, "data:image/png;base64,AA==");
  save(LAPTOP, "data:image/png;base64,AA==");
  await Promise.resolve();
  background();
  await eventually(async () => expect(await machines()).toEqual([LAPTOP, STUDIO]));
  content.forgetEnvironment(LAPTOP);
  await eventually(async () => expect(await machines()).toEqual([STUDIO]));
});

it("drops everything once conversations are not to be kept", async () => {
  const { background, machines, preferences } = start();
  save(STUDIO, "data:image/png;base64,CC==");
  await Promise.resolve();
  background();
  await eventually(async () => expect(await machines()).toEqual([STUDIO]));
  preferences.updatePreferences({ rememberThreadContent: false });
  await eventually(async () => expect(await machines()).toEqual([]));
});

it("keeps nothing new and removes nothing while the choice cannot be read", async () => {
  let answer: (() => string) | null = null;
  const { background, cache, machines, preferences } = start(async () => {
    if (answer === null) throw new Error("It could not be read.");
    return answer();
  });
  const db = createSnapshotDb(async () => cache);
  await db.saveSavedQuery({
    environmentId: LAPTOP,
    key: "kept",
    schemaVersion: storedSavedQueryVersion(1),
    payload: "{}",
    payloadBytes: 2,
    updatedAt: 1,
  });
  await preferences.whenPreferencesHydrated();
  save(STUDIO, "data:image/png;base64,DD==");
  await Promise.resolve();
  background();
  // A removal, or the write of the answer waiting, would have run by then.
  await settle();
  expect(await machines()).toEqual([LAPTOP]);

  answer = () => JSON.stringify({ rememberThreadContent: false });
  preferences.retryStoredRead();
  await eventually(async () => expect(await machines()).toEqual([]));
});

it("measures what each machine keeps, and clears one without touching the other", async () => {
  const { background, content, machines } = start();
  save(STUDIO, `data:image/png;base64,${"A".repeat(400)}`);
  save(LAPTOP, "data:image/png;base64,AA==");
  await settle();
  background();
  await eventually(async () => expect(await machines()).toEqual([LAPTOP, STUDIO]));
  const [first, second] = await content.usage([
    { environmentId: STUDIO, label: "Studio" },
    { environmentId: LAPTOP, label: "Laptop" },
  ]);
  expect(first).toMatchObject({ environmentId: STUDIO, label: "Studio", threads: 0 });
  expect(second).toMatchObject({ environmentId: LAPTOP, label: "Laptop" });
  expect(first!.totalBytes).toBeGreaterThan(second!.totalBytes);

  await content.clearEnvironment(STUDIO);
  expect(await machines()).toEqual([LAPTOP]);
});

it("counts the kept changes nobody can read now, and removes them with a new pairing", async () => {
  const { cache, content } = start();
  const db = createSnapshotDb(async () => cache);
  for (const environmentId of [STUDIO, LAPTOP]) {
    const review = {
      environmentId,
      projectId: "p",
      cwd: "/work/app",
      number: 7,
      provider: "github",
      url: "https://git.example/acme/app/pull/7",
      viewer: "ada",
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      baseRefName: "main",
      authority: "before the answer",
    };
    await db.saveSavedQuery({
      environmentId,
      key: `${OFFLINE_REVIEW_KEY_PREFIX}${JSON.stringify(review)}`,
      schemaVersion: storedSavedQueryVersion(1),
      payload: "{}",
      payloadBytes: 2,
      updatedAt: Date.now(),
    });
  }
  const machines = [
    { environmentId: STUDIO, label: "A" },
    { environmentId: LAPTOP, label: "B" },
  ];
  const counts = async () =>
    (await content.usage(machines)).map((usage) => usage.pullRequests).toSorted();
  expect(await counts()).toEqual([1, 1]);
  content.forgetReviews(STUDIO);
  await eventually(async () => expect(await counts()).toEqual([0, 1]));
});
