import type { AppLifecycleEvent } from "@ryco/client-runtime/platform";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createTestClientCache } from "../../test/support/clientCache.ts";
import { createPreferencesStore } from "../preferences/preferences.ts";
import { createSavedContent } from "./savedContent.ts";
import { saveProjectIcon } from "./savedProjectIcons.ts";
import { createSnapshotDb } from "./snapshotDb.ts";

const STUDIO = EnvironmentId.make("studio");
const LAPTOP = EnvironmentId.make("laptop");
let stop = () => {};
afterEach(() => stop());

function start() {
  const cache = createTestClientCache();
  let background = () => {};
  const preferences = createPreferencesStore({
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  });
  const content = createSavedContent({
    db: createSnapshotDb(async () => cache),
    preferences,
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
  await vi.waitFor(async () => expect(await machines()).toEqual([LAPTOP, STUDIO]), 500);
  content.forgetEnvironment(LAPTOP);
  await vi.waitFor(async () => expect(await machines()).toEqual([STUDIO]));
});

it("drops everything once conversations are not to be kept", async () => {
  const { background, machines, preferences } = start();
  save(STUDIO, "data:image/png;base64,CC==");
  await Promise.resolve();
  background();
  await vi.waitFor(async () => expect(await machines()).toEqual([STUDIO]), 500);
  preferences.updatePreferences({ rememberThreadContent: false });
  await vi.waitFor(async () => expect(await machines()).toEqual([]));
});
