import type { PhoneConnectionRegistry } from "../../src/connection/environmentActions.ts";
import {
  installHubHost,
  installHubPlane,
  type HubHost,
  type HubPlane,
} from "../../src/platform/hubHost.ts";

const unavailable = (name: string) => () => {
  throw new Error(`This test's Hub host has no ${name}.`);
};

/** An app on the device, in memory: enough for a module that only reads its stores. */
export function installFakeHubHost(overrides: Partial<HubHost> = {}): void {
  const kv = new Map<string, string>();
  const secrets = new Map<string, string>();
  const deviceSecrets = new Map<string, string>();
  installHubHost({
    kv: () => ({
      getItem: async (key) => kv.get(key) ?? null,
      setItem: async (key, value) => void kv.set(key, value),
      removeItem: async (key) => void kv.delete(key),
    }),
    secretKV: () => ({
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        secrets.set(key, value);
        return true;
      },
      remove: async (key) => void secrets.delete(key),
    }),
    deviceSecrets: () => ({
      getItem: async (key) => deviceSecrets.get(key) ?? null,
      setItem: async (key, value) => void deviceSecrets.set(key, value),
      removeItem: async (key) => void deviceSecrets.delete(key),
    }),
    deviceKey: unavailable("device key"),
    appLifecycle: () => ({
      isForeground: () => true,
      isOnline: () => true,
      subscribe: () => () => undefined,
    }),
    build: () => ({
      platform: "ios",
      variant: "production",
      appVersion: "1.0.0",
      deviceLabel: "Test phone",
      hosted: null,
    }),
    browser: unavailable("browser"),
    passkeys: unavailable("passkeys"),
    beginBackgroundStay: () => null,
    inflateRaw: () => null,
    ...overrides,
  });
}

/** The parts of the connection plane a test names; anything else it reaches is a test failure. */
export function installFakeHubPlane(
  overrides: Partial<Omit<HubPlane, "connections">> & { readonly connections?: () => unknown } = {},
): void {
  installHubPlane({
    directHttpClient: unavailable("direct HTTP client"),
    applyTerminalEvent: () => undefined,
    bindClientVisibility: () => undefined,
    clearCheckpointDiffs: () => undefined,
    ...overrides,
    connections: (overrides.connections ??
      unavailable("connection plane")) as () => PhoneConnectionRegistry,
  });
}
