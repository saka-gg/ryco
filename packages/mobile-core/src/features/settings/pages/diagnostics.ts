import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { appCrashRecords, formatCrashReport } from "../../../diagnostics/crashLogModel.ts";
import {
  buttonRow,
  copyRow,
  noteRow,
  plainRow,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/** Recent crashes, kept on this phone and copied only on request. */
export function diagnosticsPage({ platform, settings }: SettingsCore): SettingsPage {
  const { crashLog } = settings;
  const { appVersion, variant } = platform.hub.build();
  return {
    read: () => {
      const snapshot = i18n.getSnapshot();
      const t = i18n.translator(snapshot, mobileSettingsMessages);
      const format = localeFormatters(snapshot.selection);
      const stored = crashLog.read();
      const crashes = appCrashRecords(stored ?? []).toReversed();
      // Every record was redacted when it was written (`crashLog.ts`).
      const report = formatCrashReport(crashes, {
        version: appVersion,
        build: variant,
        // Nothing of this app updates itself between releases.
        updateId: null,
        channel: null,
        runtimeVersion: null,
        emergencyLaunchReason: null,
      });
      return {
        title: t("list.diagnostics"),
        footer: t("diagnostics.footerNative"),
        sections: [
          {
            id: "crashes",
            title: t("diagnostics.recentCrashes"),
            rows:
              stored === null
                ? [noteRow("reading", t("diagnostics.reading"), { isBusy: true })]
                : crashes.length === 0
                  ? [plainRow({ id: "none", label: t("diagnostics.noCrashes") })]
                  : crashes.map((crash, index) =>
                      plainRow({
                        id: `crash.${crash.timestamp}.${index}`,
                        label: crash.description,
                        detail: t("diagnostics.crashWhileRunning", {
                          when: format.date(crash.timestamp, "dateTime"),
                        }),
                      }),
                    ),
          },
          {
            id: "report",
            title: t("diagnostics.report"),
            rows: [
              copyRow({
                id: "copy",
                label: t("diagnostics.copyReport"),
                detail: t("diagnostics.copyReportDetailNative"),
                isEnabled: stored !== null,
                text: report,
              }),
              buttonRow({
                id: "clear",
                label: t("diagnostics.clear"),
                isDestructive: true,
                isEnabled: crashes.length > 0,
                act: crashLog.clear,
              }),
            ],
          },
        ],
      };
    },
    subscribe: (changed) => {
      const stop = crashLog.subscribe(changed);
      void crashLog.load();
      return stop;
    },
  };
}
