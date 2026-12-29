import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

import {
  ProviderInstanceId,
  TurnId,
  WS_METHODS,
  type ClientOrchestrationCommand,
} from "@ryco/contracts";
import { HubAccountId } from "@ryco/contracts/hosted-identity";
import {
  HubDeviceGrantId,
  NATIVE_ACCOUNT_GRANT_RELAY_TICKET_PATH,
  NATIVE_E2EE_CURRENT_DEVICE_PATH,
  NATIVE_E2EE_GRANT_KEYS_PATH,
  NativeAccountGrantRelayTicketRequest,
  NativeE2eeEnrollmentUpsertRequest,
  NodeE2eeContinuityId,
} from "@ryco/contracts/native-e2ee";
import {
  NATIVE_HANDOFF_CAPABILITY_PATH,
  NATIVE_HANDOFF_MODE,
  NATIVE_HANDOFF_PROTOCOL_VERSION,
  NATIVE_HANDOFF_REDEEM_PATH,
  NATIVE_HANDOFF_START_PATH,
  NATIVE_HANDOFF_VERSION,
  NativeHandoffRedeemRequest,
  NativeHandoffStartRequest,
} from "@ryco/contracts/native-handoff";
import type { PushDeviceStatus, PushRegisterDeviceInput } from "@ryco/contracts/push";
import {
  NATIVE_PUSH_CAPABILITY_PATH,
  NATIVE_PUSH_REGISTRATION_PATH,
  NativePushRegistrationInput,
} from "@ryco/contracts/push-hub";
import {
  E2eeAuthorizationEpoch,
  HubGrantVerificationKeyId,
  RELAY_INITIAL_LIMITS,
  RelayChannelId,
  RelayE2eeDigest,
  RelayNodeId,
  RelayTicketId,
  type RelayAccountGrantContext,
  type RelayFrame,
} from "@ryco/contracts/relay";
import { decodeRelayFrame } from "@ryco/shared/relayCodec";
import {
  encodeHubDeviceGrantClaims,
  encodeHubDeviceGrantEnvelope,
  encodeHubDeviceGrantSigningEnvelope,
} from "@ryco/shared/relayE2eeHubDeviceGrant";
import { e2eeSha256 } from "@ryco/shared/relayE2eeKeys";
import { E2EE_SUITE_ACCOUNT_GRANT_25519_CHACHAPOLY_SHA256 } from "@ryco/shared/relayE2eeWire";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ACCOUNT_ID,
  HUB_ORIGIN,
  RELAY_VERSION,
  SESSION_ID,
  createFakeNode,
  encodeRelay,
  selectedNodeRecord,
  toBytes,
  type FakeNode,
} from "./hostedMultiNodeHarness.ts";
import { SPKI_PREFIX } from "./nodeE2eeChannelHarness.ts";

// A Hub for the phone core, in process: enough HTTP to sign a native client in
// with the system browser, enroll its device and hand out relay tickets with
// account grants, and a relay that forwards frames between that client and the
// production node stacks of `hostedMultiNodeHarness.ts`. It checks what the real
// Hub binds a native session to (every proof is signed by the one enrolled
// device key, for the request it accompanies) and never reads application bytes.
// Time and sockets are asynchronous but real; nothing leaves the process.

const HOUR_MS = 60 * 60_000;
const CAPABILITY = "ryco.rpc" as const;
const KEYSET_GENERATION = 1;

const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const fromBase64Url = (value: string): Uint8Array =>
  Uint8Array.from(Buffer.from(value, "base64url"));
const sha256 = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("base64url");
const secret = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)));
const suffix = (index: number): string => index.toString(36).padStart(22, "a");

class HubRefusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`The Hub refused: ${code}.`);
    this.status = status;
    this.code = code;
  }
}

/** Checks one DPoP proof and answers the thumbprint of the key that made it. */
function verifyProof(
  proof: string | null,
  expected: { readonly method: string; readonly url: string; readonly token: string | null },
): string {
  const [header, claims, signature] = (proof ?? "").split(".");
  if (header === undefined || claims === undefined || signature === undefined) {
    throw new HubRefusal(401, "session_invalid");
  }
  const { jwk } = JSON.parse(Buffer.from(header, "base64url").toString()) as {
    readonly jwk: {
      readonly kty: string;
      readonly crv: string;
      readonly x: string;
      readonly y: string;
    };
  };
  const { ath, htm, htu } = JSON.parse(Buffer.from(claims, "base64url").toString()) as {
    readonly ath?: string;
    readonly htm: string;
    readonly htu: string;
  };
  const valid =
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      fromBase64Url(signature),
    ) &&
    htm === expected.method &&
    htu === expected.url &&
    ath === (expected.token === null ? undefined : sha256(expected.token));
  if (!valid) throw new HubRefusal(401, "session_invalid");
  return sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }));
}

interface PhoneSession {
  readonly token: string;
  /** The device key the session is bound to. */
  readonly keyThumbprint: string;
}

interface Ticket {
  readonly node: FakeNode;
  readonly context: RelayAccountGrantContext;
}

export interface PhoneRelayChannel {
  readonly nodeId: string;
  readonly channelId: string;
  /** What the node's end negotiated: `e2ee` once the handshake is through. */
  readonly mode: () => string;
  readonly open: () => boolean;
  /** The Hub ends the relay connection under the channel. */
  readonly drop: () => void;
}

/** What the Hub and its nodes hold for the phone's push alerts. */
export interface PhoneHubPush {
  /** The device token the Hub sends to; null without a registration. */
  registration: NativePushRegistrationInput | null;
  /** The device each node sealed alerts for, by the node's index. */
  readonly devices: Map<number, PushRegisterDeviceInput>;
}

export interface PhoneHubHarness {
  readonly origin: string;
  readonly nodeIds: ReadonlyArray<string>;
  readonly environmentIds: ReadonlyArray<string>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** A `WebSocket` that takes the upgrade's headers as its third argument, as the phone's does. */
  readonly WebSocket: new (
    url: string,
    protocols?: string | string[],
    options?: { readonly headers?: Readonly<Record<string, string>> },
  ) => EventTarget;
  /** The person approves the sign-in page; answers the URL the browser returns to the app with. */
  readonly approveSignIn: (authorizationUrl: string) => string;
  /** Every request answered, as `GET /path`. */
  readonly requests: ReadonlyArray<string>;
  readonly channels: ReadonlyArray<PhoneRelayChannel>;
  /** Every orchestration command the nodes took, in order. */
  readonly commands: ReadonlyArray<ClientOrchestrationCommand>;
  readonly push: PhoneHubPush;
  readonly nodeErrors: () => ReadonlyArray<string>;
  /** The Hub ends the account session: its token is refused from now on. */
  readonly endSession: () => void;
  /** Nodes keep the shells asked for from now on until the returned function is called. */
  readonly holdShells: () => () => void;
  readonly setOnline: (nodeIndex: number, online: boolean) => void;
  /** Whether the account may still see the node; every one until said otherwise. */
  readonly setListed: (nodeIndex: number, listed: boolean) => void;
  /** Directory requests from now on are answered only once the returned function is called. */
  readonly holdDirectory: () => () => void;
  /** Requests fail as they do without a network, and open sockets close. */
  readonly setReachable: (reachable: boolean) => void;
  /**
   * What a suspended phone finds: the Hub has given up on every open socket, and the phone was not
   * told. A dead socket takes what is sent and answers nothing; the returned function has it report
   * its end, as the phone's system does some time after the app runs again.
   */
  readonly loseSockets: () => () => void;
  readonly dispose: () => Promise<void>;
}

/** The shell with a turn that runs in every thread. */
function withRunningTurns<
  Shell extends {
    readonly threads: ReadonlyArray<{ readonly id: string; readonly runtimeMode: string }>;
  },
>(shell: Shell): Shell {
  const startedAt = new Date().toISOString();
  return {
    ...shell,
    threads: shell.threads.map((thread) => ({
      ...thread,
      session: {
        threadId: thread.id,
        status: "running",
        providerName: "codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeTurnId: TurnId.make("turn-running"),
        lastError: null,
        updatedAt: startedAt,
        runtimeMode: thread.runtimeMode,
      },
      latestTurn: {
        turnId: TurnId.make("turn-running"),
        state: "running",
        requestedAt: startedAt,
        startedAt,
        completedAt: null,
        assistantMessageId: null,
      },
    })),
  };
}

/** The shell with its first thread temporary, and its second one started by that one's agent. */
function withTemporaryThread<
  Shell extends { readonly threads: ReadonlyArray<{ readonly id: string }> },
>(shell: Shell): Shell {
  const temporary = {
    rule: { afterMinutes: 60, onClose: false, onSettle: false },
    since: new Date().toISOString(),
  };
  const parentThreadId = shell.threads[0]?.id;
  const lineage = { parentThreadId, rootThreadId: parentThreadId, relationship: "delegated" };
  return {
    ...shell,
    threads: shell.threads.map((thread, index) =>
      index === 0
        ? Object.assign({}, thread, { temporary })
        : index === 1
          ? Object.assign({}, thread, { lineage })
          : thread,
    ),
  };
}

export function createPhoneHubHarness(options: {
  readonly nodes: number;
  readonly threadsPerNode?: number;
  /** What the account may do on every node; an operator unless given. */
  readonly role?: "viewer" | "operator" | "owner";
  /** The bundle ids the Hub can send push to; it has no push at all unless given. */
  readonly pushTopics?: ReadonlyArray<string>;
  /** Where it answers. Its nodes are enrolled at `HUB_ORIGIN`, so at another one they stay offline. */
  readonly origin?: string;
  /** The Hub also updates and starts Live Activities. */
  readonly liveActivities?: boolean;
  /** Every thread runs a turn. */
  readonly working?: boolean;
  /** The first thread of a machine is a temporary chat, whose agent started the second one. */
  readonly temporary?: boolean;
}): PhoneHubHarness {
  const { role = "operator", origin = HUB_ORIGIN } = options;
  const hubKey = generateKeyPairSync("ed25519");
  const der = hubKey.publicKey.export({ format: "der", type: "spki" });
  const startedAt = Date.now();
  const grantKey = {
    keyId: HubGrantVerificationKeyId.make(`hgk_${"k".repeat(22)}`),
    publicKey: Uint8Array.from(der.subarray(SPKI_PREFIX.byteLength)),
    notBefore: startedAt - HOUR_MS,
    notAfter: startedAt + HOUR_MS,
  };

  const requests: string[] = [];
  const channels: PhoneRelayChannel[] = [];
  const commands: ClientOrchestrationCommand[] = [];
  const push: PhoneHubPush = { registration: null, devices: new Map() };
  const pushStatus = (index: number): PushDeviceStatus => {
    const device = push.devices.get(index);
    return {
      eligible: true,
      registered: device !== undefined,
      keyId: device?.keyId ?? null,
      kinds: device?.kinds ?? [],
      hubDelivery: "available",
    };
  };
  const handoffs = new Map<string, Schema.Schema.Type<typeof NativeHandoffStartRequest>>();
  const codes = new Map<string, string>();
  const tickets = new Map<string, Ticket>();
  const relays = new Map<string, (bytes: Uint8Array) => void>();
  const sockets = new Set<PhoneSocket>();
  const offline = new Set<number>();
  const unlisted = new Set<number>();
  let directoryHold: Promise<void> = Promise.resolve();
  let session: PhoneSession | null = null;
  let enrollment: Schema.Schema.Type<typeof NativeE2eeEnrollmentUpsertRequest> | null = null;
  let sequence = 0;
  let reachable = true;
  let shellHold: Promise<void> | null = null;

  const nodes = Array.from({ length: options.nodes }, (_, index) =>
    createFakeNode({
      index,
      threadsPerNode: options.threadsPerNode ?? 2,
      shellPageMaxBytes: 64 * 1_024,
      now: () => Date.now(),
      accountGrantKey: grantKey,
      idleMethods: true,
      onCommand: (_index, command) => commands.push(command),
      onPush: (index, method, input) => {
        if (method === WS_METHODS.pushUnregisterDevice) {
          return { removed: push.devices.delete(index) };
        }
        if (method === WS_METHODS.pushSetPresence) return { status: pushStatus(index) };
        push.devices.set(index, input as PushRegisterDeviceInput);
        return pushStatus(index);
      },
      readShell: (_index, seeded) => {
        const held = shellHold;
        const told = options.temporary === true ? withTemporaryThread(seeded) : seeded;
        const shell = options.working === true ? withRunningTurns(told) : told;
        return held === null
          ? Effect.succeed(shell)
          : Effect.as(
              Effect.promise(() => held),
              shell,
            );
      },
      onShellServed: () => undefined,
      sendToHub: (_node, bytes) => {
        const decoded = decodeRelayFrame(bytes);
        if (!decoded.ok) throw new Error("A node emitted an invalid relay frame.");
        if ("channelId" in decoded.value) relays.get(decoded.value.channelId)?.(bytes);
      },
    }),
  );
  const environmentIds = nodes.map((_, index) => String(selectedNodeRecord(index).environmentId));

  const accountAndSession = () => ({
    account: {
      id: ACCOUNT_ID,
      displayName: "Test person",
      role: "owner",
      createdAt: startedAt,
      disabledAt: null,
    },
    session: {
      id: SESSION_ID,
      accountId: ACCOUNT_ID,
      familyId: `sfam_${"f".repeat(22)}`,
      clientLabel: "Test phone",
      kind: "native",
      createdAt: startedAt,
      expiresAt: startedAt + HOUR_MS,
      lastSeenAt: startedAt,
      replacedBySessionId: null,
      revokedAt: null,
      revocationReasonCode: null,
    },
  });

  /** Refuses a request without this session's token and a proof by its device key. */
  const requireSession = (headers: Headers, method: string, url: string): void => {
    const token = headers.get("authorization")?.replace(/^DPoP /u, "") ?? null;
    if (session === null || token !== session.token) throw new HubRefusal(401, "session_invalid");
    if (verifyProof(headers.get("dpop"), { method, url, token }) !== session.keyThumbprint) {
      throw new HubRefusal(401, "session_invalid");
    }
  };

  const issueTicket = async (body: unknown) => {
    const request = Schema.decodeUnknownSync(NativeAccountGrantRelayTicketRequest)(body);
    const node = nodes.find((candidate) => candidate.id === request.nodeId);
    if (node === undefined) throw new HubRefusal(404, "node_not_found");
    if (enrollment === null) throw new HubRefusal(409, "enrollment_required");
    sequence += 1;
    const now = Date.now();
    const statement = await node.advertisement();
    const ticketId = RelayTicketId.make(`rtk_${suffix(sequence)}`);
    const claims = encodeHubDeviceGrantClaims({
      issuerHubOrigin: origin,
      keyId: grantKey.keyId,
      grantId: HubDeviceGrantId.make(`hgr_${suffix(sequence)}`),
      accountId: HubAccountId.make(ACCOUNT_ID),
      accountAuthEpoch: E2eeAuthorizationEpoch.make(1),
      enrollmentId: enrollment.enrollmentId,
      enrollmentRevision: request.enrollmentRevision,
      deviceAuthEpoch: E2eeAuthorizationEpoch.make(1),
      deviceIdentityPublicKey: fromBase64Url(enrollment.identityPublicKey),
      deviceAgreementPublicKey: fromBase64Url(enrollment.agreementPublicKey),
      clientPrekeyCertificateDigest: fromBase64Url(enrollment.clientPrekeyCertificateDigest),
      nodeId: RelayNodeId.make(statement.material.nodeId),
      nodeIdentityPublicKey: statement.nodeIdentityPublicKey,
      nodeAgreementPublicKey: statement.material.agreementPublicKey,
      nodeContinuityId: NodeE2eeContinuityId.make(statement.material.continuityId),
      nodePolicyGeneration: statement.policyGeneration,
      nodeCapabilityStatementDigest: statement.statementDigest,
      relayTicketId: ticketId,
      maximumRole: role,
      capabilities: [CAPABILITY],
      issuedAt: now,
      notBefore: now - 1_000,
      expiresAt: now + 60_000,
      nonce: crypto.getRandomValues(new Uint8Array(32)),
    });
    const envelope = encodeHubDeviceGrantEnvelope(
      claims,
      Uint8Array.from(sign(null, encodeHubDeviceGrantSigningEnvelope(claims), hubKey.privateKey)),
    );
    const ticket = secret();
    tickets.set(ticket, {
      node,
      context: [
        E2EE_SUITE_ACCOUNT_GRANT_25519_CHACHAPOLY_SHA256,
        ticketId,
        RelayE2eeDigest.make(Uint8Array.from(e2eeSha256(envelope))),
        RelayE2eeDigest.make(Uint8Array.from(statement.statementDigest)),
      ],
    });
    return {
      protocolVersion: 1,
      ticket,
      ticketId,
      expiresAt: now + 60_000,
      protocolMajor: 1,
      protocolMinor: 3,
      suiteId: E2EE_SUITE_ACCOUNT_GRANT_25519_CHACHAPOLY_SHA256,
      deviceGrant: base64Url(envelope),
      deviceGrantDigest: base64Url(e2eeSha256(envelope)),
      nodeCapabilityStatement: base64Url(statement.statement),
      nodeCapabilityStatementDigest: base64Url(statement.statementDigest),
      keysetGeneration: KEYSET_GENERATION,
      capability: request.capability,
      effectiveRole: role,
    };
  };

  const answer = async (
    method: string,
    url: URL,
    headers: Headers,
    body: unknown,
  ): Promise<unknown> => {
    const mint = () => verifyProof(headers.get("dpop"), { method, url: url.href, token: null });
    switch (url.pathname) {
      case NATIVE_HANDOFF_CAPABILITY_PATH:
        return {
          service: "ryco-hub",
          protocolVersion: NATIVE_HANDOFF_PROTOCOL_VERSION,
          nativeHandoff: { mode: NATIVE_HANDOFF_MODE, version: NATIVE_HANDOFF_VERSION },
          relyingParty: { id: url.hostname, displayName: "Test Hub" },
        };
      case "/api/auth/bootstrap-status":
        mint();
        return { available: false };
      case NATIVE_PUSH_CAPABILITY_PATH:
        if (options.pushTopics === undefined) throw new HubRefusal(404, "not_found");
        return {
          protocolVersion: 1,
          platforms: ["ios"],
          topics: options.pushTopics,
          ...(options.liveActivities === true
            ? { liveActivities: true, liveActivityStart: true }
            : {}),
        };
      case NATIVE_HANDOFF_START_PATH: {
        mint();
        const handoffId = secret();
        handoffs.set(handoffId, Schema.decodeUnknownSync(NativeHandoffStartRequest)(body));
        return {
          handoffId,
          authorizationUrl: `${origin}/native/authorize/${handoffId}`,
          expiresAt: Date.now() + 60_000,
        };
      }
      case NATIVE_HANDOFF_REDEEM_PATH: {
        const keyThumbprint = mint();
        const redeem = Schema.decodeUnknownSync(NativeHandoffRedeemRequest)(body);
        const handoff = handoffs.get(redeem.handoffId);
        if (
          handoff === undefined ||
          codes.get(redeem.handoffId) !== redeem.code ||
          sha256(redeem.codeVerifier) !== handoff.codeChallenge
        ) {
          throw new HubRefusal(401, "authentication_failed");
        }
        handoffs.delete(redeem.handoffId);
        codes.delete(redeem.handoffId);
        session = { token: secret(), keyThumbprint };
        return { ...accountAndSession(), token: session.token };
      }
      default:
        requireSession(headers, method, url.href);
    }
    const revoked = /^\/api\/admin\/nodes\/([^/]+)\/revoke$/u.exec(url.pathname)?.[1];
    if (revoked !== undefined) {
      const index = nodes.findIndex((node) => node.id === revoked);
      if (role !== "owner") throw new HubRefusal(403, "forbidden");
      if (index < 0 || unlisted.has(index)) throw new HubRefusal(404, "not_found");
      unlisted.add(index);
      return { ok: true };
    }
    switch (url.pathname) {
      case "/api/auth/session":
        return accountAndSession();
      case "/api/auth/logout":
        session = null;
        return {};
      case "/api/nodes":
        await directoryHold;
        return {
          nodes: nodes.flatMap((_, index) =>
            unlisted.has(index)
              ? []
              : [
                  {
                    ...selectedNodeRecord(index),
                    presence: { online: !offline.has(index), lastHeartbeatAt: Date.now() },
                  },
                ],
          ),
        };
      case NATIVE_E2EE_CURRENT_DEVICE_PATH: {
        const now = Date.now();
        enrollment = Schema.decodeUnknownSync(NativeE2eeEnrollmentUpsertRequest)(body);
        return {
          protocolVersion: 1,
          enrollment: {
            enrollmentId: enrollment.enrollmentId,
            enrollmentRevision: 1,
            accountAuthEpoch: 1,
            deviceAuthEpoch: 1,
            platform: enrollment.platform,
            appVersion: enrollment.appVersion,
            reportedKeyBacking: enrollment.reportedKeyBacking,
            deviceLabel: enrollment.deviceLabel,
            identityFingerprint: enrollment.identityFingerprint,
            agreementFingerprint: enrollment.agreementFingerprint,
            clientPrekeyCertificateDigest: enrollment.clientPrekeyCertificateDigest,
            certificateExpiresAt: enrollment.certificateExpiresAt,
            status: "active",
            createdAt: now,
            updatedAt: now,
            lastUsedAt: null,
            revokedAt: null,
          },
        };
      }
      case NATIVE_PUSH_REGISTRATION_PATH:
        push.registration =
          method === "DELETE" ? null : Schema.decodeUnknownSync(NativePushRegistrationInput)(body);
        return {};
      case NATIVE_E2EE_GRANT_KEYS_PATH:
        return {
          protocolVersion: 1,
          generation: KEYSET_GENERATION,
          keys: [{ ...grantKey, publicKey: base64Url(grantKey.publicKey) }],
        };
      case NATIVE_ACCOUNT_GRANT_RELAY_TICKET_PATH:
        return await issueTicket(body);
      default:
        throw new HubRefusal(404, "not_found");
    }
  };

  /** One relay connection of the phone, authenticated by its ticket in the first frame. */
  class PhoneSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = PhoneSocket.CONNECTING;
    readonly bufferedAmount = 0;
    binaryType = "blob";
    #channel: { readonly node: FakeNode; readonly id: RelayChannelId } | null = null;
    #lost = false;

    constructor(
      url: string,
      _protocols?: string | string[],
      { headers }: { readonly headers?: Readonly<Record<string, string>> } = {},
    ) {
      super();
      sockets.add(this);
      setTimeout(() => {
        if (this.readyState !== PhoneSocket.CONNECTING) return;
        const upgrade = new URL(url);
        try {
          if (!reachable || upgrade.pathname !== "/v1/relay/client")
            throw new Error("Unreachable.");
          requireSession(new Headers(headers), "GET", url);
        } catch {
          this.dispatchEvent(new Event("error"));
          this.close(1006, "refused");
          return;
        }
        this.readyState = PhoneSocket.OPEN;
        this.dispatchEvent(new Event("open"));
      }, 0);
    }

    /** See `loseSockets`. */
    lose(): () => void {
      this.#lost = true;
      this.#leaveNode();
      sockets.delete(this);
      return () => this.#end(1006, "");
    }

    send(value: string | ArrayBufferLike | ArrayBufferView): void {
      if (this.#lost) return;
      const decoded = decodeRelayFrame(toBytes(value));
      if (!decoded.ok) throw new Error("The phone emitted an invalid relay frame.");
      const frame = decoded.value;
      if (frame.type === "auth" && frame.peer === "client") {
        this.#authenticate(base64Url(frame.relayTicket));
      } else if (frame.type === "ping") {
        this.#deliver({ type: "pong", ...RELAY_VERSION, nonce: frame.nonce });
      } else if ("channelId" in frame) {
        const channel = this.#channel;
        if (channel !== null) setTimeout(() => channel.node.deliver(frame), 0);
      }
    }

    #authenticate(ticketMaterial: string): void {
      const ticket = tickets.get(ticketMaterial);
      tickets.delete(ticketMaterial);
      if (ticket === undefined) {
        this.close(4401, "ticket_invalid");
        return;
      }
      sequence += 1;
      const channelId = RelayChannelId.make(`ch_${suffix(sequence)}`);
      const { node, context } = ticket;
      this.#channel = { node, id: channelId };
      relays.set(channelId, (bytes) => this.#deliverBytes(bytes));
      channels.push({
        nodeId: node.id,
        channelId,
        mode: () => node.channels.get(channelId)?.mode() ?? "closed",
        open: () => this.readyState === PhoneSocket.OPEN,
        drop: () => this.close(1006, "dropped"),
      });
      const open: RelayFrame = {
        type: "channel.open",
        ...RELAY_VERSION,
        channelId,
        capability: CAPABILITY,
        effectiveRole: role,
        accountGrantContext: context,
      };
      this.#deliver({ type: "ready", ...RELAY_VERSION, limits: RELAY_INITIAL_LIMITS });
      this.#deliver(open);
      node.deliver(open);
    }

    #deliver(frame: RelayFrame): void {
      this.#deliverBytes(encodeRelay(frame));
    }

    #deliverBytes(bytes: Uint8Array): void {
      const owned = Uint8Array.from(bytes);
      setTimeout(() => {
        if (this.readyState !== PhoneSocket.OPEN) return;
        this.dispatchEvent(new MessageEvent("message", { data: owned.buffer }));
      }, 0);
    }

    close(code = 1000, reason = ""): void {
      if (this.readyState >= PhoneSocket.CLOSING) return;
      this.readyState = PhoneSocket.CLOSING;
      sockets.delete(this);
      this.#leaveNode();
      // Nobody answers the goodbye of a lost one.
      if (!this.#lost) setTimeout(() => this.#end(code, reason), 0);
    }

    #end(code: number, reason: string): void {
      if (this.readyState === PhoneSocket.CLOSED) return;
      this.readyState = PhoneSocket.CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: code === 1000 }));
    }

    #leaveNode(): void {
      const channel = this.#channel;
      this.#channel = null;
      if (channel === null) return;
      relays.delete(channel.id);
      channel.node.deliver({ type: "channel.close", ...RELAY_VERSION, channelId: channel.id });
    }
  }

  return {
    origin,
    nodeIds: nodes.map((node) => node.id),
    environmentIds,
    requests,
    channels,
    commands,
    push,
    WebSocket: PhoneSocket,
    fetch: async (target, init) => {
      const url = new URL(target);
      const method = init?.method ?? "GET";
      if (!reachable) throw new TypeError("The network is gone.");
      if (url.origin !== origin) throw new TypeError(`Nothing answers at ${url.origin}.`);
      requests.push(`${method} ${url.pathname}`);
      try {
        const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        return Response.json(await answer(method, url, new Headers(init?.headers), body));
      } catch (error) {
        if (!(error instanceof HubRefusal)) throw error;
        return Response.json({ error: error.code }, { status: error.status });
      }
    },
    approveSignIn: (authorizationUrl) => {
      const handoffId = new URL(authorizationUrl).pathname.split("/").at(-1) ?? "";
      const handoff = handoffs.get(handoffId);
      if (handoff === undefined) throw new Error("The Hub did not start this sign-in.");
      const code = secret();
      codes.set(handoffId, code);
      const query = new URLSearchParams({ code, state: handoff.state, handoff_id: handoffId });
      return `${handoff.redirectUri}?${query.toString()}`;
    },
    nodeErrors: () => nodes.flatMap((node) => node.errors),
    endSession: () => {
      session = null;
    },
    holdShells: () => {
      let release = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      shellHold = hold;
      return () => {
        if (shellHold === hold) shellHold = null;
        release();
      };
    },
    setOnline: (nodeIndex, online) => {
      if (online) offline.delete(nodeIndex);
      else offline.add(nodeIndex);
    },
    setListed: (nodeIndex, listed) => {
      if (listed) unlisted.delete(nodeIndex);
      else unlisted.add(nodeIndex);
    },
    holdDirectory: () => {
      let release = () => {};
      directoryHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    setReachable: (next) => {
      reachable = next;
      if (!next) for (const socket of [...sockets]) socket.close(1006, "unreachable");
    },
    loseSockets: () => {
      const reports = [...sockets].map((socket) => socket.lose());
      return () => {
        for (const report of reports) report();
      };
    },
    dispose: async () => {
      for (const socket of [...sockets]) socket.close();
      await Promise.all(nodes.map((node) => node.close()));
    },
  };
}
