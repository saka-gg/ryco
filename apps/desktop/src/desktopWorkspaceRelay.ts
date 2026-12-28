import * as Crypto from "node:crypto";

import type { DesktopWorkspaceTransportEvent, EnvironmentId } from "@ryco/contracts";
import type { WorkspaceNativeTrustState } from "@ryco/client-runtime/state/workspace";
import {
  HostedRelayEngine,
  probeStreamRelayPayloadInflater,
  type HostedRelaySocketCallbacks,
  type RelayE2eeProvider,
  type RelaySocket,
} from "@ryco/client-runtime/relay";
import {
  EarlyRelaySocket,
  type AdoptedEarlyRelaySocket,
  type EarlySocketLike,
} from "@ryco/client-runtime/relay/earlyRelaySocket";
import {
  makeRelayE2eeInitiator,
  type RelayE2eeInitiatorAttempt,
} from "@ryco/client-runtime/relay/e2ee";
import WebSocket, { type RawData } from "ws";

import type {
  DesktopNativeE2eeHandshakeService,
  DesktopNativeE2eePreparation,
} from "./desktopNativeE2eeHandshake.ts";

const MAX_TRANSPORTS = 8;
const MAX_APPLICATION_FRAME_BYTES = 16 * 1024 * 1024;
const PREPARED_LIFETIME_MS = 30_000;
/**
 * How long an environment's relay attempts run without payload compression
 * after one ended on a compressed payload it could not deliver. Long enough to
 * stop a reconnect loop; bounded so a transient fault does not cost the
 * compression until the app restarts.
 */
export const RELAY_COMPRESSION_RETRY_AFTER_MS = 10 * 60_000;
/**
 * How long a machine may leave what was sent to it without a sound before the
 * account session socket is asked whether it still lives. Its own heartbeat
 * takes up to 45 s to notice a path that died without a close, and until then
 * every new attempt would ride the dead socket.
 */
export const RELAY_SILENCE_MS = 5_000;
/**
 * Relay payload compression: the main process inflates with the same
 * `DecompressionStream("deflate-raw")` path the browser uses (Node ships it).
 */
const RELAY_PAYLOAD_INFLATER = probeStreamRelayPayloadInflater(
  () => new DecompressionStream("deflate-raw"),
);

export type { DesktopWorkspaceTransportEvent } from "@ryco/contracts";

export interface DesktopWorkspaceRelayTarget {
  readonly accountId: string;
  readonly nodeId: string;
  readonly environmentId: EnvironmentId;
  readonly relayUrl: string;
  readonly nativeTrust: WorkspaceNativeTrustState;
}

export interface DesktopWorkspaceRelayAuthority {
  readonly resolveTarget: (
    environmentId: EnvironmentId,
    pairingOnly: boolean,
  ) => Promise<DesktopWorkspaceRelayTarget | null>;
  readonly prepareE2ee: (
    target: DesktopWorkspaceRelayTarget,
    pairingOnly: boolean,
  ) => Promise<DesktopNativeE2eePreparation>;
  readonly handshake: () => Promise<DesktopNativeE2eeHandshakeService>;
  readonly issueTicket: (
    target: DesktopWorkspaceRelayTarget,
  ) => Promise<{ readonly ticket: string; readonly expiresAt: number }>;
  readonly authorizeUpgrade: (
    target: DesktopWorkspaceRelayTarget,
  ) => Promise<Readonly<Record<string, string>>>;
  readonly onAccountAuthorizationRevoked?: () => void;
}

interface DesktopWorkspaceRelayConnection {
  readonly send: (bytes: Uint8Array) => void;
  readonly close: () => void;
}

/** A thread window shares the account's relay manager, never another window's frames. */
export interface ThreadRelayOwner {
  readonly environmentId: EnvironmentId;
  /** Bound by main at launch. Local and saved environments have no Hub authority. */
  readonly access: { readonly accountId: string; readonly nodeId: string } | null;
  readonly emit: (event: DesktopWorkspaceTransportEvent) => void;
}

interface PreparedTransport {
  readonly owner: ThreadRelayOwner | undefined;
  readonly emit: (event: DesktopWorkspaceTransportEvent) => void;
  readonly environmentId: EnvironmentId;
  readonly pairingOnly: boolean;
  readonly expiresAt: number;
  active: DesktopWorkspaceRelayConnection | null;
  activating: boolean;
  /** Runs while something sent waits for any sound from the machine. */
  silence: ReturnType<typeof setTimeout> | undefined;
  cleanup: () => void;
}

function opaqueTransportId(): string {
  return Crypto.randomBytes(24).toString("base64url");
}

/**
 * One inbound frame as bytes, or null when it is too large.
 *
 * The socket asks `ws` for `arraybuffer`, which hands the listener an
 * ArrayBuffer nothing else references, so it is wrapped as is: the relay engine
 * owns it from here and wipes it once decoded. A Buffer (only delivered if the
 * binary type ever changes) can be a window onto a chunk shared with later
 * frames, so it is copied out before the engine can wipe it.
 */
export function bytesFromRawData(data: RawData): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) {
    const total = data.reduce((sum, part) => sum + part.byteLength, 0);
    if (total > MAX_APPLICATION_FRAME_BYTES) return null;
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const part of data) {
      combined.set(part, offset);
      offset += part.byteLength;
    }
    return combined;
  }
  const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return view.byteLength <= MAX_APPLICATION_FRAME_BYTES ? Uint8Array.from(view) : null;
}

/**
 * A `ws` socket as the early socket drives it. `ws` registers the `open`,
 * `message`, `close` and `error` events through `addEventListener`, but types
 * the event name per event rather than as any string.
 */
type RelayUpgradeSocket = WebSocket & EarlySocketLike;

/** Opens a relay upgrade socket with its authorization headers. */
function openRelayWebSocket(
  url: string,
  headers: Readonly<Record<string, string>>,
): RelayUpgradeSocket {
  return new WebSocket(url, { headers }) as RelayUpgradeSocket;
}

function nativeAttempt(input: {
  readonly target: DesktopWorkspaceRelayTarget;
  readonly preparation: Extract<DesktopNativeE2eePreparation, { readonly kind: "native" }>;
  readonly handshake: DesktopNativeE2eeHandshakeService;
}): RelayE2eeInitiatorAttempt {
  return {
    hubOrigin: new URL(input.target.relayUrl).origin.replace(/^ws/u, "http"),
    selectionClass: "latched",
    legacyPermitted: false,
    pairingOnly: input.preparation.pairingOnly,
    localSuitePreference: [input.preparation.suiteId],
    credentials: input.preparation.credentials,
    ...(input.preparation.verifiedPin === undefined
      ? {}
      : { verifiedPin: input.preparation.verifiedPin }),
    accountId: input.target.accountId,
    ...(input.preparation.acceptedPolicyGeneration === undefined
      ? {}
      : {
          acceptedPolicyGeneration: input.preparation.acceptedPolicyGeneration,
        }),
    nativeHandshake: {
      start: (startInput) => input.handshake.start(input.preparation.attemptHandle, startInput),
      finish: (handle, payload) => Promise.resolve(input.handshake.finish(handle, payload)),
      destroy: (handle) => input.handshake.destroy(handle),
    },
  };
}

/** Everything the relay engine of one attempt needs except its socket. */
function engineOptions(input: DesktopWorkspaceRelaySocketInput) {
  return {
    ticket: input.ticket,
    ticketExpiresAt: input.ticketExpiresAt,
    callbacks: input.callbacks,
    e2ee: input.e2ee,
    ...(input.relayCompression && RELAY_PAYLOAD_INFLATER !== undefined
      ? { inflater: RELAY_PAYLOAD_INFLATER }
      : {}),
    timers: {
      now: Date.now,
      setTimeout: (callback: () => void, ms: number) => globalThis.setTimeout(callback, ms),
      clearTimeout: (id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
      queueMicrotask: (callback: () => void) => globalThis.queueMicrotask(callback),
    },
    events: {
      onOpen: input.events.open,
      onData: input.events.message,
      onError: input.events.error,
      onClose: input.events.close,
    },
  };
}

class DesktopWorkspaceRelaySocket {
  readonly #engine: HostedRelayEngine;

  constructor(input: {
    readonly target: DesktopWorkspaceRelayTarget;
    readonly ticket: string;
    readonly ticketExpiresAt: number;
    /**
     * The transport: the upgrade socket this attempt owns, opened through the manager's socket
     * port, or a logical stream of the account session socket (`desktopHubSession.ts`).
     */
    readonly upgrade:
      | AdoptedEarlyRelaySocket<RelayUpgradeSocket>
      | { readonly stream: RelaySocket };
    readonly e2ee: RelayE2eeProvider;
    /** §4.6: `false` after an earlier attempt for this environment failed on compression. */
    readonly relayCompression: boolean;
    readonly callbacks: HostedRelaySocketCallbacks;
    readonly events: {
      readonly open: () => void;
      readonly message: (bytes: Uint8Array) => void;
      readonly error: () => void;
      readonly close: (code: number, reason: string) => void;
    };
  }) {
    const { upgrade } = input;
    if ("stream" in upgrade) {
      this.#engine = new HostedRelayEngine({
        ...engineOptions(input),
        socket: upgrade.stream,
      });
      return;
    }
    const socket = upgrade.socket;
    socket.binaryType = "arraybuffer";
    const openListeners: Array<() => void> = [];
    const messageListeners: Array<(bytes: Uint8Array) => void> = [];
    const closeListeners: Array<(reason?: string) => void> = [];
    const errorListeners: Array<() => void> = [];
    const relaySocket: RelaySocket = {
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      get readyState() {
        return socket.readyState;
      },
      // The engine wipes its frame as soon as this returns, while `ws` can keep
      // the buffer past that (compression, write queue), so `ws` gets its own.
      send: (bytes) => socket.send(Buffer.from(bytes)),
      close: (code, reason) => socket.close(code, reason),
      onOpen: (listener) => openListeners.push(listener),
      onBinaryMessage: (listener) => messageListeners.push(listener),
      onClose: (listener) => closeListeners.push(listener),
      onError: (listener) => errorListeners.push(listener),
    };
    try {
      this.#engine = new HostedRelayEngine({ ...engineOptions(input), socket: relaySocket });
    } catch (error) {
      // The adopted socket has no other owner left; it carries no authority yet.
      socket.close(1000, "closed");
      throw error;
    }
    const handleOpen = () => {
      for (const listener of openListeners) listener();
    };
    const handleMessage = (bytes: Uint8Array | null) => {
      if (bytes === null) {
        this.#engine.reportUndecodableMessage("frame_too_large");
        return;
      }
      for (const listener of messageListeners) listener(bytes);
    };
    const handleClose = (reason: string) => {
      for (const listener of closeListeners) listener(reason);
    };
    const handleError = () => {
      for (const listener of errorListeners) listener();
    };
    // What the socket received while it waited for this attempt is replayed
    // first, in order, then every later event arrives as it happens. Text
    // frames reach the listener as strings, binary ones as the ArrayBuffer.
    upgrade.attach({
      open: handleOpen,
      message: (data) =>
        handleMessage(typeof data === "string" ? null : bytesFromRawData(data as RawData)),
      close: (reason) => handleClose(reason ?? ""),
      error: handleError,
    });
  }

  send(bytes: Uint8Array): void {
    if (bytes.byteLength > MAX_APPLICATION_FRAME_BYTES) {
      throw new Error("Desktop workspace RPC frame is too large.");
    }
    // The engine copies whatever it keeps, so the caller's bytes are sent as is.
    this.#engine.send(bytes);
  }

  close(): void {
    this.#engine.close(1000, "");
  }
}

type DesktopWorkspaceRelaySocketInput = ConstructorParameters<
  typeof DesktopWorkspaceRelaySocket
>[0];
type DesktopWorkspaceRelaySocketFactory = (
  input: DesktopWorkspaceRelaySocketInput,
) => DesktopWorkspaceRelayConnection;

/** Main-process owner for authenticated, E2EE relay sockets addressed by opaque handles. */
export class DesktopWorkspaceRelayManager {
  readonly #authority: DesktopWorkspaceRelayAuthority;
  readonly #emit: (event: DesktopWorkspaceTransportEvent) => void;
  readonly #onTransportLost: (environmentId: EnvironmentId) => void;
  readonly #onSuspect: () => void;
  readonly #now: () => number;
  readonly #socketFactory: DesktopWorkspaceRelaySocketFactory;
  readonly #createUpgradeSocket: typeof openRelayWebSocket;
  readonly #sessionStream: () => (() => RelaySocket) | undefined;
  readonly #transports = new Map<string, PreparedTransport>();
  /**
   * Environments whose relay attempts run without payload compression, because
   * one ended on a compressed payload it could not deliver (§4.6.5), and until
   * when. Cleared on `dispose` (an account or session change).
   */
  readonly #compressionDisabledUntil = new Map<EnvironmentId, number>();

  constructor(input: {
    readonly authority: DesktopWorkspaceRelayAuthority;
    readonly emit: (event: DesktopWorkspaceTransportEvent) => void;
    /**
     * A machine transport ended that neither the renderer nor main closed: its
     * relay dropped, or its attempt failed. Verification transports are not
     * reported.
     */
    readonly onTransportLost?: (environmentId: EnvironmentId) => void;
    /** A machine went quiet: the socket that carries it may be dead (`HostedHubSession.probe`). */
    readonly onSuspect?: () => void;
    readonly now?: () => number;
    readonly socketFactory?: DesktopWorkspaceRelaySocketFactory;
    /** Opens every relay upgrade socket: the one started beside the ticket request and its replacement. */
    readonly createUpgradeSocket?: typeof openRelayWebSocket;
    /**
     * A stream factory while the account session socket is online (`desktopHubSession.ts`): an
     * attempt then rides a stream of it instead of opening a socket of its own.
     */
    readonly sessionStream?: () => (() => RelaySocket) | undefined;
  }) {
    this.#sessionStream = input.sessionStream ?? (() => undefined);
    this.#authority = input.authority;
    this.#emit = input.emit;
    this.#onTransportLost = input.onTransportLost ?? (() => undefined);
    this.#onSuspect = input.onSuspect ?? (() => undefined);
    this.#now = input.now ?? Date.now;
    this.#socketFactory =
      input.socketFactory ?? ((socketInput) => new DesktopWorkspaceRelaySocket(socketInput));
    this.#createUpgradeSocket = input.createUpgradeSocket ?? openRelayWebSocket;
  }

  #openUpgradeSocket(
    target: DesktopWorkspaceRelayTarget,
    prepareUpgradeHeaders: () => Promise<Readonly<Record<string, string>>>,
  ): EarlyRelaySocket<RelayUpgradeSocket> {
    return new EarlyRelaySocket<RelayUpgradeSocket>({
      url: target.relayUrl,
      prepareUpgradeHeaders,
      createSocket: this.#createUpgradeSocket,
    });
  }

  prepare(environmentId: EnvironmentId, owner?: ThreadRelayOwner): string {
    if (owner && (!owner.access || owner.environmentId !== environmentId))
      throw new Error("Machine unavailable.");
    return this.#prepare(environmentId, false, owner);
  }

  prepareVerification(environmentId: EnvironmentId): string {
    return this.#prepare(environmentId, true);
  }

  #prepare(environmentId: EnvironmentId, pairingOnly: boolean, owner?: ThreadRelayOwner): string {
    this.#prune();
    if (this.#transports.size >= MAX_TRANSPORTS) {
      throw new Error("Desktop workspace transport capacity is unavailable.");
    }
    const transportId = opaqueTransportId();
    this.#transports.set(transportId, {
      owner,
      emit: owner?.emit ?? this.#emit,
      environmentId,
      pairingOnly,
      expiresAt: this.#now() + PREPARED_LIFETIME_MS,
      active: null,
      activating: false,
      silence: undefined,
      cleanup: () => undefined,
    });
    return transportId;
  }

  async activate(transportId: string, owner?: ThreadRelayOwner): Promise<void> {
    this.#prune();
    const prepared = this.#transports.get(transportId);
    if (
      !prepared ||
      prepared.owner !== owner ||
      prepared.active !== null ||
      prepared.activating ||
      prepared.expiresAt <= this.#now()
    ) {
      throw new Error("Desktop workspace transport is unavailable.");
    }
    prepared.activating = true;
    const isCurrent = () => this.#transports.get(transportId) === prepared;
    let preparation: Extract<DesktopNativeE2eePreparation, { readonly kind: "native" }> | undefined;
    let handshake: DesktopNativeE2eeHandshakeService | undefined;
    let earlySocket: EarlyRelaySocket<RelayUpgradeSocket> | undefined;
    let releaseSecurityHelper: (() => void) | undefined;
    let destroyed = false;
    const cleanup = () => {
      this.#heard(prepared);
      // Safe to repeat. Has no effect on an early socket the relay socket adopted.
      earlySocket?.discard();
      releaseSecurityHelper?.();
      releaseSecurityHelper = undefined;
      if (preparation && handshake && !destroyed) {
        destroyed = true;
        handshake.destroy(preparation.attemptHandle);
      }
    };
    prepared.cleanup = cleanup;
    let failureCode = 4401;
    let retryable = true;
    let retryAfterMs: number | undefined;
    let failureReason = "Relay unavailable";
    try {
      const target = await this.#authority.resolveTarget(
        prepared.environmentId,
        prepared.pairingOnly,
      );
      if (!isCurrent()) return;
      if (
        !target ||
        target.environmentId !== prepared.environmentId ||
        (owner &&
          (target.accountId !== owner.access?.accountId || target.nodeId !== owner.access.nodeId))
      ) {
        throw new Error("Desktop workspace target is unavailable.");
      }
      // Obtain the cleanup owner before allocating a native handshake. Capture
      // preparation independently so a sibling request failure cannot leak it.
      handshake = await this.#authority.handshake();
      if (!isCurrent()) return;
      // The relay session signs and borrows keys until it ends; keep the
      // security helper up instead of respawning it after its idle exit.
      releaseSecurityHelper = handshake.holdForRelay();
      // Start the upgrade authorization before the E2EE preparation and the
      // ticket request ask the security helper for anything, and open the
      // socket beside them, so its connect and TLS handshake overlap them. It
      // carries no authority until the ticket-bearing auth frame, and is
      // discarded unless the attempt below passes every check and adopts it.
      // On the account session socket the stream needs no upgrade of its own.
      const sessionStream = this.#sessionStream();
      const upgradeHeaders =
        sessionStream === undefined ? this.#authority.authorizeUpgrade(target) : undefined;
      if (upgradeHeaders !== undefined) {
        earlySocket = this.#openUpgradeSocket(target, () => upgradeHeaders);
      }
      let preparationFailed = false;
      const [resolvedPreparation, ticket] = await Promise.all([
        this.#authority.prepareE2ee(target, prepared.pairingOnly).then((value) => {
          if (value.kind === "native") preparation = value;
          if (!isCurrent() || preparationFailed) cleanup();
          return value;
        }),
        target.nativeTrust === "account-trusted" && !prepared.pairingOnly
          ? Promise.resolve(null)
          : this.#authority.issueTicket(target),
        // Awaited so an upgrade that cannot be authorized fails the attempt at
        // once instead of after the preparation and the ticket.
        upgradeHeaders,
      ]).catch((error: unknown) => {
        preparationFailed = true;
        cleanup();
        throw error;
      });
      if (!isCurrent()) {
        cleanup();
        return;
      }
      if (resolvedPreparation.kind === "unavailable") {
        retryAfterMs = resolvedPreparation.retryAfterMs;
        throw new Error("Desktop workspace target cannot be prepared now.");
      }
      if (resolvedPreparation.kind !== "native") {
        retryable = false;
        if (resolvedPreparation.kind === "update-required") {
          failureCode = 4406;
          failureReason = "Update required";
        }
        throw new Error("Desktop workspace target is not natively verified.");
      }
      preparation = resolvedPreparation;
      if (preparation.pairingOnly !== prepared.pairingOnly) {
        throw new Error("Desktop workspace target verification state changed.");
      }
      const relayTicket = preparation.relayTicket ?? ticket;
      if (
        relayTicket === null ||
        (target.nativeTrust === "account-trusted" && !prepared.pairingOnly) !==
          (preparation.relayTicket !== undefined)
      ) {
        throw new Error("Desktop workspace target trust state changed.");
      }
      const attempt = nativeAttempt({ target, preparation, handshake });
      // Every check has passed: adopt the early socket. One that timed out
      // waiting for its ticket, closed, or failed is replaced by a fresh socket
      // with a newly minted authorization, opened through the same port.
      let upgrade: DesktopWorkspaceRelaySocketInput["upgrade"] | null;
      if (sessionStream !== undefined) {
        upgrade = isCurrent() ? { stream: sessionStream() } : null;
      } else {
        let adopted = (await earlySocket?.adopt()) ?? null;
        if (adopted === null && isCurrent()) {
          earlySocket = this.#openUpgradeSocket(target, () =>
            this.#authority.authorizeUpgrade(target),
          );
          adopted = await earlySocket.adopt();
        }
        upgrade = adopted;
      }
      if (!isCurrent()) {
        if (upgrade !== null && "socket" in upgrade) upgrade.socket.close(1000, "closed");
        cleanup();
        return;
      }
      if (upgrade === null) throw new Error("Desktop workspace relay upgrade is unavailable.");
      const active = this.#socketFactory({
        target,
        ticket: relayTicket.ticket,
        ticketExpiresAt: relayTicket.expiresAt,
        upgrade,
        e2ee: (host) => makeRelayE2eeInitiator({ host, attempt }),
        relayCompression: this.#compressionAllowed(prepared.environmentId),
        callbacks: {
          onTransportStatus: () => undefined,
          onSessionStatus: () => undefined,
          onRole: () => undefined,
          onFailure: (failure) => {
            if (!isCurrent()) return;
            retryable = failure.retryable;
            retryAfterMs = failure.retryAfterMs;
            if (failure.compressionFailed === true) {
              this.#compressionDisabledUntil.set(
                prepared.environmentId,
                this.#now() + RELAY_COMPRESSION_RETRY_AFTER_MS,
              );
            }
            if (
              failure.enrollmentRevoked !== undefined &&
              target.nativeTrust === "account-trusted"
            ) {
              globalThis.queueMicrotask(() => {
                // The close event normally retires this handle first. Account
                // revocation is authoritative even after that normal retirement.
                this.#authority.onAccountAuthorizationRevoked?.();
                this.dispose();
              });
            }
          },
        },
        events: {
          open: () => {
            if (isCurrent()) prepared.emit({ type: "open", transportId });
          },
          message: (data) => {
            this.#heard(prepared);
            if (isCurrent()) prepared.emit({ type: "message", transportId, data });
          },
          // Publish the classified close as the terminal event. An earlier
          // generic error can make Effect close IPC before its retry policy arrives.
          error: () => undefined,
          close: (code, reason) => {
            cleanup();
            if (!isCurrent()) return;
            this.#transports.delete(transportId);
            prepared.emit({
              type: "close",
              transportId,
              code,
              reason,
              retryable,
              ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
            });
            this.#reportLost(prepared);
          },
        },
      });
      if (!isCurrent()) {
        active.close();
        cleanup();
        return;
      }
      prepared.active = active;
    } catch {
      cleanup();
      if (!isCurrent()) return;
      this.#transports.delete(transportId);
      prepared.emit({
        type: "close",
        transportId,
        code: failureCode,
        reason: failureReason,
        retryable,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
      this.#reportLost(prepared);
      throw new Error("Desktop workspace relay activation failed.");
    }
  }

  #reportLost(prepared: PreparedTransport): void {
    if (prepared.pairingOnly || prepared.owner) return;
    try {
      this.#onTransportLost(prepared.environmentId);
    } catch {
      // A listener failure must not disturb the transport's own teardown.
    }
  }

  send(transportId: string, bytes: Uint8Array, owner?: ThreadRelayOwner): void {
    const prepared = this.#transports.get(transportId);
    const transport = prepared?.owner === owner ? prepared?.active : null;
    if (!transport) throw new Error("Desktop workspace transport is unavailable.");
    transport.send(bytes);
    if (prepared !== undefined) {
      prepared.silence ??= setTimeout(() => {
        prepared.silence = undefined;
        this.#onSuspect();
      }, RELAY_SILENCE_MS);
    }
  }

  #heard(prepared: PreparedTransport): void {
    if (prepared.silence === undefined) return;
    clearTimeout(prepared.silence);
    prepared.silence = undefined;
  }

  close(transportId: string, owner?: ThreadRelayOwner): void {
    if (this.#transports.get(transportId)?.owner !== owner) return;
    this.#close(transportId, false);
  }

  /** Document replacement only retires the handles belonging to that document. */
  closeRenderer(owner?: ThreadRelayOwner): void {
    for (const [id, prepared] of this.#transports) {
      if (prepared.owner === owner) this.#close(id, true);
    }
  }

  #close(transportId: string, retryable: boolean): void {
    const prepared = this.#transports.get(transportId);
    if (!prepared) return;
    this.#transports.delete(transportId);
    try {
      prepared.active?.close();
    } finally {
      prepared.cleanup();
      // Main can close independently (sign-out, revocation, expiry). The
      // renderer must settle even when this handle never owned a socket.
      prepared.emit({
        type: "close",
        transportId,
        code: 1000,
        reason: "Workspace closed",
        retryable,
      });
    }
  }

  /**
   * Close every transport: the renderer document that held their handles is
   * gone (reloaded, crashed, its window closed). Its transports would otherwise
   * stay open, forward to a document that no longer knows them, keep the
   * account session socket in use and count against the transport limit.
   * Unlike `dispose`, what was learnt about compression stays: it belongs to
   * the account session, not to a document, and the closes are retryable:
   * nothing was refused, so a document that is still there after all (the
   * signal was wrong) connects again by itself instead of holding sockets that
   * were ended for good.
   */
  closeAll(): void {
    this.#closeEvery(true);
  }

  /** An account or session change: every transport closes and nothing learnt is kept. */
  dispose(): void {
    this.#closeEvery(false);
    this.#compressionDisabledUntil.clear();
  }

  #closeEvery(retryable: boolean): void {
    // Closing publishes an event; snapshot ownership before reentrant listeners run.
    const transportIds = Array.from(this.#transports.keys());
    for (const transportId of transportIds) this.#close(transportId, retryable);
  }

  #compressionAllowed(environmentId: EnvironmentId): boolean {
    const until = this.#compressionDisabledUntil.get(environmentId);
    if (until === undefined) return true;
    if (until > this.#now()) return false;
    this.#compressionDisabledUntil.delete(environmentId);
    return true;
  }

  /**
   * An attempt can outlive its handle without anything having refused it: the
   * machine slept while it was under way. The connection tries again.
   */
  #prune(): void {
    const now = this.#now();
    for (const [transportId, transport] of this.#transports) {
      if (transport.active === null && transport.expiresAt <= now) {
        this.#close(transportId, true);
      }
    }
  }
}

export const DESKTOP_WORKSPACE_MAX_RPC_FRAME_BYTES = MAX_APPLICATION_FRAME_BYTES;
