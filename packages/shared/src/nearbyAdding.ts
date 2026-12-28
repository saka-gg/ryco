/**
 * nearbyAdding - The conversation between a device that waits to be added to an
 * account and the app that adds it, found by `nearbyDiscovery.ts`
 * (`docs/adding-devices.md`).
 *
 * The network is not trusted, and either side may be an impostor's:
 *
 * - whoever learns a device's Hub code can add the device to an account of
 *   their own, so the device gives it to one app only, encrypted, after a person
 *   at the device agreed to that app;
 * - whoever answers in a device's name could be added in its place, so a person
 *   at the app agrees to that device.
 *
 * Both compare the same six digits. They come from both sides' fresh X25519 keys
 * and random values, and each side commits to its own before it sees the other's:
 *
 *     app                                     device
 *     start   commitment, name           →
 *                                        ←    id, key, commitment
 *     reveal  key, random value          →    checks, and shows the request
 *             checks, and shows the digits ←  random value
 *
 * Somebody in between has to fix their values before the digits exist, so they
 * match with a chance of one in a million. And they learn the digits of one side
 * only once that side shows them (the device its request, the app the digits or
 * that it failed), so nobody can try in secret until they match.
 *
 * @module nearbyAdding
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const NEARBY_PATHS = {
  start: "/nearby/v1/start",
  reveal: "/nearby/v1/reveal",
  state: "/nearby/v1/state",
  cancel: "/nearby/v1/cancel",
} as const;
export type NearbyStep = keyof typeof NEARBY_PATHS;

/** Requests and answers alike. */
export const NEARBY_BODY_MAX_BYTES = 2_048;
/** How long the person at the device has to answer one request. */
export const NEARBY_REQUEST_MS = 2 * 60_000;
export const NEARBY_CODE_DIGITS = 6;

const DOMAIN = "ryco-nearby-v1";
const VALUE = /^[A-Za-z0-9_-]{43}$/u;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 32 bytes as the messages carry them. */
export function isNearbyValue(value: unknown): value is string {
  return typeof value === "string" && VALUE.test(value);
}

export interface NearbySide {
  /** The public key. */
  readonly key: string;
  readonly nonce: string;
}

export interface NearbySecretSide extends NearbySide {
  readonly privateKey: KeyObject;
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export function createNearbySide(): NearbySecretSide {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const { x } = publicKey.export({ format: "jwk" });
  return { key: x!, nonce: base64url(randomBytes(32)), privateKey };
}

/** Every value has a fixed length, so joining them is unambiguous. */
const digest = (purpose: string, values: ReadonlyArray<string>): Buffer =>
  createHash("sha256")
    .update(`${DOMAIN}/${purpose}\n${values.join("\n")}`)
    .digest();

export type NearbyRole = "app" | "device";

/** What a side sends of itself before it has seen the other's random value. */
export function nearbyCommitment(role: NearbyRole, side: NearbySide): string {
  return base64url(digest(`commit-${role}`, [side.key, side.nonce]));
}

const sameValue = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export function matchesNearbyCommitment(
  commitment: string,
  role: NearbyRole,
  side: NearbySide,
): boolean {
  return sameValue(commitment, nearbyCommitment(role, side));
}

export interface NearbyChannel {
  /** The digits both screens show. */
  readonly code: string;
  /** Proves that a request comes from the app of this conversation. */
  readonly proof: (step: "state" | "cancel") => string;
  readonly provedBy: (step: "state" | "cancel", proof: unknown) => boolean;
  readonly seal: (text: string) => string;
  /** `null` when it was not sealed by the other side of this conversation. */
  readonly open: (sealed: unknown) => string | null;
}

/** The channel both sides arrive at; `null` for a key that is not a proper one. */
export function openNearbyChannel(input: {
  readonly own: NearbySecretSide;
  readonly app: NearbySide;
  readonly device: NearbySide;
}): NearbyChannel | null {
  const { app, device, own } = input;
  const other = own.key === app.key ? device : app;
  let shared: Buffer;
  try {
    shared = diffieHellman({
      privateKey: own.privateKey,
      publicKey: createPublicKey({
        key: { kty: "OKP", crv: "X25519", x: other.key },
        format: "jwk",
      }),
    });
  } catch {
    return null;
  }
  // A key of small order gives everybody the same secret.
  if (shared.every((byte) => byte === 0)) return null;
  const transcript = [app.key, app.nonce, device.key, device.nonce];
  const key = (purpose: string) =>
    Buffer.from(hkdfSync("sha256", shared, digest("salt", transcript), `${DOMAIN}/${purpose}`, 32));
  const sealKey = key("seal");
  const proofKey = key("proof");
  const proof = (step: "state" | "cancel") =>
    createHmac("sha256", proofKey).update(step).digest("base64url");
  // 48 bits over a million: every code is as likely as any other, to one part in 10^8.
  const number = digest("code", transcript).readUIntBE(0, 6) % 10 ** NEARBY_CODE_DIGITS;
  return {
    code: String(number).padStart(NEARBY_CODE_DIGITS, "0"),
    proof,
    provedBy: (step, given) => typeof given === "string" && sameValue(given, proof(step)),
    seal: (text) => {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", sealKey, iv);
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return base64url(Buffer.concat([iv, sealed, cipher.getAuthTag()]));
    },
    open: (sealed) => {
      if (typeof sealed !== "string" || sealed.length > NEARBY_BODY_MAX_BYTES) return null;
      const bytes = Buffer.from(sealed, "base64url");
      if (bytes.length < IV_BYTES + TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv("aes-256-gcm", sealKey, bytes.subarray(0, IV_BYTES), {
          authTagLength: TAG_BYTES,
        });
        decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
        return Buffer.concat([
          decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}

export interface NearbyReply {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/** What the device hands to the app a person there agreed to. */
export interface NearbyHubCode {
  readonly hubOrigin: string;
  readonly deviceCode: string;
  readonly fingerprint: string;
}

export type NearbyAskFailure = "busy" | "declined" | "added" | "unreachable";

export type NearbyAnswer =
  /** The person at the device has not answered, or the device is getting its Hub code. */
  | { readonly state: "asking" | "adding" }
  | { readonly state: "agreed"; readonly hub: NearbyHubCode }
  | { readonly state: "added" | "declined" | "expired" | "failed" };

/** The app's side of one conversation. */
export interface NearbyConversation {
  readonly code: string;
  readonly read: () => Promise<NearbyAnswer>;
  readonly cancel: () => Promise<void>;
}

const text = (value: unknown, maximum: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= maximum;

function readHubCode(opened: string | null): NearbyHubCode | null {
  if (opened === null) return null;
  const value: unknown = JSON.parse(opened);
  if (typeof value !== "object" || value === null) return null;
  const { hubOrigin, deviceCode, fingerprint } = value as Record<string, unknown>;
  return text(hubOrigin, 512) && text(deviceCode, 64) && text(fingerprint, 128)
    ? { hubOrigin, deviceCode, fingerprint }
    : null;
}

const failureOf = (reply: NearbyReply): NearbyAskFailure =>
  reply.status === 409 || reply.status === 429
    ? "busy"
    : reply.status === 403
      ? "declined"
      : reply.status === 410
        ? "added"
        : "unreachable";

/** Begins a conversation as the app; `post` sends one request to the device and may throw. */
export async function askNearbyDevice(input: {
  /** What the device shows of who asks. */
  readonly name: string;
  readonly post: (
    step: NearbyStep,
    body: Readonly<Record<string, unknown>>,
  ) => Promise<NearbyReply>;
}): Promise<NearbyConversation | { readonly failure: NearbyAskFailure }> {
  const app = createNearbySide();
  const started = await input.post("start", {
    commitment: nearbyCommitment("app", app),
    name: input.name,
  });
  if (started.status !== 200) return { failure: failureOf(started) };
  const { id, key, commitment } = started.body;
  if (!text(id, 64) || !isNearbyValue(key) || !isNearbyValue(commitment)) {
    return { failure: "unreachable" };
  }
  const revealed = await input.post("reveal", { id, key: app.key, nonce: app.nonce });
  if (revealed.status !== 200) return { failure: failureOf(revealed) };
  const { nonce } = revealed.body;
  if (!isNearbyValue(nonce) || !matchesNearbyCommitment(commitment, "device", { key, nonce })) {
    return { failure: "unreachable" };
  }
  const channel = openNearbyChannel({ own: app, app, device: { key, nonce } });
  if (channel === null) return { failure: "unreachable" };
  return {
    code: channel.code,
    read: async () => {
      const { status, body } = await input.post("state", { id, proof: channel.proof("state") });
      if (status !== 200) return { state: "failed" };
      switch (body["state"]) {
        case "asking":
        case "adding":
        case "added":
        case "declined":
        case "expired":
          return { state: body["state"] };
        case "approving": {
          const hub = readHubCode(channel.open(body["sealed"]));
          return hub === null ? { state: "failed" } : { state: "agreed", hub };
        }
        default:
          return { state: "failed" };
      }
    },
    cancel: async () => {
      await input.post("cancel", { id, proof: channel.proof("cancel") });
    },
  };
}
