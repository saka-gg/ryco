import { NATIVE_E2EE_DEVICE_LABEL_MAX_CHARS } from "@ryco/contracts/native-e2ee";

import type { HostedAccountE2eeDevice } from "../authorization/types.ts";
import { settingsAccountMessages } from "../i18n/catalogs/en/settingsAccount.ts";
import { sourceTranslator, type Translator } from "../i18n/runtime.ts";

type DeviceText = Translator<typeof settingsAccountMessages.source>;
const english: DeviceText = sourceTranslator(settingsAccountMessages);

export const ACCOUNT_E2EE_TRUST_EXPLANATION = english("e2ee.trust");

const PLATFORM_LABELS = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  android: "Android",
};

/** What a device's row says under its name; one without a security chip says so there. */
export function accountE2eeDeviceSummary(
  device: HostedAccountE2eeDevice,
  t: DeviceText = english,
): string {
  return [
    device.platform === "ios" ? t("e2ee.ios") : PLATFORM_LABELS[device.platform],
    `Ryco ${device.appVersion}`,
    ...(device.reportedKeyBacking === "unavailable" ? [t("e2ee.backing.unavailable")] : []),
  ].join(" · ");
}

/** Web can report what a native client enrolled; it cannot remotely attest that claim. */
export function accountE2eeDeviceBackingLabel(
  device: HostedAccountE2eeDevice,
  t: DeviceText = english,
): string {
  return t("e2ee.backing", { backing: t(`e2ee.backing.${device.reportedKeyBacking}`) });
}

export function accountE2eeDeviceStatusLabel(
  device: HostedAccountE2eeDevice,
  t: DeviceText = english,
): string {
  return t(`e2ee.status.${device.status}`);
}

export function normalizeAccountE2eeDeviceLabel(value: string): string | null {
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= NATIVE_E2EE_DEVICE_LABEL_MAX_CHARS
    ? normalized
    : null;
}

export interface AccountE2eeDeviceFact {
  readonly label: string;
  readonly value: string;
  readonly fingerprint?: true;
}

export function accountE2eeDeviceFacts(
  device: HostedAccountE2eeDevice,
  formatTime: (value: number) => string,
  t: DeviceText = english,
): ReadonlyArray<AccountE2eeDeviceFact> {
  return [
    { label: t("e2ee.enrollment"), value: device.enrollmentId },
    {
      label: t("e2ee.identity"),
      value: device.identityFingerprint,
      fingerprint: true,
    },
    {
      label: t("e2ee.agreement"),
      value: device.agreementFingerprint,
      fingerprint: true,
    },
    {
      label: t("e2ee.keyBacking"),
      value: accountE2eeDeviceBackingLabel(device, t),
    },
    { label: t("e2ee.first"), value: formatTime(device.createdAt) },
    {
      label: t("e2ee.last"),
      value: device.lastUsedAt === null ? t("e2ee.unused") : formatTime(device.lastUsedAt),
    },
    ...(device.revokedAt === null
      ? []
      : [{ label: t("e2ee.status.revoked"), value: formatTime(device.revokedAt) }]),
  ];
}
