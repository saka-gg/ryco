import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useCallback, useEffect, useState } from "react";
import { ScrollView } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import type { LocaleFormatters } from "@ryco/client-runtime/i18n/format";

import { AppText as Text } from "../../components/AppText";
import { useLocaleFormatters, useTranslation, type Translator } from "../../i18n";
import {
  combineCrashLogs,
  type CrashHistory,
  type CrashRecord,
  formatCrashReport,
  isCrashHistoryIncomplete,
  readAppCrashLog,
  readStartupCrashLog,
} from "@ryco/mobile-core/diagnostics/crashLogModel";
import { fatalErrorFileStore } from "../../diagnostics/fatalErrorStore";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

/** expo-updates keeps its log about a day; asking for a week costs nothing. */
const UPDATES_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

async function readCrashes(): Promise<CrashHistory> {
  const startup = await readStartupCrashLog({
    enabled: Updates.isEnabled,
    readEntries: () => Updates.readLogEntriesAsync(UPDATES_LOG_MAX_AGE_MS),
  });
  const app = readAppCrashLog(() => fatalErrorFileStore().read(), Date.now());
  return combineCrashLogs(app, startup);
}

function crashLabel(
  record: CrashRecord,
  t: Translator<typeof mobileSettingsMessages.source>,
  format: LocaleFormatters,
): string {
  const when = format.date(record.timestamp, "dateTime");
  return record.source === "startup"
    ? t("diagnostics.crashAtStartup", { when })
    : t("diagnostics.crashWhileRunning", { when });
}

/** Settings > About > Diagnostics: recent crashes, kept on this device, copied only on request. */
export function SettingsDiagnosticsRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const format = useLocaleFormatters();
  // Null until both logs were tried.
  const [history, setHistory] = useState<CrashHistory | null>(null);
  const reload = useCallback(() => {
    void readCrashes().then(setHistory);
  }, []);
  useEffect(reload, [reload]);

  const report = (read: CrashHistory) =>
    formatCrashReport(read, {
      version: Constants.expoConfig?.version ?? "unknown",
      variant: Constants.expoConfig?.extra?.appVariant ?? "production",
      // Android's constants carry no version code.
      buildNumber: Constants.platform?.ios?.buildNumber ?? null,
      updateId: Updates.updateId ?? null,
      channel: Updates.channel ?? null,
      runtimeVersion: Updates.runtimeVersion ?? null,
      emergencyLaunchReason: Updates.isEmergencyLaunch ? Updates.emergencyLaunchReason : null,
    });

  const incomplete = history !== null && isCrashHistoryIncomplete(history);

  const clear = () => {
    try {
      fatalErrorFileStore().clear();
    } catch {
      // Nothing to clear.
    }
    void Updates.clearLogEntriesAsync()
      .catch(() => undefined)
      .then(reload);
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
    >
      {Updates.isEmergencyLaunch ? (
        <SettingsSection title={t("diagnostics.thisLaunch")}>
          <SettingsRow
            first
            label={t("diagnostics.emergencyLaunch")}
            detail={Updates.emergencyLaunchReason ?? t("diagnostics.emergencyLaunchDetail")}
          />
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("diagnostics.recentCrashes")}>
        {history === null ? (
          <SettingsRow first label={t("diagnostics.reading")} />
        ) : (
          <>
            {history.app === "unavailable" ? (
              <SettingsRow
                first
                label={t("diagnostics.appLogUnreadable")}
                detail={t("diagnostics.unreadableDetail")}
              />
            ) : null}
            {history.startup === "unavailable" ? (
              <SettingsRow
                first={history.app !== "unavailable"}
                label={t("diagnostics.startupLogUnreadable")}
                detail={t("diagnostics.unreadableDetail")}
              />
            ) : null}
            {history.records.map((record, index) => (
              <SettingsRow
                key={`${record.timestamp}-${index}`}
                first={index === 0 && !incomplete}
                label={record.description}
                detail={crashLabel(record, t, format)}
              />
            ))}
            {history.records.length === 0 && !incomplete ? (
              <SettingsRow
                first
                label={t("diagnostics.noCrashes")}
                {...(history.startup === "disabled"
                  ? { detail: t("diagnostics.startupLogOff") }
                  : {})}
              />
            ) : null}
          </>
        )}
      </SettingsSection>

      <SettingsSection title={t("diagnostics.report")}>
        <SettingsRow
          first
          label={t("diagnostics.copyReport")}
          detail={t("diagnostics.copyReportDetail")}
          disabled={history === null}
          onPress={() => {
            if (history) copyTextWithHaptic(report(history), { target: "crash report" });
          }}
        />
        <SettingsRow
          label={t("diagnostics.clear")}
          destructive
          // A log that cannot be read can still be cleared, which replaces a damaged file.
          disabled={history === null || (history.records.length === 0 && !incomplete)}
          onPress={clear}
        />
      </SettingsSection>

      <Text className="mx-5 mt-2 font-sans text-xs leading-4 text-foreground-muted">
        {t("diagnostics.footer")}
      </Text>
    </ScrollView>
  );
}
