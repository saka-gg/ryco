import type { EnvironmentId } from "@ryco/contracts";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { formatCacheBytes } from "../../../persistence/cacheSize.ts";
import type { SavedContentUsage } from "../../../persistence/savedContent.ts";
import { buttonRow, noteRow, plainRow, type PageSection, type SettingsCore } from "../page.ts";

export const DEVICE_CACHE_FOOTER =
  "Images are kept in memory only. Live tasks remain available while connected. Cache data may build up again when a device sends updates or you reopen content.";

interface CacheState {
  /** Null until it was read. */
  readonly usage: ReadonlyArray<SavedContentUsage> | null;
  readonly error: string | null;
  readonly clearing: EnvironmentId | null;
  readonly cleared: { readonly environmentId: EnvironmentId; readonly label: string } | null;
}

/** What each machine keeps on this phone, and a button that clears it. */
export function createDeviceCache({ savedContent, settings }: SettingsCore) {
  const state = createCell<CacheState>({ usage: null, error: null, clearing: null, cleared: null });
  const update = (patch: Partial<CacheState>) => state.write({ ...state.read(), ...patch });
  /** Only the newest read may answer. */
  let request = 0;

  const refresh = async () => {
    request += 1;
    const current = request;
    try {
      const usage = await savedContent.usage(settings.machines.read().nodes);
      if (current === request) update({ usage, error: null });
    } catch (error) {
      console.warn("The device cache could not be measured.", error);
      if (current === request) update({ error: "Could not read cache storage." });
    }
  };

  const clear = async ({ environmentId, label }: SavedContentUsage) => {
    if (state.read().clearing !== null) return;
    update({ clearing: environmentId, cleared: null });
    try {
      await savedContent.clearEnvironment(environmentId);
      update({ cleared: { environmentId, label } });
      await refresh();
    } catch (error) {
      console.warn("The device cache could not be cleared.", error);
      update({ error: "Could not clear this cache. Please try again." });
    } finally {
      update({ clearing: null });
    }
  };

  const machineSection = (usage: SavedContentUsage, { clearing }: CacheState): PageSection => ({
    id: `cache.${usage.environmentId}`,
    title: usage.label,
    rows: [
      plainRow({
        id: `${usage.environmentId}.tasks`,
        label: "Tasks & projects",
        value: formatCacheBytes(usage.snapshotBytes),
        detail: `${usage.threads} task summaries · ${usage.projects} projects · on disk`,
      }),
      plainRow({
        id: `${usage.environmentId}.images`,
        label: "Images",
        value: formatCacheBytes(usage.imageBytes),
        detail: "Project artwork · memory",
      }),
      buttonRow({
        id: `${usage.environmentId}.clear`,
        label: clearing === usage.environmentId ? "Clearing…" : "Clear cache",
        value: formatCacheBytes(usage.totalBytes),
        isDestructive: true,
        isEnabled: clearing === null && usage.totalBytes > 0,
        confirm: {
          title: `Clear cache for ${usage.label}?`,
          message:
            "Removes this device’s downloaded task summaries, saved pull requests, unsent pull request reviews and project images from this phone. Originals, message drafts, and queued messages stay intact. Connected devices can download fresh data as you use the app.",
          confirmLabel: "Clear cache",
        },
        act: () => clear(usage),
      }),
    ],
  });

  return {
    subscribe: (changed: () => void) => {
      void refresh();
      return subscribeAll(
        [
          state.subscribe,
          (listener) =>
            settings.machines.subscribe(() => {
              void refresh();
              listener();
            }),
        ],
        changed,
      );
    },
    read: (): ReadonlyArray<PageSection> => {
      const current = state.read();
      const { usage, error, clearing, cleared } = current;
      const total = usage?.reduce((sum, { totalBytes }) => sum + totalBytes, 0);
      return [
        {
          id: "cache",
          title: "Cache storage",
          rows: [
            plainRow({
              id: "cache-total",
              label: "Cached on this phone",
              value: total === undefined ? "Loading…" : formatCacheBytes(total),
              detail:
                "Stored task metadata plus estimated memory used by project images. Active views and SQLite overhead are not included.",
            }),
            buttonRow({
              id: "cache-refresh",
              label: "Refresh storage usage",
              isEnabled: clearing === null,
              act: refresh,
            }),
            ...(error === null ? [] : [noteRow("cache-error", error, { tone: "danger" })]),
            ...(cleared === null
              ? []
              : [noteRow("cache-cleared", `Cache cleared for ${cleared.label}.`)]),
            ...(total === 0 ? [noteRow("cache-empty", "No cached device data.")] : []),
          ],
        },
        ...(usage ?? [])
          .filter(
            ({ totalBytes, environmentId }) =>
              totalBytes > 0 || environmentId === cleared?.environmentId,
          )
          .map((machine) => machineSection(machine, current)),
      ];
    },
  };
}
