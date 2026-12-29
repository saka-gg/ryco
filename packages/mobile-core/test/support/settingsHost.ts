import type { ServerSettingsPatch } from "@ryco/contracts";
import { getEnvironmentServerConfigsSnapshot } from "@ryco/client-runtime/rpc";
import { applyServerSettingsPatch } from "@ryco/shared/serverSettings";
import { vi } from "vite-plus/test";

import type { TopicValue } from "../../src/bridge/implement.ts";
import { chatsFeature } from "../../src/features/chats/feature.ts";
import { settingsContract } from "../../src/features/settings/contract.ts";
import { settingsFeature } from "../../src/features/settings/feature.ts";
import { testEffectivePreferences } from "../../src/features/settings/model/newTaskDefaults.testSupport.ts";
import type { PageReference, RowChange } from "../../src/features/settings/page.ts";
import { LAPTOP, startMachinesHost, STUDIO } from "./chatsHost.ts";

type Page = TopicValue<(typeof settingsContract)["topics"]["page"]>;

export const pageOf = (
  page: PageReference["page"],
  of: Partial<Omit<PageReference, "page">> = {},
): PageReference => ({ page, environmentId: null, projectId: null, ...of });

/** The settings feature over the real bridge. The machines store what is written to them. */
export async function startSettingsHost(
  options: {
    readonly storage?: Map<string, string>;
    readonly api?: Readonly<Record<string, unknown>>;
    /** Calls the machines answer beside their settings. */
    readonly server?: Readonly<Record<string, unknown>>;
  } = {},
) {
  const settingsOf = () => getEnvironmentServerConfigsSnapshot().get(STUDIO)!.settings;
  const updateSettings = vi.fn(async (patch: ServerSettingsPatch) =>
    applyServerSettingsPatch(settingsOf(), patch),
  );
  const host = await startMachinesHost(settingsContract, settingsFeature, {
    storage: options.storage,
    api: {
      server: {
        updateSettings,
        getProjectPreferences: async ({ projectId }: { readonly projectId?: string }) =>
          testEffectivePreferences(settingsOf(), projectId),
        ...options.server,
      },
      ...options.api,
    },
    start: (core) => core.settings.start(),
    others: (core) => [chatsFeature(core)],
  });

  const change = (reference: PageReference, row: string, what: RowChange) =>
    host.run("change", { ...reference, row, change: what });
  return {
    ...host,
    updateSettings,
    change,
    tap: (reference: PageReference, row: string) => change(reference, row, { kind: "tap" }),
    openPage: (reference: PageReference) => {
      const topic = host.open("page", reference);
      const read = () => topic.read() as Page;
      const rows = () => read().lists.sections.flatMap((section) => section.rows);
      const row = (id: string) => {
        const found = rows().find((candidate) => candidate.id === id);
        if (found === undefined) {
          throw new Error(
            `${reference.page} has no row ${id}: ${rows()
              .map((candidate) => candidate.id)
              .join(", ")}`,
          );
        }
        return found;
      };
      return {
        read,
        rows,
        row,
        ids: () => rows().map(({ id }) => id),
        section: (id: string) => read().lists.sections.find((section) => section.id === id),
        close: topic.close,
      };
    },
  };
}

export type SettingsHost = Awaited<ReturnType<typeof startSettingsHost>>;
export { LAPTOP, STUDIO };
