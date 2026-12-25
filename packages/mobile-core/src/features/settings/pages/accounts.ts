import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { buildProviderAccounts } from "../model/providerAccountsModel.ts";
import { openRow, plainRow, type SettingsCore, type SettingsPage } from "../page.ts";

/** Every connected machine's providers with their accounts. */
export function accountsPage({ settings }: SettingsCore): SettingsPage {
  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      const { nodes: environments, configs } = settings.machines.read();
      const { nodes, offline } = buildProviderAccounts({ environments, configs }, t);
      return {
        title: t("list.providerAccounts"),
        intro: t("accounts.intro"),
        footer: offline.length > 0 ? t("accounts.offline", { machines: offline.join(", ") }) : null,
        sections:
          nodes.length === 0
            ? [
                {
                  id: "none",
                  rows: [
                    plainRow({
                      id: "none",
                      label: t("accounts.noMachine"),
                      detail: t("accounts.noMachineDetail"),
                    }),
                  ],
                },
              ]
            : nodes.map((node) => ({
                id: node.environmentId,
                title: node.label,
                rows:
                  node.rows === null || node.rows.length === 0
                    ? [
                        plainRow({
                          id: `${node.environmentId}.empty`,
                          label: node.rows === null ? t("accounts.loading") : t("accounts.none"),
                        }),
                      ]
                    : node.rows.map((account) => {
                        const row = {
                          id: account.key,
                          label: account.displayName,
                          value: account.status,
                          detail: account.detail,
                        };
                        const { environmentId, instanceId } = account;
                        return account.canSignIn
                          ? openRow({
                              ...row,
                              target: { kind: "sign-in", environmentId, instanceId },
                            })
                          : plainRow(row);
                      }),
              })),
      };
    },
    subscribe: settings.machines.subscribe,
  };
}
