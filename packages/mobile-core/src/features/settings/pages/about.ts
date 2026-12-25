import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { openRow, plainRow, type SettingsCore, type SettingsPage } from "../page.ts";

export function aboutPage({ platform }: SettingsCore): SettingsPage {
  const { appVersion, variant } = platform.hub.build();
  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      return {
        title: t("list.about"),
        sections: [
          {
            id: "app",
            title: "Ryco",
            rows: [
              plainRow({ id: "version", label: t("about.version"), value: appVersion }),
              plainRow({
                id: "build",
                label: t("about.build"),
                value: t(`about.build.${variant}`),
              }),
            ],
          },
          {
            id: "information",
            title: t("about.information"),
            rows: [
              openRow({
                id: "diagnostics",
                label: t("list.diagnostics"),
                value: t("about.onDevice"),
                target: { kind: "route", route: "diagnostics" },
              }),
              plainRow({
                id: "privacy",
                label: t("about.privacy"),
                detail: t("about.privacyValue"),
              }),
              openRow({
                id: "licenses",
                label: t("about.licenses"),
                target: { kind: "route", route: "licenses" },
              }),
            ],
          },
        ],
      };
    },
    subscribe: () => () => undefined,
  };
}
