import { useNavigation } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { AppText as Text } from "../../components/AppText";
import { showConfirmDialog } from "../../components/ConfirmDialogHost";
import { ErrorBanner } from "../../components/ErrorBanner";
import { useTranslation, type Translator } from "../../i18n";
import { changeHubProfile } from "@ryco/mobile-core/features/hub/model/changeHub";
import {
  buildHubDomainResetPlan,
  createHubProfile,
  hydrateMobileHubProfile,
  readCachedMobileHubProfile,
  type HubProfile,
} from "@ryco/mobile-core/hostedHub/hubProfile";
import { isMobileDevelopmentBuild, readMobileHostedConfig } from "../../platform/config";
import {
  openHostedSignInPreview,
  resolveHostedSignInPreviewUrl,
} from "../../platform/hostedSignInPreview";
import { mobileKV } from "../../platform/kv";
import { useHostedModeAvailable } from "../hostedHub/useHostedMode";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { HubDomainEditor } from "./HubDomainEditor";

type SettingsTranslator = Translator<typeof mobileSettingsMessages.source>;

function compatibilityLabel(
  profile: HubProfile | null,
  usesBuildDefault: boolean,
  t: SettingsTranslator,
): string {
  if (profile?.compatibility.status === "compatible") return t("hub.compatible");
  if (profile?.compatibility.status === "incompatible") return t("hub.needsAttention");
  return usesBuildDefault ? t("hub.buildConfigured") : t("hub.notChecked");
}

function accountLabel(
  profile: HubProfile | null,
  hostedAvailable: boolean,
  t: SettingsTranslator,
): string | undefined {
  if (profile === null) return t("hub.notConfigured");
  return hostedAvailable ? undefined : t("hub.unavailable");
}

export function SettingsHubRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const navigation = useNavigation();
  const hostedAvailable = useHostedModeAvailable();
  const buildConfig = useMemo(readMobileHostedConfig, []);
  const development = isMobileDevelopmentBuild();
  const [storedProfile, setStoredProfile] = useState<HubProfile | null>(
    () => readCachedMobileHubProfile() ?? null,
  );
  const [editorVisible, setEditorVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildProfile = useMemo(
    () =>
      buildConfig
        ? createHubProfile({
            origin: buildConfig.hubOrigin,
            // oxlint-disable-next-line ryco/no-untranslated-text -- the product name, stored with the profile
            label: "Ryco Hub",
            allowInsecure: development,
          })
        : null,
    [buildConfig, development],
  );
  const profile = storedProfile ?? buildProfile;
  const previewUrl = resolveHostedSignInPreviewUrl({
    developmentBuild: development,
    hostedModeAvailable: hostedAvailable,
    profile,
  });
  useEffect(() => {
    let active = true;
    void hydrateMobileHubProfile(mobileKV).then((next) => {
      if (active) setStoredProfile(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const openSignInPreview = async () => {
    if (previewUrl === null || previewBusy) return;
    setPreviewBusy(true);
    setError(null);
    try {
      await openHostedSignInPreview(previewUrl);
    } catch {
      setError(t("hub.previewFailed"));
    } finally {
      setPreviewBusy(false);
    }
  };

  const replaceProfile = (nextProfile: HubProfile | null) => {
    const plan = buildHubDomainResetPlan(profile?.origin ?? null, nextProfile?.origin ?? null);
    const run = async () => {
      setBusy(true);
      setError(null);
      try {
        await changeHubProfile({
          kv: mobileKV,
          fromOrigin: profile?.origin ?? null,
          next: nextProfile,
        });
        setStoredProfile(nextProfile);
        setEditorVisible(false);
      } catch {
        setError(t("hub.changeFailed"));
      } finally {
        setBusy(false);
      }
    };

    if (!plan) {
      void run();
      return;
    }
    showConfirmDialog({
      title: plan.confirmation.title,
      message: plan.confirmation.message,
      confirmText: plan.confirmation.confirmText,
      destructive: true,
      onConfirm: () => void run(),
    });
  };

  return (
    <>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-screen"
        contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
      >
        {error ? (
          <View className="mx-5 mt-4">
            <ErrorBanner message={error} />
          </View>
        ) : null}

        <SettingsSection title={t("hub.title")}>
          <SettingsRow
            first
            label={t("hub.domain")}
            value={profile?.origin ?? t("hub.notConfigured")}
            disabled={busy}
            onPress={() => setEditorVisible(true)}
          />
          <SettingsRow
            label={t("hub.compatibility")}
            value={compatibilityLabel(profile, storedProfile === null && buildConfig !== null, t)}
          />
        </SettingsSection>

        <SettingsSection title={t("hub.accountAndSecurity")}>
          <SettingsRow
            first
            label={t("hub.account")}
            value={accountLabel(profile, hostedAvailable, t)}
            disabled={!hostedAvailable || busy || previewBusy}
            onPress={() => navigation.navigate("SettingsAccount" as never)}
          />
          {previewUrl ? (
            <SettingsRow
              label={t("hub.preview")}
              value={previewBusy ? t("hub.opening") : t("hub.simulator")}
              disabled={busy || previewBusy}
              onPress={() => void openSignInPreview()}
            />
          ) : null}
        </SettingsSection>

        {profile?.compatibility.status === "compatible" && !hostedAvailable ? (
          <Text className="mt-2 px-5 font-sans text-xs leading-relaxed text-foreground-muted">
            {previewUrl ? t("hub.noHardwareKeyWithPreview") : t("hub.noHardwareKey")}
          </Text>
        ) : null}
      </ScrollView>

      <HubDomainEditor
        visible={editorVisible}
        currentProfile={profile}
        buildOrigin={buildConfig?.hubOrigin ?? null}
        allowInsecure={development}
        onDismiss={() => setEditorVisible(false)}
        onSave={replaceProfile}
        onUseBuildDefault={storedProfile && buildConfig ? () => replaceProfile(null) : null}
      />
    </>
  );
}
