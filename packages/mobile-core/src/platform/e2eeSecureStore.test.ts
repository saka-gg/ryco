import { describe, expect, it } from "vite-plus/test";

import {
  createE2eeSecureStore,
  E2EE_ACCOUNT_ENROLLMENT_ID_KEY,
  E2EE_ACCOUNT_TRUST_DOCUMENT_KEY,
  E2EE_AGREEMENT_SECRET_KEY,
  E2EE_INSTALL_MARKER_KEY,
  E2EE_SECURE_STORE_KEYS,
  E2EE_TRUST_DOCUMENT_KEY,
  E2eeSecureStoreError,
} from "./e2eeSecureStore.ts";
import type { DeviceSecretStore } from "./hubHost.ts";

/** What a native keychain failure names, and no error of ours may. */
const KEYCHAIN_SERVICE = "ryco.e2ee.v1";

interface Call {
  readonly operation: "get" | "set" | "delete";
  readonly key: string;
}

/**
 * A stateful fake namespace, so a destroy really removes and a later read really
 * sees nothing. `resurrected` seeds material from a previous installation.
 */
function harness(
  overrides: {
    readonly marker?: string | null;
    readonly resurrected?: string;
    readonly onGet?: () => void;
    readonly onDelete?: () => void;
    readonly onMarkerWrite?: () => void;
  } = {},
) {
  const calls: Call[] = [];
  const entries = new Map<string, string>();
  if (overrides.resurrected !== undefined) {
    entries.set(E2EE_AGREEMENT_SECRET_KEY, overrides.resurrected);
  }
  const store: DeviceSecretStore = {
    getItem: async (key) => {
      calls.push({ operation: "get", key });
      overrides.onGet?.();
      return entries.get(key) ?? null;
    },
    setItem: async (key, value) => {
      calls.push({ operation: "set", key });
      entries.set(key, value);
    },
    removeItem: async (key) => {
      calls.push({ operation: "delete", key });
      overrides.onDelete?.();
      entries.delete(key);
    },
  };
  const marker = { value: overrides.marker ?? null };
  const kv = {
    getItem: async (key: string): Promise<string | null> =>
      key === E2EE_INSTALL_MARKER_KEY ? marker.value : null,
    setItem: async (key: string, value: string): Promise<void> => {
      overrides.onMarkerWrite?.();
      if (key === E2EE_INSTALL_MARKER_KEY) marker.value = value;
    },
  };
  return { calls, entries, marker, store: createE2eeSecureStore({ store, kv }) };
}

describe("device custody (§6.3 clone and restore prohibition)", () => {
  it("destroys the namespace before reading anything when the marker is absent", async () => {
    // A reinstall on iOS: the application container — and with it the marker — is
    // gone, but keychain generic-password items survive for the same bundle id.
    // Material that outlived its installation is restored material.
    const { calls, entries, marker, store } = harness({
      marker: null,
      resurrected: "a-previous-installations-agreement-key",
    });

    const value = await store.get(E2EE_AGREEMENT_SECRET_KEY);

    expect(calls.map((call) => call.operation)).toEqual([
      ...E2EE_SECURE_STORE_KEYS.map(() => "delete"),
      "get",
    ]);
    expect(calls.slice(0, E2EE_SECURE_STORE_KEYS.length).map((call) => call.key)).toEqual([
      ...E2EE_SECURE_STORE_KEYS,
    ]);
    // The only read is the caller's own, and it lands on an empty namespace:
    // nothing of the resurrected material was read, parsed, or returned.
    expect(value).toBeNull();
    expect(entries.size).toBe(0);
    expect(marker.value).toBe("1");
  });

  it("destroys even while a cross-signature would still be unexpired", async () => {
    // §6.3 forbids adopting restored material "even while its cross-signature
    // remains unexpired", so no validity check may short-circuit the destroy —
    // and none can, because nothing is read to decide.
    let readBeforeDestroy = false;
    const { calls, store } = harness({
      marker: null,
      resurrected: "unexpired-material",
      onDelete: () => {
        readBeforeDestroy ||= calls.some((call) => call.operation === "get");
      },
    });

    await store.get(E2EE_AGREEMENT_SECRET_KEY);

    expect(readBeforeDestroy).toBe(false);
    expect(calls[0]).toMatchObject({ operation: "delete", key: E2EE_AGREEMENT_SECRET_KEY });
  });

  it("runs the purge once, before every accessor, and not again", async () => {
    const { calls, store } = harness({ marker: null, resurrected: "old" });

    await store.get(E2EE_AGREEMENT_SECRET_KEY);
    await store.set(E2EE_AGREEMENT_SECRET_KEY, "fresh");
    await store.get(E2EE_AGREEMENT_SECRET_KEY);

    expect(calls.filter((call) => call.operation === "delete")).toHaveLength(
      E2EE_SECURE_STORE_KEYS.length,
    );
    expect(calls[0]?.operation).toBe("delete");
  });

  it("purges before a concurrent first read reaches the store", async () => {
    const { calls, store } = harness({ marker: null, resurrected: "old" });

    const [first, second] = await Promise.all([
      store.get(E2EE_AGREEMENT_SECRET_KEY),
      store.get(E2EE_AGREEMENT_SECRET_KEY),
    ]);

    expect(calls.filter((call) => call.operation === "delete")).toHaveLength(
      E2EE_SECURE_STORE_KEYS.length,
    );
    expect(calls[0]?.operation).toBe("delete");
    expect([first, second]).toEqual([null, null]);
  });

  it("skips the purge when the marker says this installation created the key", async () => {
    const { calls, store } = harness({ marker: "1", resurrected: "ours" });

    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).resolves.toBe("ours");
    expect(calls.map((call) => call.operation)).toEqual(["get"]);
  });

  it("fails closed, without reading, when the destroy fails", async () => {
    // Marking first and destroying second would declare resurrected material
    // adopted the moment the destroy failed, so the order is fixed and a failed
    // destroy refuses the operation outright.
    const { calls, marker, store } = harness({
      marker: null,
      resurrected: "old",
      onDelete: () => {
        throw new Error(`keychain -25300 for ${E2EE_AGREEMENT_SECRET_KEY}`);
      },
    });

    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).rejects.toBeInstanceOf(E2eeSecureStoreError);
    expect(calls.some((call) => call.operation === "get")).toBe(false);
    expect(marker.value).toBeNull();
  });

  it("fails closed when the marker cannot be written after the destroy", async () => {
    const { calls, store } = harness({
      marker: null,
      onMarkerWrite: () => {
        throw new Error("kv unavailable");
      },
    });

    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).rejects.toBeInstanceOf(E2eeSecureStoreError);
    expect(calls.some((call) => call.operation === "get")).toBe(false);
  });

  it("retries the purge on the next call rather than memoizing the failure", async () => {
    let failing = true;
    const { calls, store } = harness({
      marker: null,
      resurrected: "old",
      onDelete: () => {
        if (failing) throw new Error("keychain busy");
      },
    });

    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).rejects.toBeInstanceOf(E2eeSecureStoreError);
    failing = false;
    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).resolves.toBeNull();

    expect(calls.filter((call) => call.operation === "delete")).toHaveLength(
      E2EE_SECURE_STORE_KEYS.length + 1,
    );
    expect(calls.filter((call) => call.operation === "get")).toHaveLength(1);
  });
});

describe("namespace destruction (§6.3, §13 re-pairing)", () => {
  it("removes every name in the namespace", async () => {
    // §6.3's clone/restore purge and §13's re-pairing both run through here, and
    // "destroy the namespace" is only complete because the key set is closed.
    const { calls, entries, store } = harness({ marker: "1", resurrected: "ours" });

    await store.destroy();

    expect(entries.size).toBe(0);
    // Every name, not just the one this case seeded: the key set is closed
    // precisely so a destroy is complete rather than best-effort, and a name
    // added to the union without joining it would show up here.
    expect(calls.map((call) => call.key)).toEqual([...E2EE_SECURE_STORE_KEYS]);
    expect([...E2EE_SECURE_STORE_KEYS]).toContain(E2EE_TRUST_DOCUMENT_KEY);
    expect([...E2EE_SECURE_STORE_KEYS]).toContain(E2EE_ACCOUNT_ENROLLMENT_ID_KEY);
    expect([...E2EE_SECURE_STORE_KEYS]).toContain(E2EE_ACCOUNT_TRUST_DOCUMENT_KEY);
    await expect(store.get(E2EE_AGREEMENT_SECRET_KEY)).resolves.toBeNull();
  });

  it("reports a failed destroy rather than resolving as if it had run", async () => {
    // A silently swallowed rejection would leave the device's static agreement
    // secret in the keychain after a logout or a forced re-pair.
    const { store } = harness({
      marker: "1",
      resurrected: "ours",
      onDelete: () => {
        throw new Error(`keychain -25300 for ${E2EE_AGREEMENT_SECRET_KEY}`);
      },
    });

    await expect(store.destroy()).rejects.toBeInstanceOf(E2eeSecureStoreError);
  });
});

describe("bounded failures", () => {
  it("never carries the keychain, the key, or a native status out of a failure", async () => {
    const { store } = harness({
      marker: "1",
      onGet: () => {
        throw new Error(
          `SecItemCopyMatching -25300 for ${E2EE_AGREEMENT_SECRET_KEY} in ${KEYCHAIN_SERVICE} at /var/mobile/Keychains/keychain-2.db`,
        );
      },
    });

    const failure = await store.get(E2EE_AGREEMENT_SECRET_KEY).then(
      () => null,
      (error: unknown) => error as Error,
    );

    expect(failure).toBeInstanceOf(E2eeSecureStoreError);
    expect(failure?.message).toBe("Device key custody operation failed.");
    for (const detail of [
      E2EE_AGREEMENT_SECRET_KEY,
      KEYCHAIN_SERVICE,
      "25300",
      "keychain-2.db",
      "/var/mobile",
    ]) {
      expect(failure?.message).not.toContain(detail);
    }
    expect((failure as { cause?: unknown } | null)?.cause).toBeUndefined();
  });
});
