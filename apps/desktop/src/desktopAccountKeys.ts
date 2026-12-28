/**
 * desktopAccountKeys - This installation's identity in a Ryco account: its id,
 * its protected records and its keys in the security chip.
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
}

/**
 * Opens what this installation has for `origin`, or starts it.
 *
 * A security chip can lose its keys: a PC's TPM is cleared by some firmware
 * updates, or replaced with the mainboard. Everything the installation kept is
 * bound to those keys, so it starts over as a new one and the person signs in
 * again. Nothing else ever replaces a key.
 */
export async function openDesktopAccountKeys(input: {
  readonly origin: string;
  readonly variant: DesktopAuthorizationVariant;
  readonly directory: string;
  readonly protection: DesktopSecretProtection;
  readonly run: NativeSecurityHelperRunner;
  readonly platform?: NodeJS.Platform;
}): Promise<DesktopAccountKeys> {
  const { directory, protection, platform = process.platform } = input;
  const installation = createDesktopProtectedRecordStore({
    directory,
    namespace: desktopNativeInstallationNamespace(input.variant),
    protection,
    platform,
  });
  const open = async () => {
    const installationId = await getOrCreateDesktopInstallationId(installation);
    const store = {
      directory,
      namespace: desktopNativeSecurityNamespace(`${input.origin}\0${installationId}`),
      protection,
      platform,
    };
    return {
      namespace: store.namespace,
      keys: {
        installationId,
        records: createDesktopProtectedRecordStore(store),
        security: new DesktopNativeSecurityHelper({
          run: input.run,
          store: createDesktopNativeSecretStore(store),
          platform,
        }),
      },
    };
  };
  const { namespace, keys } = await open();
  if (!(await keys.security.signingKeyLost())) return keys;
  // The id first: without it the records below belong to nobody.
  await installation.delete(DESKTOP_INSTALLATION_RECORD);
  deleteDesktopProtectedRecords({ directory, namespace });
  return (await open()).keys;
}

/** Why this PC cannot hold an account's keys; `null` when it can. */
export async function checkDesktopAccountKeyHardware(
  run: NativeSecurityHelperRunner,
): Promise<DesktopHostedIdentityMissing | null> {
  const answer = await run({ operation: "hardware.check" }).catch(() => null);
  if (!isRecord(answer)) return "check-failed";
  if (answer.ok === true && answer.backing === "tpm") return null;
  return answer.error === "unavailable" ? "no-tpm" : "check-failed";
}
