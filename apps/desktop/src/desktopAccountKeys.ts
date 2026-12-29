/**
 * desktopAccountKeys - This installation's identity in a Ryco account: its id,
 * its protected records and its keys.
 *
 * @module desktopAccountKeys
 */
import type { DesktopHostedIdentityMissing } from "@ryco/contracts";
import { isRecord } from "@ryco/shared/unknownValue";

import {
  DESKTOP_INSTALLATION_RECORD,
  getOrCreateDesktopInstallationId,
} from "./hostedCredentials.ts";
import type { DesktopAuthorizationVariant } from "./nativeAuthorization.ts";
import { createDesktopNativeSecretStore } from "./nativeSecretStore.ts";
import {
  desktopNativeInstallationNamespace,
  DesktopNativeSecurityHelper,
  desktopNativeSecurityNamespace,
  type DesktopKeyCustody,
  type NativeSecurityHelperRunner,
} from "./nativeSecurityHelper.ts";
import {
  createDesktopProtectedRecordStore,
  type DesktopProtectedRecordStore,
  type DesktopSecretProtection,
  deleteDesktopProtectedRecords,
} from "./protectedRecordStore.ts";

export interface DesktopAccountKeys {
  readonly installationId: Awaited<ReturnType<typeof getOrCreateDesktopInstallationId>>;
  readonly records: DesktopProtectedRecordStore;
  readonly security: DesktopNativeSecurityHelper;
  /** Ends this installation: its keys, its records and its id. */
  readonly forget: () => Promise<void>;
}

/**
 * Opens what this installation has for `origin`, or starts it.
 *
 * A security chip can lose its keys: a PC's TPM is cleared by some firmware
 * updates, or replaced with the mainboard. Everything the installation kept is
 * bound to those keys, so it starts over as a new one and the person signs in
 * again. Windows' own key store loses them when somebody empties it. Nothing
 * else ever replaces a key.
 */
export async function openDesktopAccountKeys(input: {
  readonly origin: string;
  readonly variant: DesktopAuthorizationVariant;
  readonly directory: string;
  readonly protection: DesktopSecretProtection;
  /** Where the keys live; `run` was made for the same (`createNativeSecurityHelperRunner`). */
  readonly custody: DesktopKeyCustody;
  readonly run: NativeSecurityHelperRunner;
  readonly platform?: NodeJS.Platform;
}): Promise<DesktopAccountKeys> {
  const { directory, protection, platform = process.platform } = input;
  const installation = createDesktopProtectedRecordStore({
    directory,
    namespace: desktopNativeInstallationNamespace(input.variant, input.custody),
    protection,
    platform,
  });
  const open = async (): Promise<DesktopAccountKeys> => {
    const installationId = await getOrCreateDesktopInstallationId(installation);
    const store = {
      directory,
      namespace: desktopNativeSecurityNamespace(`${input.origin}\0${installationId}`),
      protection,
      platform,
    };
    const security = new DesktopNativeSecurityHelper({
      run: input.run,
      store: createDesktopNativeSecretStore(store),
      custody: input.custody,
    });
    return {
      installationId,
      records: createDesktopProtectedRecordStore(store),
      security,
      forget: async () => {
        await security.forgetKeys();
        // The id first: without it the records below belong to nobody.
        await installation.delete(DESKTOP_INSTALLATION_RECORD);
        deleteDesktopProtectedRecords({ directory, namespace: store.namespace });
      },
    };
  };
  const keys = await open();
  if (!(await keys.security.signingKeyLost())) return keys;
  await keys.forget();
  return open();
}

/** Why this PC has no chip for an account's keys; `null` when it has one. */
export async function checkDesktopAccountKeyHardware(
  run: NativeSecurityHelperRunner,
): Promise<DesktopHostedIdentityMissing | null> {
  const answer = await run({ operation: "hardware.check" }).catch(() => null);
  if (!isRecord(answer)) return "check-failed";
  if (answer.ok === true && answer.backing === "tpm") return null;
  return answer.error === "unavailable" ? "no-tpm" : "check-failed";
}
