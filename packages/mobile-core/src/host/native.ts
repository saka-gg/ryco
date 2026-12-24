/**
 * What the native host puts on `globalThis.__rycoHost` before it evaluates the
 * bundle, and what the bundle hands back. A bare JavaScriptCore context has no
 * timers, network, encoders or randomness; `polyfills/` builds the standard
 * globals from these few primitives.
 *
 * The Swift side is `RycoRuntime/Host`. Everything runs on one thread: the host
 * calls {@link HostCallbacks} from the JavaScript thread only.
 */
export interface NativeHost {
  /** Milliseconds from a monotonic clock. */
  readonly now: () => number;
  readonly log: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /** An exception nothing caught: a timer, socket or signal handler threw. */
  readonly reportError: (message: string, stack: string) => void;

  readonly setTimer: (id: number, delayMs: number) => void;
  readonly clearTimer: (id: number) => void;

  readonly fillRandom: (target: Uint8Array) => void;
  readonly randomUUID: () => string;
  readonly utf8Encode: (value: string) => ArrayBuffer;
  /** Null when `fatal` and the bytes are not UTF-8. */
  readonly utf8Decode: (bytes: Uint8Array, fatal: boolean) => string | null;
  /** The IDNA A-label form of a host name with non-ASCII characters, or null. */
  readonly domainToAscii: (host: string) => string | null;

  readonly fetchStart: (
    id: number,
    url: string,
    method: string,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | null,
  ) => void;
  readonly fetchAbort: (id: number) => void;

  readonly socketOpen: (
    id: number,
    url: string,
    protocols: ReadonlyArray<string>,
    /** Extra upgrade headers (the Hub relay authenticates its socket with them). */
    headers: Readonly<Record<string, string>>,
  ) => void;
  readonly socketSend: (id: number, data: string | Uint8Array) => void;
  readonly socketClose: (id: number, code: number, reason: string) => void;

  readonly crypto: NativeHostCrypto;

  /** Bridge messages to the app (`bridge/protocol.ts`). */
  readonly send: (kind: string, id: number, body: string) => void;
  /** Platform service calls (`host/services.ts`), answered over the bridge. */
  readonly callService: (id: number, name: string, payload: string) => void;
}

/** CryptoKit. Every function answers null (or false) for an input it rejects. */
export interface NativeHostCrypto {
  readonly x25519PublicKey: (secretKey: Uint8Array) => ArrayBuffer | null;
  readonly x25519SharedSecret: (secretKey: Uint8Array, publicKey: Uint8Array) => ArrayBuffer | null;
  readonly ed25519Verify: (
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array,
  ) => boolean;
  readonly p256Verify: (
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array,
  ) => boolean;
  readonly chachaSeal: (
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ) => ArrayBuffer | null;
  readonly chachaOpen: (
    key: Uint8Array,
    nonce: Uint8Array,
    ciphertext: Uint8Array,
    aad: Uint8Array,
  ) => ArrayBuffer | null;
}

/** What the polyfills give the host to call when something it was asked for happens. */
export interface HostCallbacks {
  readonly timerFired: (id: number) => void;
  readonly fetchCompleted: (
    id: number,
    status: number,
    url: string,
    headers: Readonly<Record<string, string>>,
    body: ArrayBuffer,
  ) => void;
  readonly fetchFailed: (id: number, message: string) => void;
  readonly socketOpened: (id: number, protocol: string) => void;
  readonly socketMessage: (id: number, data: string | ArrayBuffer) => void;
  /** The oldest unsent message left the process; lowers `bufferedAmount`. */
  readonly socketSent: (id: number) => void;
  readonly socketClosed: (id: number, code: number, reason: string, clean: boolean) => void;
}

/** The core the bundle puts on `globalThis.__rycoCore`. */
export interface HostedCore {
  readonly callbacks: HostCallbacks;
  /** Boots the runtime; `config` is a `CoreConfig` JSON document. */
  readonly start: (config: string) => void;
  /** One `HostMessage` JSON document. */
  readonly receive: (message: string) => void;
}
