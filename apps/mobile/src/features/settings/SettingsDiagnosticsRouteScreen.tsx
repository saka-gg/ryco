import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useCallback, useEffect, useState } from "react";
import { ScrollView } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import type { LocaleFormatters } from "@ryco/client-runtime/i18n/format";

import { AppText as Text } from "../../components/AppText";
import { useLocaleFormatters, useTranslation, type Translator } from "../../i18n";
import {
  appCrashRecords,
  type CrashRecord,
  formatCrashReport,
  mergeCrashRecords,
  parseStartupCrashRecords,
} from "@ryco/mobile-core/diagnostics/crashLogModel";
import { parseFatalErrorRecords } from "@ryco/mobile-core/diagnostics/fatalErrorRecorder";
import { fatalErrorFileStore } from "../../diagnostics/fatalErrorStore";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

/** expo-updates keeps its log about a day; asking for a week costs nothing. */
const UPDATES_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

async function readCrashes(): Promise<ReadonlyArray<CrashRecord>> {
  // Rejects while over-the-air updates are off; the app's own records still count.
  const startup = await Updates.readLogEntriesAsync(UPDATES_LOG_MAX_AGE_MS).then(
    parseStartupCrashRecords,
    () => [],
  );
  let app: ReadonlyArray<CrashRecord> = [];
  try {
    app = appCrashRecords(parseFatalErrorRecords(fatalErrorFileStore().read(), Date.now()));
  } catch {
    app = [];
  }
  return mergeCrashRecords(app, startup);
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
  const [records, setRecords] = useState<ReadonlyArray<CrashRecord> | null>(null);
  const reload = useCallback(() => {
    void readCrashes().then(setRecords);
  }, []);
  useEffect(reload, [reload]);

  const report = () =>
    formatCrashReport(records ?? [], {
      version: Constants.expoConfig?.version ?? "unknown",
      build: Constants.expoConfig?.extra?.appVariant ?? "production",
      updateId: Updates.updateId ?? null,
      channel: Updates.channel ?? null,
      runtimeVersion: Updates.runtimeVersion ?? null,
      emergencyLaunchReason: Updates.isEmergencyLaunch ? Updates.emergencyLaunchReason : null,
    });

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
        {records === null ? (
          <SettingsRow first label={t("diagnostics.reading")} />
        ) : records.length === 0 ? (
          <SettingsRow first label={t("diagnostics.noCrashes")} />
        ) : (
          records.map((record, index) => (
            <SettingsRow
              key={`${record.timestamp}-${index}`}
              first={index === 0}
              label={record.description}
              detail={crashLabel(record, t, format)}
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection title={t("diagnostics.report")}>
        <SettingsRow
          first
          label={t("diagnostics.copyReport")}
          detail={t("diagnostics.copyReportDetail")}
          onPress={() => copyTextWithHaptic(report(), { target: "crash report" })}
        />
        <SettingsRow
          label={t("diagnostics.clear")}
          destructive
          disabled={records === null || records.length === 0}
          onPress={clear}
        />
      </SettingsSection>

      <Text className="mx-5 mt-2 font-sans text-xs leading-4 text-foreground-muted">
        {t("diagnostics.footer")}
      </Text>
    </ScrollView>
  );
}
