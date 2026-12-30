import { sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";
import type {
  HostedAccountActionStatus,
  HostedAccountE2eeDevice,
  HostedAccountOutcome,
} from "@ryco/client-runtime/authorization";
import {
  accountE2eeDeviceFacts,
  accountE2eeDeviceStatusLabel,
  accountE2eeDeviceSummary,
  type AccountE2eeDeviceFact,
} from "@ryco/client-runtime/machineAccess/accountE2eeDevices";

/**
 * The Hub account's encrypted (native E2EE) devices, as the account screen
 * lists them: the same rows, facts and actions as the web's Encrypted devices
 * section. The Hub keeps the directory; renaming and revoking go through the
 * shared account controller, which re-reads it after each change.
 */

type DeviceText = Translator<typeof settingsAccountMessages.source>;
const english: DeviceText = sourceTranslator(settingsAccountMessages);

export type EncryptedDeviceDirectoryStatus = "idle" | "loading" | "ready" | "stale";

export interface EncryptedDeviceRow {
  readonly key: string;
  readonly device: HostedAccountE2eeDevice;
  readonly title: string;
  readonly detail: string;
  readonly statusLabel: string;
  readonly active: boolean;
  readonly facts: ReadonlyArray<AccountE2eeDeviceFact>;
  /** Rename and Revoke exist only for an active enrollment, and not while another change runs. */
  readonly canChange: boolean;
}

export interface EncryptedDevicesView {
  readonly rows: ReadonlyArray<EncryptedDeviceRow>;
  readonly empty: { readonly title: string; readonly detail: string } | null;
  readonly notice: string | null;
  readonly loading: boolean;
  readonly refreshDisabled: boolean;
  readonly renaming: boolean;
  readonly revoking: boolean;
}

export function deriveEncryptedDevicesView(input: {
  readonly devices: ReadonlyArray<HostedAccountE2eeDevice>;
  readonly t?: DeviceText;
  readonly status: EncryptedDeviceDirectoryStatus;
  readonly actionStatus: HostedAccountActionStatus;
  readonly formatTime: (epochMs: number) => string;
}): EncryptedDevicesView {
  const t = input.t ?? english;
  const busy = input.actionStatus !== "idle";
  const loading = input.status === "loading";
  const rows = input.devices.map((device): EncryptedDeviceRow => {
    const active = device.status === "active";
    return {
      key: `${device.enrollmentId}:${String(device.enrollmentRevision)}`,
      device,
      title: device.deviceLabel,
      detail: accountE2eeDeviceSummary(device, t),
      statusLabel: accountE2eeDeviceStatusLabel(device, t),
      active,
      facts: accountE2eeDeviceFacts(device, input.formatTime, t),
      canChange: active && !busy,
    };
  });
  return {
    rows,
    empty:
      rows.length > 0
        ? null
        : {
            title: loading ? t("e2ee.loading") : t("e2ee.empty.title"),
            detail: t("e2ee.empty.description"),
          },
    notice:
      input.status !== "stale" ? null : rows.length > 0 ? t("e2ee.stale") : t("e2ee.empty.stale"),
    loading,
    refreshDisabled: busy || loading,
    renaming: input.actionStatus === "renaming-e2ee-device",
    revoking: input.actionStatus === "revoking-e2ee-device",
  };
}

export function revokeEncryptedDeviceConfirm(deviceLabel: string, t: DeviceText = english) {
  return {
    title: t("e2ee.revokeDialog.title"),
    message: t("e2ee.revokeDialog.description", { device: deviceLabel }),
    confirmText: t("e2ee.revokeDialog.confirm"),
  } as const;
}

export const RENAME_ENCRYPTED_DEVICE_COPY = {
  title: english("e2ee.renameDialog.title"),
  description: english("e2ee.renameDialog.description"),
} as const;

/**
 * Turns a refused account action into a rejection, for a sheet that reports a
 * failed save by catching. The refusal's own message is on the account screen.
 */
export function requireCommitted(outcome: HostedAccountOutcome, t: DeviceText = english): void {
  if (outcome.status !== "committed") {
    throw new Error(outcome.errorMessage ?? t("e2ee.refused"));
  }
}
