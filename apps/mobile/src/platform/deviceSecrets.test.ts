import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// A sentinel rather than the real constant: the E2EE store must pass THE
// library's `WHEN_UNLOCKED_THIS_DEVICE_ONLY` value through, and comparing two
// copies of the same literal would pass even if the option were dropped.
//
// Mutable, because the two things this suite has to be able to present are a
// runtime where the constant is missing (`undefined`, which is what the whole
// Android module set looks like from JavaScript and what a stripped iOS native
// module looks like) and a platform that is not iOS.
const { WHEN_UNLOCKED_THIS_DEVICE_ONLY, library, platform } = vi.hoisted(() => {
  const accessible = 0xd;
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: accessible,
    library: { accessible: accessible as number | undefined },
    platform: { OS: "ios" as "ios" | "android" | "web" },
  };
});

vi.mock("expo-secure-store", () => ({
  get WHEN_UNLOCKED_THIS_DEVICE_ONLY() {
    return library.accessible;
  },
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("react-native", () => ({ Platform: platform }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import {
  createE2eeSecureStore,
  E2EE_AGREEMENT_SECRET_KEY,
  E2EE_INSTALL_MARKER_KEY,
  E2EE_SECURE_STORE_KEYS,
  E2eeSecureStoreError,
} from "@ryco/mobile-core/platform/e2eeSecureStore";
import { HOSTED_SESSION_TOKEN_KEY } from "@ryco/mobile-core/platform/sessionCredentials";

import {
  createMobileDeviceSecrets,
  E2EE_KEYCHAIN_SERVICE,
  type DeviceSecretLibrary,
} from "./deviceSecrets";
import { createMobileSecretKV, sanitizeSecretKey } from "./secretKv";

interface Call {
  readonly operation: "get" | "set" | "delete";
  readonly key: string;
  readonly options: unknown;
}

/** The core's store over this adapter, on an installation whose first-run marker is set. */
function harness() {
  const calls: Call[] = [];
  const entries = new Map<string, string>();
  const library: DeviceSecretLibrary = {
    getItemAsync: async (key, options) => {
      calls.push({ operation: "get", key, options });
      return entries.get(key) ?? null;
    },
    setItemAsync: async (key, value, options) => {
      calls.push({ operation: "set", key, options });
      entries.set(key, value);
    },
    deleteItemAsync: async (key, options) => {
      calls.push({ operation: "delete", key, options });
      entries.delete(key);
    },
  };
  const store = createE2eeSecureStore({
    store: createMobileDeviceSecrets(library),
    kv: { getItem: async () => "1", setItem: async () => undefined },
  });
  return { calls, entries, store };
}

afterEach(() => {
  library.accessible = WHEN_UNLOCKED_THIS_DEVICE_ONLY;
  platform.OS = "ios";
});

describe("E2EE keychain namespace (§6.3 storage class)", () => {
  it("writes with a this-device-only class and its own keychain service", async () => {
    const { calls, store } = harness();

    await store.set(E2EE_AGREEMENT_SECRET_KEY, "secret");

    expect(calls).toEqual([
      {
        operation: "set",
        key: E2EE_AGREEMENT_SECRET_KEY,
        options: {
          keychainService: E2EE_KEYCHAIN_SERVICE,
          keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        },
      },
    ]);
  });

  it("never passes requireAuthentication on any operation", async () => {
    // expo-secure-store folds `requireAuthentication` into a `.biometryCurrentSet`
    // access control, so enrolling a new fingerprint would destroy the agreement
    // key and every pin taken against it.
    const { calls, store } = harness();

    await store.set(E2EE_AGREEMENT_SECRET_KEY, "secret");
    await store.get(E2EE_AGREEMENT_SECRET_KEY);
    await store.remove(E2EE_AGREEMENT_SECRET_KEY);

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.options).not.toHaveProperty("requireAuthentication");
      expect(call.options).not.toHaveProperty("authenticationPrompt");
    }
  });

  it("reads and deletes under the same service it wrote under", async () => {
    // iOS resolves a keychain item by `kSecAttrService`; a read or a delete under
    // the default service would silently miss the item entirely.
    const { calls, store } = harness();

    await store.get(E2EE_AGREEMENT_SECRET_KEY);
    await store.remove(E2EE_AGREEMENT_SECRET_KEY);

    for (const call of calls) {
      expect(call.options).toMatchObject({ keychainService: E2EE_KEYCHAIN_SERVICE });
    }
  });

  it("refuses on iOS when the accessibility constant is missing, without reaching the store", async () => {
    // expo-secure-store's iOS default is `.whenUnlocked` — NOT this-device-only —
    // so a stripped native module, an upgrade that renamed the constant, or any
    // build where it resolves `undefined` would put the static X25519 agreement
    // secret into an item that encrypted backups carry and another device can
    // restore. §6.3 forbids exactly that, so the refusal is the only outcome.
    library.accessible = undefined;
    const { calls, store } = harness();

    for (const operation of [
      () => store.get(E2EE_AGREEMENT_SECRET_KEY),
      () => store.set(E2EE_AGREEMENT_SECRET_KEY, "secret"),
      () => store.remove(E2EE_AGREEMENT_SECRET_KEY),
      () => store.destroy(),
    ]) {
      await expect(operation()).rejects.toBeInstanceOf(E2eeSecureStoreError);
    }
    expect(calls).toHaveLength(0);
  });

  it("writes on Android, where the accessibility option is iOS-only", async () => {
    // `keychainAccessible` is `@platform ios` and the Android native module
    // declares no constants at all, so `WHEN_UNLOCKED_THIS_DEVICE_ONLY` is
    // `undefined` there. Requiring it would refuse every E2EE operation on the
    // platform — no agreement key, no §7.4 certificate, ever. Android's half of
    // §6.3 is the keystore key plus the backup exclusion config plugin.
    platform.OS = "android";
    library.accessible = undefined;
    const { calls, entries, store } = harness();

    await store.set(E2EE_AGREEMENT_SECRET_KEY, "secret");
    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).resolves.toBe("secret");

    expect(entries.get(E2EE_AGREEMENT_SECRET_KEY)).toBe("secret");
    for (const call of calls) {
      expect(call.options).toEqual({ keychainService: E2EE_KEYCHAIN_SERVICE });
      expect(call.options).not.toHaveProperty("keychainAccessible");
    }
  });

  it("refuses on any platform §6.3 gives no durable private-key home", async () => {
    // §6.3's only other row is web, whose private-key home is process memory.
    platform.OS = "web";
    const { calls, store } = harness();

    await expect(store.set(E2EE_AGREEMENT_SECRET_KEY, "secret")).rejects.toBeInstanceOf(
      E2eeSecureStoreError,
    );
    expect(calls).toHaveLength(0);
  });

  it("uses key names that survive sanitizeSecretKey unchanged", () => {
    // `sanitizeSecretKey` escapes everything outside `[A-Za-z0-9.-]`, including
    // `_` as `_005f`. A name that needed escaping would still work, but the
    // stored name would stop matching the constant, so both are pinned here.
    for (const key of [...E2EE_SECURE_STORE_KEYS, E2EE_INSTALL_MARKER_KEY]) {
      expect(sanitizeSecretKey(key)).toBe(key);
      expect(key).toMatch(/^[A-Za-z0-9.-]+$/);
    }
  });

  it("leaves the bearer-token store's call sites untouched", async () => {
    // iOS `SecItemUpdate` sends only `kSecValueData`, so adding options to the
    // SHARED store would leave every already-written token in its old
    // accessibility class while new writes got the new one. The bearer store
    // must therefore keep passing no options at all — which is also what makes
    // its service distinct from the E2EE one.
    const calls: unknown[][] = [];
    const secretKV = createMobileSecretKV({
      getItemAsync: async (...args: unknown[]) => {
        calls.push(args);
        return null;
      },
      setItemAsync: async (...args: unknown[]) => {
        calls.push(args);
      },
      deleteItemAsync: async (...args: unknown[]) => {
        calls.push(args);
      },
    });

    await secretKV.set(HOSTED_SESSION_TOKEN_KEY, "token");
    await secretKV.get("env:local");
    await secretKV.remove("env:local");

    expect(calls).toEqual([
      [sanitizeSecretKey(HOSTED_SESSION_TOKEN_KEY), "token"],
      [sanitizeSecretKey("env:local")],
      [sanitizeSecretKey("env:local")],
    ]);
  });
});
