import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import type { EnvironmentId } from "@ryco/contracts";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { formatCacheBytes } from "../../../persistence/cacheSize.ts";
import type { SavedContentUsage } from "../../../persistence/savedContent.ts";
import { buttonRow, noteRow, plainRow, type PageSection, type SettingsCore } from "../page.ts";

type Translate = Translator<typeof mobileSettingsMessages.source>;

interface CacheState {
  /** Null until it was read. */
  readonly usage: ReadonlyArray<SavedContentUsage> | null;
  readonly error: "cache.readFailed" | "cache.clearFailed" | null;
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
      if (current === request) update({ error: "cache.readFailed" });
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
      update({ error: "cache.clearFailed" });
    } finally {
      update({ clearing: null });
    }
  };

  const machineSection = (
    usage: SavedContentUsage,
    { clearing }: CacheState,
    t: Translate,
  ): PageSection => ({
    id: `cache.${usage.environmentId}`,
    title: usage.label,
    rows: [
      plainRow({
        id: `${usage.environmentId}.tasks`,
        label: t("cache.tasks"),
        value: formatCacheBytes(usage.snapshotBytes),
        detail: t("cache.tasksDetail", {
          threads: usage.threads,
          projects: usage.projects,
        }),
      }),
      ...(usage.pullRequests === 0
        ? []
        : [
            plainRow({
              id: `${usage.environmentId}.pullRequests`,
              label: t("cache.pullRequests"),
              value: String(usage.pullRequests),
              detail: t("cache.pullRequestsDetail"),
            }),
          ]),
      plainRow({
        id: `${usage.environmentId}.images`,
        label: t("cache.images"),
        value: formatCacheBytes(usage.imageBytes),
        detail: t("cache.imagesDetail"),
      }),
      buttonRow({
        id: `${usage.environmentId}.clear`,
        label: clearing === usage.environmentId ? t("cache.clearing") : t("cache.clear"),
        value: formatCacheBytes(usage.totalBytes),
        isDestructive: true,
        isEnabled: clearing === null && usage.totalBytes > 0,
        confirm: {
          title: t("cache.clearQuestion", { machine: usage.label }),
          message: t("cache.clearDetail"),
          confirmLabel: t("cache.clear"),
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
    read: (t: Translate): ReadonlyArray<PageSection> => {
      const current = state.read();
      const { usage, error, clearing, cleared } = current;
      const total = usage?.reduce((sum, { totalBytes }) => sum + totalBytes, 0);
      return [
        {
          id: "cache",
          title: t("cache.title"),
          rows: [
            plainRow({
              id: "cache-total",
              label: t("cache.total"),
              value: total === undefined ? t("cache.loading") : formatCacheBytes(total),
              detail: t("cache.totalDetail"),
            }),
            buttonRow({
              id: "cache-refresh",
              label: t("cache.refresh"),
              isEnabled: clearing === null,
              act: refresh,
            }),
            ...(error === null ? [] : [noteRow("cache-error", t(error), { tone: "danger" })]),
            ...(cleared === null
              ? []
              : [noteRow("cache-cleared", t("cache.cleared", { machine: cleared.label }))]),
            ...(total === 0 ? [noteRow("cache-empty", t("cache.empty"))] : []),
          ],
        },
        ...(usage ?? [])
          .filter(
            ({ totalBytes, environmentId }) =>
              totalBytes > 0 || environmentId === cleared?.environmentId,
          )
          .map((machine) => machineSection(machine, current, t)),
      ];
    },
  };
}
