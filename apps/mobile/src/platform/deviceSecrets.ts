import type { DeviceSecretStore } from "@ryco/mobile-core/platform/hubHost";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { sanitizeSecretKey } from "./secretKv";

/**
 * Distinct from the bearer stores by construction: they pass no options at all,
 * so nothing this service names can collide with anything they wrote.
 */
export const E2EE_KEYCHAIN_SERVICE = "ryco.e2ee.v1";

const UNAVAILABLE = "This device has no store for device-only secrets.";

/**
 * §6.3's storage class, which is a different attribute on each platform.
 *
 * iOS: `WHEN_UNLOCKED_THIS_DEVICE_ONLY` is both halves of the requirement in one
 * attribute — the item is readable only while the device is unlocked, and a
 * `ThisDeviceOnly` item is never placed in an encrypted backup, never restored
 * onto another device, and never synchronized to iCloud Keychain. It is refused
 * outright when it is not a number: the library's iOS default is `.whenUnlocked`,
 * which is NOT this-device-only, so a dropped constant would write private key
 * material into an item that backup and device transfer carry while looking like
 * it had asked for something stronger.
 *
 * Android: `keychainAccessible` IS AN iOS-ONLY OPTION and the constant that names
 * it is an iOS-only native constant — the Android module declares none, so
 * `SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY` is `undefined` there and requiring
 * it would refuse every E2EE operation on the platform. Android's half of §6.3 is
 * the non-exportable keystore key plus the backup and device-transfer exclusion
 * in `plugins/withAndroidSecureStoreBackupExclusion.cjs`.
 *
 * Anything else is refused. §6.3's only other row is web, whose private-key home
 * is process memory and which has no durable store at all.
 *
 * Read on first use rather than at module scope, because the constant comes from
 * the native module — and rebuilt on every call rather than cached, so a class
 * this file could not assert once is never assumed later.
 */
function storeOptions(): SecureStore.SecureStoreOptions {
  if (Platform.OS === "android") return { keychainService: E2EE_KEYCHAIN_SERVICE };
  if (Platform.OS !== "ios") throw new Error(UNAVAILABLE);
  const keychainAccessible = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY;
  if (typeof keychainAccessible !== "number") throw new Error(UNAVAILABLE);
  return { keychainService: E2EE_KEYCHAIN_SERVICE, keychainAccessible };
}

/** The three library calls this makes, each with the options §6.3 requires. */
export interface DeviceSecretLibrary {
  readonly getItemAsync: (
    key: string,
    options: SecureStore.SecureStoreOptions,
  ) => Promise<string | null>;
  readonly setItemAsync: (
    key: string,
    value: string,
    options: SecureStore.SecureStoreOptions,
  ) => Promise<void>;
  readonly deleteItemAsync: (key: string, options: SecureStore.SecureStoreOptions) => Promise<void>;
}

/**
 * Expo's side of the relay-E2EE namespace; its key set, first-run marker and bounded errors are
 * `@ryco/mobile-core/platform/e2eeSecureStore`'s. Its names are fixed points of
 * `sanitizeSecretKey`, which `deviceSecrets.test.ts` pins.
 */
export function createMobileDeviceSecrets(
  library: DeviceSecretLibrary = SecureStore,
): DeviceSecretStore {
  return {
    getItem: async (key) => await library.getItemAsync(sanitizeSecretKey(key), storeOptions()),
    setItem: async (key, value) =>
      await library.setItemAsync(sanitizeSecretKey(key), value, storeOptions()),
    removeItem: async (key) =>
      await library.deleteItemAsync(sanitizeSecretKey(key), storeOptions()),
  };
}

export const mobileDeviceSecrets = createMobileDeviceSecrets();
