import type { EnvironmentId, TerminalEvent } from "@ryco/contracts";
import type {
  AppLifecycleService,
  HttpClientService,
  KVService,
  NativeAuthorizationBrowserResult,
  SecretKVService,
} from "@ryco/client-runtime/platform";
import type { PlatformBackgroundStay } from "@ryco/client-runtime/authorization/hostedBackgroundStay";

import type { PhoneConnectionRegistry } from "../connection/environmentActions.ts";
import type { NativeCreateResult, NativeGetResult } from "./passkeyTranscript.ts";

/**
 * What the Hub plane asks of the app it runs in.
 *
 * The Hub's sign-in, relay, encryption and lifecycle rules live in this package
 * once, for both phone apps. Each app installs this adapter over its own native
 * modules: the Expo app over Expo's, the SwiftUI app over the bridge's host
 * services (`runtime.ts`). Every member is a function so that installing it
 * touches no native module; each is asked for at first use.
 */
export interface HubHost {
  readonly kv: () => KVService;
  readonly secretKV: () => SecretKVService;
  /** Secrets that never leave this device (docs/relay-e2ee-protocol.md §6.3). */
  readonly deviceSecrets: () => DeviceSecretStore;
  readonly deviceKey: () => HardwareDeviceKey;
  readonly appLifecycle: () => AppLifecycleService;
  readonly build: () => HubHostBuild;
  readonly browser: () => AuthorizationBrowserPort;
  readonly passkeys: () => PasskeyPort;
  /** Background time for open connections; null where the system has none. */
  readonly beginBackgroundStay: () => BeginBackgroundStay | null;
  /** Raw DEFLATE off the JavaScript thread; null where only JavaScript can do it. */
  readonly inflateRaw: () => InflateRaw | null;
}

/**
 * The app's one connection plane and what follows a connection in it. Installed beside the plane,
 * apart from the device: reading the Hub address needs the store, and must not load a transport.
 */
export interface HubPlane {
  /** The app's saved machines, bearer API and supervisor. */
  readonly connections: () => PhoneConnectionRegistry;
  /** The direct plane's client; a linked direct route is asked for its proof with it. */
  readonly directHttpClient: () => HttpClientService;
  readonly applyTerminalEvent: (event: TerminalEvent, environmentId: EnvironmentId) => void;
  /** Tells connected nodes when the app leaves the screen; bound once. */
  readonly bindClientVisibility: () => void;
  /** Diffs read from a node that is no longer connected. */
  readonly clearCheckpointDiffs: () => void;
}

/**
 * One keychain service of its own, readable only while the device is unlocked and never carried to
 * another device by a backup or a sync. A failure rejects; callers bound what it says.
 */
export interface DeviceSecretStore {
  readonly getItem: (key: string) => Promise<string | null>;
  readonly setItem: (key: string, value: string) => Promise<void>;
  readonly removeItem: (key: string) => Promise<void>;
}

export type DeviceKeyBacking = "secure-enclave" | "strongbox" | "tee" | "unavailable";

/** The P-256 key in the device's secure hardware. */
export interface HardwareDeviceKey {
  /** Creates the key on first use. The public key is an X9.63 uncompressed point. */
  readonly ensureKey: () => Promise<{
    readonly publicKey: Uint8Array;
    readonly backing: DeviceKeyBacking;
  }>;
  /** ES256 over `message`, as raw `r || s`. */
  readonly sign: (message: Uint8Array) => Promise<Uint8Array>;
}

export type MobileAppVariant = "development" | "preview" | "production";

/** The validated hosted-plane configuration, or nothing at all. */
export interface MobileHostedConfig {
  /** The Hub public origin every bearer request URL and DPoP `htu` is built from. */
  readonly hubOrigin: string;
  /** Optional hosted web surface retained for shared runtime compatibility. */
  readonly appUrl: string | null;
  /** The Hub's advertised passkey relying party. */
  readonly relyingParty: string;
}

/** What this build and this device say about themselves. */
export interface HubHostBuild {
  readonly platform: "ios" | "android";
  readonly variant: MobileAppVariant;
  readonly appVersion: string;
  /** Which build of that version this is, for a report; absent or null when it is not known. */
  readonly buildNumber?: string | null;
  /** The name the Hub's consent page shows for this device. */
  readonly deviceLabel: string;
  /** The Hub this build ships with; a saved Hub profile overrides it. */
  readonly hosted: MobileHostedConfig | null;
}

export interface AuthorizationBrowserPort {
  /** Settles as `cancel` once `signal` aborts, whatever the browser does. */
  readonly open: (
    url: string,
    callbackUri: string,
    signal?: AbortSignal,
  ) => Promise<NativeAuthorizationBrowserResult>;
}

/**
 * Passkey ceremonies in the WebAuthn JSON shapes `passkeyTranscript.ts` writes and reads. A failure
 * rejects with an object whose `error` is one of the codes `mapNativePasskeyError` knows.
 */
export interface PasskeyPort {
  readonly isSupported: () => Promise<boolean>;
  readonly get: (request: object) => Promise<NativeGetResult | null | undefined>;
  readonly create: (request: object) => Promise<NativeCreateResult | null | undefined>;
}

/** Null when the system grants no time; `expire` runs when it is about to take the time back. */
export type BeginBackgroundStay = (expire: () => void) => PlatformBackgroundStay | null;

/** Rejects a stream that does not end exactly with `body` or grows past the cap. */
export type InflateRaw = (body: Uint8Array, maxOutputBytes: number) => Promise<Uint8Array>;

let host: HubHost | null = null;
let plane: HubPlane | null = null;

/** Installs the app's adapter. The last one wins, which is what a test needs. */
export function installHubHost(next: HubHost): void {
  host = next;
}

export function installHubPlane(next: HubPlane): void {
  plane = next;
}

export function hubHost(): HubHost {
  if (host === null) throw new Error("The app has not installed its Hub adapter.");
  return host;
}

export function hubPlane(): HubPlane {
  if (plane === null) throw new Error("The app has not installed its connection plane.");
  return plane;
}
