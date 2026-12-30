import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import {
  combineCrashLogs,
  formatCrashReport,
  isCrashHistoryIncomplete,
} from "../../../diagnostics/crashLogModel.ts";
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
  const { appVersion, buildNumber = null, variant } = platform.hub.build();
  return {
    read: () => {
      const snapshot = i18n.getSnapshot();
      const t = i18n.translator(snapshot, mobileSettingsMessages);
      const format = localeFormatters(snapshot.selection);
      const stored = crashLog.read();
      // Nothing of this app updates itself, so there is no log of failed starts either.
      const history = combineCrashLogs(stored ?? { status: "read", records: [] }, {
        status: "disabled",
      });
      const crashes = history.records;
      const incomplete = isCrashHistoryIncomplete(history);
      // Every record was redacted when it was written (`crashLog.ts`).
      const report = formatCrashReport(history, {
        version: appVersion,
        variant,
        buildNumber,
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
                : incomplete
                  ? [
                      plainRow({
                        id: "unreadable",
                        label: t("diagnostics.appLogUnreadable"),
                        detail: t("diagnostics.unreadableDetail"),
                      }),
                    ]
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
                // A damaged file can still be cleared.
                isEnabled: crashes.length > 0 || incomplete,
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
