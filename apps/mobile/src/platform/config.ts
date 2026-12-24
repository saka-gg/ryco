import type { ClientRuntimeConfigService } from "@ryco/client-runtime/platform";
import Constants from "expo-constants";

import { parseMobileHostedConfig } from "@ryco/mobile-core/platform/hostedConfig";
import type { MobileAppVariant, MobileHostedConfig } from "@ryco/mobile-core/platform/hubHost";

export type { MobileAppVariant, MobileHostedConfig };

interface MobileExtraConfig {
  readonly appVariant?: string | null;
  readonly iosPersonalTeamBuild?: boolean | null;
  readonly push?: {
    readonly topic?: string | null;
    readonly apnsEnvironment?: string | null;
  };
  readonly node?: {
    readonly httpBaseUrl?: string | null;
    readonly wsBaseUrl?: string | null;
  };
  readonly hosted?: {
    readonly hubBaseUrl?: string | null;
    readonly appUrl?: string | null;
    readonly relyingParty?: string | null;
  };
}

function readExtra(): MobileExtraConfig {
  return (Constants.expoConfig?.extra as MobileExtraConfig | undefined) ?? {};
}

// `Constants.expoConfig.extra` is untrusted runtime data — its TS type is only a
// build-time hint, so a value typed `string` can arrive as a non-string (or a
// null that a bleeding-edge Hermes mishandles under `?.`). Guard on the runtime
// type instead of trusting the annotation, and never call a method off it.
function trimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const next = value.trim();
  return next ? next : undefined;
}

function readHostedExtra(extra: MobileExtraConfig): MobileExtraConfig["hosted"] {
  const hosted: unknown = extra.hosted;
  if (typeof hosted !== "object" || hosted === null) return undefined;
  return hosted as MobileExtraConfig["hosted"];
}

/** The app variant determines the exact custom-scheme authorization callback. */
export function readMobileAppVariant(): MobileAppVariant {
  const variant = trimmed(readExtra().appVariant);
  return variant === "development" || variant === "preview" ? variant : "production";
}

/** A bounded public label shown in the Hub's explicit device-consent screen. */
export function readMobileDeviceLabel(): string {
  const name = trimmed(Constants.deviceName);
  return Array.from(name ?? "Ryco mobile")
    .slice(0, 64)
    .join("");
}

/** Bounded public app version included in the native enrollment record. */
export function readMobileAppVersion(): string {
  return Array.from(trimmed(Constants.expoConfig?.version) ?? "0.0.0")
    .slice(0, 64)
    .join("");
}

/** Native platform for the public enrollment record, without loading react-native at module scope. */
export function readMobileNativePlatform(): "ios" | "android" {
  return Constants.platform?.ios === undefined ? "android" : "ios";
}

/** What background push alerts need to know about this build (`docs/push-alerts.md`). */
export interface MobilePushBuild {
  /** The bundle id: the APNs topic the Hub must be able to send to. */
  readonly topic: string | null;
  /** Which APNs gateway the build's entitlement names. */
  readonly apnsEnvironment: "production" | "sandbox";
  /** Signed by a free Personal Team, which cannot receive push. */
  readonly personalTeamBuild: boolean;
}

export function readMobilePushBuild(): MobilePushBuild {
  const extra = readExtra();
  const push: unknown = extra.push;
  const fields =
    typeof push === "object" && push !== null ? (push as MobileExtraConfig["push"]) : {};
  return {
    topic: trimmed(fields?.topic) ?? null,
    apnsEnvironment: trimmed(fields?.apnsEnvironment) === "sandbox" ? "sandbox" : "production",
    personalTeamBuild: extra.iosPersonalTeamBuild === true,
  };
}

export function isMobileDevelopmentBuild(): boolean {
  return readMobileAppVariant() === "development";
}

/**
 * Reads the hosted-plane configuration, or `null` when this build has none.
 *
 * Fail closed: anything unparseable, insecure, or origin-impure yields `null`
 * (hosted mode simply stays off) rather than throwing at read time, so a
 * malformed `extra` can never take the direct-node plane down with it.
 */
export function readMobileHostedConfig(): MobileHostedConfig | null {
  const extra = readExtra();
  const hosted = readHostedExtra(extra);
  return parseMobileHostedConfig(hosted, readMobileAppVariant());
}

/**
 * The RN analogue of the web `readWebClientRuntimeConfig`: replaces ambient
 * `import.meta.env` reads with the app config's `extra`. The client mode is
 * derived from the *validated* hosted config, so an absent or rejected hosted
 * block leaves the app in direct-node ("standard") mode. `httpBaseUrl` /
 * `wsBaseUrl` keep meaning the optional default *node* origin for local testing
 * before pairing — the hosted Hub origin never overwrites them, because the two
 * planes address different servers.
 */
export function readMobileClientRuntimeConfig(): ClientRuntimeConfigService {
  const extra = readExtra();
  const httpBaseUrl = trimmed(extra.node?.httpBaseUrl);
  const wsBaseUrl = trimmed(extra.node?.wsBaseUrl);
  const hosted = readMobileHostedConfig();
  const hostedAppUrl = hosted?.appUrl ?? undefined;
  return {
    clientMode: hosted ? "hosted-hub" : "standard",
    ...(httpBaseUrl === undefined ? {} : { httpBaseUrl }),
    ...(wsBaseUrl === undefined ? {} : { wsBaseUrl }),
    ...(hostedAppUrl === undefined ? {} : { hostedAppUrl }),
  };
}
