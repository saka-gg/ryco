import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import type { TopicSource } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { settingsContract } from "./contract.ts";
import { createMachineAgents } from "./machineAgents.ts";
import {
  findChange,
  wirePage,
  type PageReference,
  type RowAnswer,
  type RowChange,
  type SettingsPage,
} from "./page.ts";
import { aboutPage } from "./pages/about.ts";
import { accountsPage } from "./pages/accounts.ts";
import { appearancePage } from "./pages/appearance.ts";
import { diagnosticsPage } from "./pages/diagnostics.ts";
import { hubPage } from "./pages/hub.ts";
import { inboxPage } from "./pages/inbox.ts";
import { machineAcpAgentPage } from "./pages/machineAcpAgent.ts";
import { machineAgentsPage } from "./pages/machineAgents.ts";
import { machineImportPage } from "./pages/machineImport.ts";
import { machineMcpServerPage } from "./pages/machineMcpServer.ts";
import { machineProviderPage } from "./pages/machineProvider.ts";
import { machineProvidersPage } from "./pages/machineProviders.ts";
import { machineSystemPage } from "./pages/machineSystem.ts";
import { machineUsagePricePage, machineUsagePricesPage } from "./pages/machineUsagePrices.ts";
import { machineWorkPage } from "./pages/machineWork.ts";
import { notificationsPage } from "./pages/notifications.ts";
import { voicesPage } from "./pages/readAloud.ts";
import { rootPage } from "./pages/root.ts";
import { storagePage } from "./pages/storage.ts";
import { updatesPage } from "./pages/updates.ts";
import { workspacePages } from "./pages/workspace.ts";

type PageTopic = (typeof settingsContract)["topics"]["page"];

const keyOf = ({ page, environmentId, projectId, instanceId, itemId }: PageReference) =>
  JSON.stringify([page, environmentId, projectId, instanceId ?? null, itemId ?? null]);

/** The settings pages that are open now. A page and what it remembers end with its last screen. */
export function createSettingsPages(core: PhoneCore) {
  const { workspace, newTaskModel } = workspacePages(core);
  const machineAgents = createMachineAgents(core);
  let notifications: SettingsPage | null = null;
  const pages: Record<PageReference["page"], (reference: PageReference) => SettingsPage> = {
    root: () => rootPage(core),
    appearance: () => appearancePage(core),
    voices: () => voicesPage(core),
    // One for good: iOS may answer for the permission after the screen has closed.
    notifications: () => (notifications ??= notificationsPage(core)),
    workspace,
    "new-task-model": newTaskModel,
    inbox: () => inboxPage(core),
    storage: () => storagePage(core),
    about: () => aboutPage(core),
    diagnostics: () => diagnosticsPage(core),
    accounts: () => accountsPage(core),
    "machine-providers": (reference) => machineProvidersPage(core, reference),
    "machine-provider": (reference) => machineProviderPage(core, reference),
    "machine-agents": (reference) => machineAgentsPage(machineAgents(reference)),
    "machine-mcp-server": (reference) => machineMcpServerPage(machineAgents(reference), reference),
    "machine-acp-agent": (reference) => machineAcpAgentPage(core, reference),
    "machine-usage-prices": (reference) => machineUsagePricesPage(core, reference),
    "machine-usage-price": (reference) => machineUsagePricePage(core, reference),
    "machine-import": (reference) => machineImportPage(core, reference),
    "machine-work": (reference) => machineWorkPage(core, reference),
    "machine-system": (reference) => machineSystemPage(core, reference),
    updates: () => updatesPage(core),
    hub: () => hubPage(core),
  };
  const open = new Map<string, { readonly page: SettingsPage; screens: number }>();

  const pageOf = (reference: PageReference) => open.get(keyOf(reference))?.page ?? null;

  return {
    source: (reference: PageReference): TopicSource<PageTopic> => {
      const key = keyOf(reference);
      const entry = open.get(key) ?? { page: pages[reference.page](reference), screens: 0 };
      return {
        read: () => {
          const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
          return wirePage(
            entry.page.read(),
            { cancelLabel: t("confirm.cancel"), changeFailed: t("change.failed") },
            entry.page.refresh !== undefined,
          );
        },
        subscribe: (changed) => {
          open.set(key, entry);
          entry.screens += 1;
          const stop = subscribeAll(
            [entry.page.subscribe, core.preferences.subscribePreferences, i18n.subscribe],
            changed,
          );
          return () => {
            stop();
            entry.screens -= 1;
            if (entry.screens === 0 && open.get(key) === entry) open.delete(key);
          };
        },
      };
    },
    /** What `change` does to a row as it stands now; null when the row does not offer it. */
    find: (
      reference: PageReference,
      rowId: string,
      change: RowChange,
    ): (() => RowAnswer | Promise<RowAnswer>) | null => {
      const page = pageOf(reference);
      return page === null ? null : findChange(page.read(), rowId, change);
    },
    refresh: async (reference: PageReference) => pageOf(reference)?.refresh?.(),
    search: (reference: PageReference, text: string) => pageOf(reference)?.search?.(text),
  };
}
