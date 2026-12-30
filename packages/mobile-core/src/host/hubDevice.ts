import type { NativeAuthorizationBrowserResult } from "@ryco/client-runtime/platform";

import { parseMobileHostedConfig } from "../platform/hostedConfig.ts";
import type {
  AuthorizationBrowserPort,
  BeginBackgroundStay,
  HubHost,
  HubHostBuild,
  InflateRaw,
  MobileAppVariant,
  PasskeyPort,
} from "../platform/hubHost.ts";
import type { HostServices } from "./services.ts";

/** The device's half of `HubHost`; the core brings its own stores and lifecycle. */
export type HubDevice = Omit<HubHost, "appLifecycle" | "kv" | "secretKV">;

export interface HubBuildConfig {
  readonly hostedAppUrl: string | null;
  readonly hub: { readonly baseUrl: string; readonly relyingParty: string } | null;
  readonly variant: MobileAppVariant;
  readonly appVersion: string;
  readonly buildNumber: string | null;
  readonly deviceLabel: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const fromBase64 = (value: string) =>
  Uint8Array.from(atob(value), (character) => character.charCodeAt(0));

function hubBuild(config: HubBuildConfig): HubHostBuild {
  return {
    platform: "ios",
    variant: config.variant,
    appVersion: config.appVersion,
    buildNumber: config.buildNumber,
    deviceLabel: config.deviceLabel,
    hosted: parseMobileHostedConfig(
      config.hub === null
        ? null
        : {
            hubBaseUrl: config.hub.baseUrl,
            relyingParty: config.hub.relyingParty,
            appUrl: config.hostedAppUrl,
          },
      config.variant,
    ),
  };
}

function browserPort(services: HostServices): AuthorizationBrowserPort {
  const cancelled: NativeAuthorizationBrowserResult = { type: "cancel" };
  return {
    open: async (url, callbackUri, signal) => {
      if (signal?.aborted) return cancelled;
      const answer = services["authorization-browser"]
        .open({ url, callbackUri }, signal)
        .then((result): NativeAuthorizationBrowserResult => {
          if (result.outcome !== "success") return { type: result.outcome };
          return result.url === null ? cancelled : { type: "success", url: result.url };
        });
      if (signal === undefined) return await answer;
      return await new Promise((resolve, reject) => {
        // The sheet may take its time to close, or never answer.
        const abort = () => resolve(cancelled);
        signal.addEventListener("abort", abort, { once: true });
        void answer.then(resolve, reject).finally(() => {
          signal.removeEventListener("abort", abort);
        });
      });
    },
  };
}

function passkeyPort({ passkeys }: HostServices): PasskeyPort {
  const ceremony = async (method: "create" | "get", request: object) => {
    const { response, error } = await passkeys[method]({ request: JSON.stringify(request) });
    // `mapNativePasskeyError` reads the code; the ceremony never shows a system text.
    if (response === null) throw { error: error ?? "UnknownError" };
    return JSON.parse(response) as object;
  };
  return {
    isSupported: async () => (await passkeys.supported({})).supported,
    get: (request) => ceremony("get", request),
    create: (request) => ceremony("create", request),
  };
}

/**
 * The host answers a moment later, while the policy wants an answer now: the
 * stay counts as granted until the host says otherwise, and a refusal then ends
 * it like an expiry. iOS runs a backgrounded app for seconds without a stay, so
 * the question always gets out.
 */
const backgroundStay =
  (services: HostServices): BeginBackgroundStay =>
  (expire) => {
    const release = new AbortController();
    let over = false;
    let expired = false;
    const lapse = () => {
      if (over) return;
      over = true;
      expired = true;
      expire();
    };
    void services["background-stay"].hold({}, release.signal).then(lapse, lapse);
    return {
      // iOS grants about 30 s; the policy ends the stay well before that.
      remainingMs: Number.POSITIVE_INFINITY,
      expiredByPlatform: () => expired,
      end: () => {
        if (over) return;
        over = true;
        release.abort();
      },
    };
  };

/** The Hub plane's device over the host's services. */
export function createHubDevice(
  services: HostServices,
  config: HubBuildConfig,
  inflateRaw: InflateRaw | null,
): HubDevice {
  const secrets = services["device-secrets"];
  const key = services["device-key"];
  const build = hubBuild(config);
  const browser = browserPort(services);
  const passkeys = passkeyPort(services);
  const beginBackgroundStay = backgroundStay(services);
  const deviceSecrets: ReturnType<HubHost["deviceSecrets"]> = {
    getItem: async (name) => (await secrets.get({ key: name })).value,
    setItem: async (name, value) => void (await secrets.set({ key: name, value })),
    removeItem: async (name) => void (await secrets.remove({ key: name })),
  };
  const deviceKey: ReturnType<HubHost["deviceKey"]> = {
    ensureKey: async () => {
      const { publicKey, hardwareBacked } = await key.describe({});
      return {
        publicKey: fromBase64(publicKey),
        // A key outside the secure hardware never signs for the Hub.
        backing: hardwareBacked ? "secure-enclave" : "unavailable",
      };
    },
    sign: async (message) => fromBase64((await key.sign({ message: toBase64(message) })).signature),
  };
  return {
    deviceSecrets: () => deviceSecrets,
    deviceKey: () => deviceKey,
    build: () => build,
    browser: () => browser,
    passkeys: () => passkeys,
    beginBackgroundStay: () => beginBackgroundStay,
    inflateRaw: () => inflateRaw,
  };
}
