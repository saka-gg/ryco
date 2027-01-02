import { describe, expect, it } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@ryco/contracts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import {
  bindSelectedStatusLocalAuthority,
  type SelectedStatusLocalApproval,
} from "./SelectedStatusLocalAuthority.ts";

import {
  RELAY_INITIAL_LIMITS,
  type RelayErrorFrame,
  type RelayFrame,
  type RelayNodeAuthHandshake,
} from "@ryco/contracts/relay";
import {
  SELECTED_STATUS_RELAY_FEATURE,
  SELECTED_STATUS_RELAY_TYPE,
} from "@ryco/contracts/selected-status-relay";
import {
  decodeRelayFrame,
  encodeRelayFrame,
  encodeSelectedStatusRelayControl,
} from "@ryco/shared/relayCodec";

import { HubRelayAuthenticationError, type HubIdentityRuntimeShape } from "./HubIdentityRuntime.ts";
import {
  stubCrossDeviceApprovalService,
  stubIdentityE2eeAdmin,
  stubNativeNodeClaimService,
} from "./testUtils/e2eeOperatorStub.ts";
import { NODE_E2EE_FAIL_CLOSED_POLICY } from "../hubIdentity/NodeE2eePolicyStore.ts";
import type { HubRelaySocket, HubRelaySocketEventMap } from "./HubRelayTransport.ts";
import {
  relayErrorKind,
  RelayConnectionError,
  RelayConnectionSession,
  type RelaySessionScheduler,
  type SelectedStatusStagingOptions,
} from "./RelayConnectionSession.ts";

class FakeSocket implements HubRelaySocket {
  bufferedAmount = 0;
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  readonly listeners = new Map<string, Set<(event: never) => void>>();
  closeCalls = 0;

  send(data: Uint8Array): void {
    this.sent.push(Uint8Array.from(data));
  }

  close(): void {
    this.closeCalls += 1;
  }

  addEventListener<K extends keyof HubRelaySocketEventMap>(
    type: K,
    listener: (event: HubRelaySocketEventMap[K]) => void,
  ): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener as (event: never) => void);
    this.listeners.set(type, listeners);
  }

  removeEventListener<K extends keyof HubRelaySocketEventMap>(
    type: K,
    listener: (event: HubRelaySocketEventMap[K]) => void,
  ): void {
    this.listeners.get(type)?.delete(listener as (event: never) => void);
  }

  emit<K extends keyof HubRelaySocketEventMap>(type: K, event: HubRelaySocketEventMap[K]): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}

/**
 * Let the identity's proof finish before the test drives the socket. The
 * session opens its socket beside the proof, so a test modelling "the proof
 * was ready when the socket opened" must let the proof settle first.
 */
async function proofPrepared(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

function encoded(frame: RelayFrame): Uint8Array {
  const result = encodeRelayFrame(frame);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function identity(): HubIdentityRuntimeShape {
  let challenge = 0;
  return {
    backend: "keytar",
    localIntroduction: {
      descriptor: async () => {
        throw new Error("unused");
      },
      complete: async () => {
        throw new Error("unused");
      },
    },
    nativeNodeClaim: stubNativeNodeClaimService(),
    proveDirectRouteIdentity: async () => undefined,
    crossDeviceApproval: stubCrossDeviceApprovalService(),
    readPendingEnrollment: async () => null,
    leave: async () => undefined,
    readState: async () => {
      throw new Error("unused");
    },
    startEnrollment: async () => {
      throw new Error("unused");
    },
    pollEnrollment: async () => {
      throw new Error("unused");
    },
    cancelEnrollment: async () => undefined,
    createRelayAuthenticationFrame: async () => {
      challenge += 1;
      return {
        type: "auth",
        peer: "node",
        protocolMajor: 1,
        protocolMinor: 2,
        nodeId: `node_${"A".repeat(22)}`,
        nonce: new Uint8Array(32).fill(challenge),
        signature: new Uint8Array(64).fill(0x53),
      } as RelayNodeAuthHandshake;
    },
    stageKeyRotation: async () => ({ status: "awaiting_owner" }),
    resumeKeyRotation: async () => ({ status: "awaiting_owner" }),
    confirmAuthenticatedKey: async () => ({ continuityBreak: null }),
    readE2eePrekeyCertificate: async () => {
      throw new Error("unused");
    },
    readStoredE2eePrekey: async () => null,
    rotateE2eePrekey: async () => {
      throw new Error("unused");
    },
    withE2eePrekeySecret: async () => {
      throw new Error("unused");
    },
    readE2eeContinuity: async () => {
      throw new Error("unused");
    },
    breakE2eeContinuity: async () => undefined,
    adoptE2eeContinuityId: async () => {
      throw new Error("unused");
    },
    remintE2eeContinuityId: async () => {
      throw new Error("unused");
    },
    e2eePolicy: () => NODE_E2EE_FAIL_CLOSED_POLICY,
    e2eeAuthorizationAdmin: stubIdentityE2eeAdmin(),
    e2eeGeneration: () => 0,
    applyE2eePolicy: async () => {
      throw new Error("unused");
    },
    previewE2eePolicy: () => ({
      policy: NODE_E2EE_FAIL_CLOSED_POLICY,
      withdrawal: false,
      changed: false,
      counts: { legacy: 0, nxE2ee: 0, suiteWithdrawn: 0, abortedHandshakes: 0 },
    }),
    recoverE2eeGeneration: async () => {
      throw new Error("unused");
    },
    resetE2eeFallbackState: async () => {
      throw new Error("unused");
    },
    readE2eeAdvertisement: async () => ({
      kind: "unavailable" as const,
      reason: "identity_unavailable" as const,
    }),
    recordE2eeFallback: async () => undefined,
    stopE2eeInstrumentation: async () => undefined,
    readE2eeFallbackState: () => ({
      windowStartedAt: undefined,
      classes: {
        "peer-legacy": { occurrences: 0, ringOverflows: 0, lastOccurrenceAt: undefined },
        "advertisement-unavailable": {
          occurrences: 0,
          ringOverflows: 0,
          lastOccurrenceAt: undefined,
        },
      },
      ring: [],
    }),
    registerE2eeChannel: () => ({
      selectHandshake: () => ({
        establish: () => ({ kind: "entered" as const, established: () => undefined }),
      }),
      lockLegacy: () => ({ kind: "entered" as const }),
      release: () => undefined,
    }),
    e2eeClientAuthorization: {
      lookupClientAuthorization: () => undefined,
      reReadAuthorization: () => undefined,
      registerInFlightHandshake: () => ({
        establish: () => ({ kind: "refused" as const, reason: "authorization_withdrawn" as const }),
        release: () => undefined,
      }),
      // No record set, so §13.2 step 3 has no slot to admit one into.
      evaluatePairingAdmission: () => ({
        kind: "refused" as const,
        reason: "pending_cap_global" as const,
        spentPairingWindow: undefined,
      }),
      commitPairingAdmission: async () => undefined,
    },
  };
}

function identityAtMinor(protocolMinor: 2 | 3): HubIdentityRuntimeShape {
  return {
    ...identity(),
    createRelayAuthenticationFrame: async () =>
      ({
        type: "auth",
        peer: "node",
        protocolMajor: 1,
        protocolMinor,
        nodeId: `node_${"A".repeat(22)}`,
        nonce: new Uint8Array(32).fill(1),
        signature: new Uint8Array(64).fill(2),
      }) as RelayNodeAuthHandshake,
  };
}

describe("RelayConnectionSession", () => {
  it("maps canonical replacement, draining, revocation, and version errors", () => {
    const frame = (code: RelayErrorFrame["code"]): RelayErrorFrame =>
      ({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code,
        fatal: true,
      }) as RelayErrorFrame;
    expect(relayErrorKind(frame("connection_replaced"))).toBe("connection_replaced");
    expect(relayErrorKind(frame("server_draining"))).toBe("server_draining");
    expect(relayErrorKind(frame("node_revoked"))).toBe("revoked");
    expect(relayErrorKind(frame("protocol_unsupported"))).toBe("version_incompatible");
  });

  it("buffers post-ready frames until the connector activates ordered delivery", async () => {
    const socket = new FakeSocket();
    const routed: RelayFrame[] = [];
    const terminal: RelayConnectionError[] = [];
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: (frame) => routed.push(frame),
      onTerminal: (error) => terminal.push(error),
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    expect(socket.sent).toHaveLength(1);
    const auth = decodeRelayFrame(socket.sent[0]!);
    expect(auth.ok && auth.value.type).toBe("auth");
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    const ping = {
      type: "ping",
      protocolMajor: 1,
      protocolMinor: 2,
      nonce: new Uint8Array(8).fill(7),
    } as const;
    socket.emit("message", { data: encoded(ping) } as MessageEvent);
    expect(routed).toHaveLength(0);

    await expect(authenticating).resolves.toMatchObject({ type: "ready" });
    session.activateFrameDelivery();
    expect(routed).toHaveLength(1);
    expect(routed[0]).toMatchObject({ type: "ping" });
    expect(routed[0]?.type === "ping" && routed[0].nonce).toEqual(new Uint8Array(8).fill(7));
    expect(terminal).toHaveLength(0);
  });

  it("fails closed when the bounded post-ready frame buffer overflows", async () => {
    const socket = new FakeSocket();
    const terminal: RelayConnectionError[] = [];
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: (error) => terminal.push(error),
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await authenticating;

    for (let index = 0; index < 17; index += 1) {
      socket.emit("message", {
        data: encoded({
          type: "ping",
          protocolMajor: 1,
          protocolMinor: 2,
          nonce: new Uint8Array(8).fill(index),
        }),
      } as MessageEvent);
    }

    expect(terminal).toHaveLength(1);
    expect(terminal[0]?.kind).toBe("protocol_invalid");
    expect(socket.closeCalls).toBe(1);
    expect(() => session.activateFrameDelivery()).toThrow("Hub relay connection failed.");
  });

  it.each([
    ["sends the node's version beside the proof", "0.1.33", "0.1.33"],
    ["omits a version the frame schema would refuse", " 0.1.33 ", undefined],
    ["omits the version when none is known", undefined, undefined],
  ])("%s", async (_name, clientVersion, expected) => {
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      ...(clientVersion === undefined ? {} : { clientVersion }),
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    void session.authenticate().catch(() => undefined);
    await proofPrepared();
    socket.emit("open", {} as Event);
    await proofPrepared();
    const sent = socket.sent[0];
    if (sent === undefined) throw new Error("no auth frame sent");
    const decoded = decodeRelayFrame(sent);
    if (!decoded.ok || decoded.value.type !== "auth" || decoded.value.peer !== "node") {
      throw new Error("expected a node auth frame");
    }
    expect(decoded.value.clientVersion).toBe(expected);
    expect("clientVersion" in decoded.value).toBe(expected !== undefined);
    session.close();
  });

  it("lists the node's features beside the proof, leaving out names the schema refuses", async () => {
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      features: ["linked-access-check", " padded", "x".repeat(65)],
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    void session.authenticate().catch(() => undefined);
    await proofPrepared();
    socket.emit("open", {} as Event);
    await proofPrepared();
    const decoded = decodeRelayFrame(socket.sent[0]!);
    expect(decoded).toMatchObject({
      ok: true,
      value: { type: "auth", peer: "node", features: ["linked-access-check"] },
    });
    session.close();
  });

  it("negotiates minor 2 when a minor-3 node meets an older Hub", async () => {
    const socket = new FakeSocket();
    const routed: RelayFrame[] = [];
    const session = new RelayConnectionSession({
      identity: identityAtMinor(3),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: (frame) => routed.push(frame),
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await expect(authenticating).resolves.toMatchObject({ protocolMinor: 2 });
    session.activateFrameDelivery();

    socket.emit("message", {
      data: encoded({
        type: "ping",
        protocolMajor: 1,
        protocolMinor: 2,
        nonce: new Uint8Array(8),
      }),
    } as MessageEvent);
    expect(routed).toHaveLength(1);
  });

  it("refuses a ready minor newer than the node's signed offer", async () => {
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: identityAtMinor(2),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 3,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await expect(authenticating).rejects.toMatchObject({ kind: "version_incompatible" });
  });

  it("preserves opaque data bytes after wiping the transport buffer", async () => {
    const socket = new FakeSocket();
    const routed: RelayFrame[] = [];
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: (frame) => routed.push(frame),
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await authenticating;
    session.activateFrameDelivery();

    socket.emit("message", {
      data: encoded({
        type: "data",
        protocolMajor: 1,
        protocolMinor: 2,
        channelId: `ch_${"D".repeat(22)}` as never,
        sequence: 0 as never,
        payload: Uint8Array.of(0, 255, 128, 7),
      }),
    } as MessageEvent);

    expect(routed).toHaveLength(1);
    expect(routed[0]?.type === "data" && routed[0].payload).toEqual(Uint8Array.of(0, 255, 128, 7));
  });

  it("enforces the five-second authentication timeout and removes every listener", async () => {
    const socket = new FakeSocket();
    const callbacks = new Map<number, () => void>();
    let nextHandle = 0;
    const scheduler: RelaySessionScheduler = {
      setTimeout: (callback, milliseconds) => {
        expect(milliseconds).toBe(5_000);
        const handle = ++nextHandle;
        callbacks.set(handle, callback);
        return handle;
      },
      clearTimeout: (handle) => {
        callbacks.delete(handle as number);
      },
    };
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      scheduler,
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    [...callbacks.values()][0]?.();
    await expect(authenticating).rejects.toMatchObject({ kind: "authentication_timeout" });
    expect(socket.closeCalls).toBe(1);
    expect([...socket.listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
  });

  it("times out a socket that never opens so the connector can retry", async () => {
    const socket = new FakeSocket();
    const callbacks = new Set<() => void>();
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      scheduler: {
        setTimeout: (callback, milliseconds) => {
          expect(milliseconds).toBe(5_000);
          callbacks.add(callback);
          return callback;
        },
        clearTimeout: (handle) => callbacks.delete(handle as () => void),
      },
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await Promise.resolve();
    expect(callbacks.size).toBe(1);
    [...callbacks][0]?.();
    await expect(authenticating).rejects.toMatchObject({ kind: "network" });
    expect(socket.closeCalls).toBe(1);
    expect(socket.sent).toHaveLength(0);
    expect(callbacks.size).toBe(0);
    expect([...socket.listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
  });

  it.each(["opening", "authenticating"] as const)(
    "settles cancelled authentication while the socket is %s",
    async (phase) => {
      const socket = new FakeSocket();
      const session = new RelayConnectionSession({
        identity: identity(),
        transport: { open: () => socket },
        hubOrigin: "https://relay.example",
        onFrame: () => undefined,
        onTerminal: () => {
          throw new Error("Cancellation must not report a second terminal failure.");
        },
      });
      let outcome = "pending";
      const authenticating = session.authenticate().then(
        () => {
          outcome = "ready";
        },
        (error: unknown) => {
          outcome = error instanceof RelayConnectionError ? error.kind : "unknown";
        },
      );
      await Promise.resolve();
      if (phase === "authenticating") socket.emit("open", {} as Event);
      session.close();
      await Promise.resolve();
      await Promise.resolve();
      expect(outcome).toBe("network");
      await authenticating;
      expect(socket.closeCalls).toBe(1);
      expect([...socket.listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
    },
  );

  it("maps bounded fatal errors without retaining remote material", async () => {
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: identity(),
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code: "rate_limited",
        fatal: true,
        retryAfterMs: 30_000,
      }),
    } as MessageEvent);
    let error: unknown;
    try {
      await authenticating;
    } catch (cause) {
      error = cause;
    }
    expect(error).toMatchObject({ kind: "rate_limited", retryAfterMs: 30_000 });
    expect(String(error)).toBe("RelayConnectionError: Hub relay connection failed.");
  });

  it("recognizes the Hub's close for a displaced connection, and only that close", async () => {
    const closeKind = async (event: Partial<CloseEvent>) => {
      const socket = new FakeSocket();
      const terminal: RelayConnectionError[] = [];
      const session = new RelayConnectionSession({
        identity: identity(),
        transport: { open: () => socket },
        hubOrigin: "https://relay.example",
        onFrame: () => undefined,
        onTerminal: (error) => terminal.push(error),
      });
      const authenticating = session.authenticate();
      await proofPrepared();
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 2,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await authenticating;
      socket.emit("close", event as CloseEvent);
      expect(terminal).toHaveLength(1);
      return terminal[0]!.kind;
    };
    // The Hub displaces the older connection for one identity with exactly this
    // close and no error frame.
    expect(await closeKind({ code: 1012, reason: "connection_replaced" })).toBe(
      "connection_replaced",
    );
    expect(await closeKind({ code: 1012, reason: "" })).toBe("network");
    expect(await closeKind({ code: 1006, reason: "connection_replaced" })).toBe("network");
    expect(await closeKind({})).toBe("network");
  });

  it("marks a rejection of a proof old enough to have expired as stale", async () => {
    const rejection = async (proofTakesMs: number) => {
      let clock = 1_000_000;
      const socket = new FakeSocket();
      const base = identity();
      const session = new RelayConnectionSession({
        identity: {
          ...base,
          createRelayAuthenticationFrame: async (...input) => {
            clock += proofTakesMs;
            return base.createRelayAuthenticationFrame(...input);
          },
        },
        transport: { open: () => socket },
        hubOrigin: "https://relay.example",
        now: () => clock,
        onFrame: () => undefined,
        onTerminal: () => undefined,
      });
      const authenticating = session.authenticate();
      for (let turn = 0; turn < 10; turn += 1) await proofPrepared();
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "error",
          protocolMajor: 1,
          protocolMinor: 2,
          code: "authentication_failed",
          fatal: true,
        }),
      } as MessageEvent);
      return authenticating.then(
        () => "ready",
        (error: unknown) => (error instanceof RelayConnectionError ? error.kind : "unknown"),
      );
    };
    // The Hub cannot say why it refused, but a proof this old may simply have
    // outlived its 30-second challenge.
    await expect(rejection(25_000)).resolves.toBe("authentication_stale");
    await expect(rejection(100)).resolves.toBe("authentication_failed");
  });

  it("releases the early socket and wipes a late proof when shutdown wins the proof-preflight race", async () => {
    let releaseProof: ((frame: RelayNodeAuthHandshake) => void) | undefined;
    const proof = new Promise<RelayNodeAuthHandshake>((resolve) => {
      releaseProof = resolve;
    });
    const frame = {
      type: "auth",
      peer: "node",
      protocolMajor: 1,
      protocolMinor: 2,
      nodeId: `node_${"A".repeat(22)}`,
      nonce: new Uint8Array(32).fill(7),
      signature: new Uint8Array(64).fill(8),
    } as RelayNodeAuthHandshake;
    const sockets: FakeSocket[] = [];
    const session = new RelayConnectionSession({
      identity: { ...identity(), createRelayAuthenticationFrame: async () => proof },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    let cancelled = false;
    void authenticating.catch(() => {
      cancelled = true;
    });
    // The socket opens beside the proof rather than after it.
    expect(sockets).toHaveLength(1);
    session.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(cancelled).toBe(true);
    expect(sockets[0]!.closeCalls).toBe(1);
    expect([...sockets[0]!.listeners.values()].every((listeners) => listeners.size === 0)).toBe(
      true,
    );
    releaseProof?.(frame);
    await expect(authenticating).rejects.toMatchObject({ kind: "network" });
    await proofPrepared();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.sent).toHaveLength(0);
    expect(frame.nonce.every((byte) => byte === 0)).toBe(true);
    expect(frame.signature.every((byte) => byte === 0)).toBe(true);
  });

  it("sends the proof as soon as it is ready on a socket that opened first", async () => {
    let releaseProof: ((frame: RelayNodeAuthHandshake) => void) | undefined;
    const base = identity();
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: {
        ...base,
        createRelayAuthenticationFrame: (...input) =>
          new Promise<RelayNodeAuthHandshake>((resolve) => {
            releaseProof = (frame) => resolve(frame);
            void base.createRelayAuthenticationFrame(...input).then((frame) => {
              pending = frame;
            });
          }),
      },
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    let pending: RelayNodeAuthHandshake | undefined;
    const authenticating = session.authenticate();
    socket.emit("open", {} as Event);
    expect(socket.sent).toHaveLength(0);
    await proofPrepared();
    releaseProof?.(pending!);
    await proofPrepared();
    expect(socket.sent).toHaveLength(1);
    const auth = decodeRelayFrame(socket.sent[0]!);
    expect(auth.ok && auth.value.type).toBe("auth");
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await expect(authenticating).resolves.toMatchObject({ type: "ready" });
    session.close();
  });

  it("falls back to proof-first order when the proof outlasts the early socket", async () => {
    let releaseProof: ((frame: RelayNodeAuthHandshake) => void) | undefined;
    const base = identity();
    const sockets: FakeSocket[] = [];
    const timers = new Map<number, { readonly callback: () => void; readonly ms: number }>();
    let nextTimer = 0;
    const session = new RelayConnectionSession({
      identity: {
        ...base,
        createRelayAuthenticationFrame: (...input) =>
          base.createRelayAuthenticationFrame(...input).then(
            (frame) =>
              new Promise<RelayNodeAuthHandshake>((resolve) => {
                releaseProof = () => resolve(frame);
              }),
          ),
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      scheduler: {
        setTimeout: (callback, ms) => {
          const handle = ++nextTimer;
          timers.set(handle, { callback, ms });
          return handle;
        },
        clearTimeout: (handle) => {
          timers.delete(handle as number);
        },
      },
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    sockets[0]!.emit("open", {} as Event);
    // The early socket waits for the proof one second short of the Hub's deadline.
    const wait = [...timers.values()].find((timer) => timer.ms === 4_000);
    expect(wait).toBeDefined();
    wait!.callback();
    expect(sockets[0]!.closeCalls).toBe(1);
    expect([...sockets[0]!.listeners.values()].every((listeners) => listeners.size === 0)).toBe(
      true,
    );
    expect(sockets).toHaveLength(1);
    // Proof first, then a fresh socket carries it.
    await proofPrepared();
    releaseProof?.(undefined as never);
    await proofPrepared();
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit("open", {} as Event);
    expect(sockets[1]!.sent).toHaveLength(1);
    expect(sockets[0]!.sent).toHaveLength(0);
    sockets[1]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await expect(authenticating).resolves.toMatchObject({ type: "ready" });
    expect(session.socket).toBe(sockets[1]);
    session.close();
  });

  it("reports the proof's own failure when the early socket failed first", async () => {
    let rejectProof: ((error: unknown) => void) | undefined;
    const socket = new FakeSocket();
    const session = new RelayConnectionSession({
      identity: {
        ...identity(),
        createRelayAuthenticationFrame: () =>
          new Promise<RelayNodeAuthHandshake>((_resolve, reject) => {
            rejectProof = reject;
          }),
      },
      transport: { open: () => socket },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    socket.emit("error", {} as Event);
    expect(socket.closeCalls).toBe(1);
    // A refused proof, not the socket's network drop, is what the connector sees.
    rejectProof?.(new HubRelayAuthenticationError("authentication_failed"));
    await expect(authenticating).rejects.toMatchObject({ kind: "authentication_failed" });
    expect(socket.closeCalls).toBe(1);
  });

  it("bounds proof failures without reflecting sensitive causes", async () => {
    const canary = "PRIVATE-KEY-SIGNATURE-PAYLOAD-CANARY";
    const session = new RelayConnectionSession({
      identity: {
        ...identity(),
        createRelayAuthenticationFrame: async () => {
          throw new Error(canary);
        },
      },
      transport: {
        open: () => {
          throw new Error("socket must not open");
        },
      },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    let error: unknown;
    try {
      await session.authenticate();
    } catch (cause) {
      error = cause;
    }
    expect(String(error)).toBe("RelayConnectionError: Hub relay connection failed.");
    expect(JSON.stringify(error)).not.toContain(canary);
  });

  it("preserves a bounded transient proof-preflight reason and releases the early socket", async () => {
    const sockets: FakeSocket[] = [];
    const session = new RelayConnectionSession({
      identity: {
        ...identity(),
        createRelayAuthenticationFrame: async () => {
          throw new HubRelayAuthenticationError("server_draining");
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    await expect(session.authenticate()).rejects.toMatchObject({ kind: "server_draining" });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closeCalls).toBe(1);
    expect(sockets[0]!.sent).toHaveLength(0);
    expect([...sockets[0]!.listeners.values()].every((listeners) => listeners.size === 0)).toBe(
      true,
    );
    expect(session.proofRefused).toBe(true);
  });

  it("does not count a proof that failed on the network as refused", async () => {
    const sockets: FakeSocket[] = [];
    const session = new RelayConnectionSession({
      identity: {
        ...identity(),
        createRelayAuthenticationFrame: async () => {
          throw new HubRelayAuthenticationError("network");
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    await expect(session.authenticate()).rejects.toMatchObject({ kind: "network" });
    // It reached no Hub, so the next attempt keeps opening beside its proof.
    expect(session.proofRefused).toBe(false);
  });

  it("opens no socket for a refused proof when built proof-first", async () => {
    const sockets: FakeSocket[] = [];
    const session = new RelayConnectionSession({
      identity: {
        ...identity(),
        createRelayAuthenticationFrame: async () => {
          throw new HubRelayAuthenticationError("server_draining");
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      proofFirst: true,
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    await expect(session.authenticate()).rejects.toMatchObject({ kind: "server_draining" });
    expect(sockets).toHaveLength(0);
    expect(session.proofRefused).toBe(true);
  });

  it("opens the socket only after the proof when built proof-first", async () => {
    let releaseProof: (() => void) | undefined;
    const base = identity();
    const sockets: FakeSocket[] = [];
    const session = new RelayConnectionSession({
      identity: {
        ...base,
        createRelayAuthenticationFrame: (...input) =>
          base.createRelayAuthenticationFrame(...input).then(
            (frame) =>
              new Promise<RelayNodeAuthHandshake>((resolve) => {
                releaseProof = () => resolve(frame);
              }),
          ),
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      hubOrigin: "https://relay.example",
      proofFirst: true,
      onFrame: () => undefined,
      onTerminal: () => undefined,
    });
    const authenticating = session.authenticate();
    await proofPrepared();
    expect(sockets).toHaveLength(0);
    releaseProof?.();
    await proofPrepared();
    expect(sockets).toHaveLength(1);
    sockets[0]!.emit("open", {} as Event);
    expect(sockets[0]!.sent).toHaveLength(1);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await expect(authenticating).resolves.toMatchObject({ type: "ready" });
    expect(session.proofRefused).toBe(false);
    session.close();
  });
});

const stagedSelection = {
  grantId: "bd675e0c-24db-43b4-9f2b-e72ccb157830",
  accountId: "fixture-owner",
  projectId: "fixture-project",
  threadId: "fixture-thread",
};
const statusFeature = [SELECTED_STATUS_RELAY_FEATURE];

function selectedStatusSessionFixture(options: {
  readonly staging: boolean;
  readonly stagingOptions?: SelectedStatusStagingOptions;
  readonly https?: boolean;
  readonly readStatus?: () => Promise<"running">;
  readonly ownsSelection?: () => boolean;
}) {
  const socket = new FakeSocket();
  const version = { protocolMajor: 1, protocolMinor: 2 };
  const time = 1_798_000_000_000;
  let reads = 0;
  let revision = 0;
  const session = new RelayConnectionSession({
    identity: identity(),
    transport: { open: () => socket },
    hubOrigin: options.https === false ? "http://localhost:3000" : "https://hub.example.com",
    now: () => time,
    features: statusFeature, // generic features cannot enable the private pilot on their own
    ...(options.staging
      ? {
          selectedStatusStaging: options.stagingOptions ?? {
            selection: stagedSelection,
            authority: {
              ownsVisibleSelection: (selection) =>
                selection.grantId === stagedSelection.grantId &&
                selection.accountId === stagedSelection.accountId &&
                selection.projectId === stagedSelection.projectId &&
                selection.threadId === stagedSelection.threadId &&
                (options.ownsSelection?.() ?? true),
              readStatus: async () => {
                reads += 1;
                return options.readStatus ? options.readStatus() : "running";
              },
            },
            nextRevision: () => ++revision,
          },
        }
      : {}),
    onFrame: () => undefined,
    onTerminal: () => undefined,
  });
  const authenticate = async (features?: readonly string[]) => {
    const authenticating = session.authenticate();
    await proofPrepared();
    socket.readyState = 1;
    socket.emit("open", new Event("open"));
    expect(socket.sent).toHaveLength(1);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        ...version,
        limits: RELAY_INITIAL_LIMITS,
        ...(features === undefined ? {} : { features }),
      }),
    } as MessageEvent);
    await authenticating;
  };
  return { session, socket, time, reads: () => reads, authenticate, version };
}

describe("selected-status staging transport", () => {
  it("uses an explicitly owner-selected, visible status row from the migrated node database", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const now = 1_798_000_000_000;
        const date = new Date(now).toISOString();
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
          VALUES (${stagedSelection.projectId}, 'not-for-export-project', '/not-for-export', '[]', ${date}, ${date})`;
        yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode,
          interaction_mode, created_at, updated_at, latest_turn_id)
          VALUES (${stagedSelection.threadId}, ${stagedSelection.projectId}, 'not-for-export-thread',
            '{"provider":"codex","model":"test"}', 'full-access', 'default', ${date}, ${date}, 'fixture-turn')`;
        yield* sql`INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json)
          VALUES (${stagedSelection.threadId}, 'fixture-turn', 'completed', ${date}, '[]')`;
        yield* sql`INSERT INTO projection_thread_sessions (thread_id, status, active_turn_id, last_error, updated_at)
          VALUES (${stagedSelection.threadId}, 'running', 'fixture-turn', 'not-for-export-error', ${date})`;
        let approval: SelectedStatusLocalApproval | null = {
          approvedBy: {
            role: "owner",
            transport: "direct",
            peer: "local",
            scopeId: "fixture-local",
            directSessionId: AuthSessionId.make("fixture-session"),
            canManageLocalAccess: true,
          },
          enrolledAccountId: stagedSelection.accountId,
          selection: stagedSelection,
          expiresAtMs: now + 60_000,
        };
        let observedAt = now;
        let revision = 0;
        const inputs = {
          sql,
          currentApproval: () => approval,
          nextRevision: () => ++revision,
          now: () => observedAt,
        };
        expect(
          bindSelectedStatusLocalAuthority({ ...inputs, currentApproval: () => null }),
        ).toBeUndefined();
        const wrongAccount: SelectedStatusLocalApproval = {
          ...approval,
          enrolledAccountId: "other-account",
        };
        expect(
          bindSelectedStatusLocalAuthority({ ...inputs, currentApproval: () => wrongAccount }),
        ).toBeUndefined();
        const remoteOwner: SelectedStatusLocalApproval = {
          ...approval,
          approvedBy: { ...approval.approvedBy, peer: "remote" },
        };
        expect(
          bindSelectedStatusLocalAuthority({ ...inputs, currentApproval: () => remoteOwner }),
        ).toBeUndefined();
        const stagingOptions = bindSelectedStatusLocalAuthority(inputs);
        if (stagingOptions === undefined) throw new Error("Missing staging authority");
        const f = selectedStatusSessionFixture({ staging: true, stagingOptions });
        yield* Effect.promise(() => f.authenticate(statusFeature));
        try {
          f.session.activateFrameDelivery();
          expect(yield* Effect.promise(() => f.session.publishSelectedStatus())).toBe(true);
          const expected = encodeSelectedStatusRelayControl(
            {
              type: SELECTED_STATUS_RELAY_TYPE,
              publication: {
                type: "status",
                grantId: stagedSelection.grantId,
                observation: { revision: 1, state: "running", observedAt: Math.floor(now / 1000) },
              },
            },
            f.version,
            RELAY_INITIAL_LIMITS,
            { advertisedByNode: statusFeature, acknowledgedByHub: statusFeature },
          );
          if (!expected.ok) throw new Error(expected.error.code);
          expect(f.socket.sent[1]).toEqual(Uint8Array.from(expected.value));
          expect(
            yield* Effect.promise(() =>
              stagingOptions.authority.readStatus(
                { ...stagedSelection, projectId: "other-project" },
                new AbortController().signal,
              ),
            ),
          ).toBeNull();
          yield* sql`UPDATE projection_thread_sessions SET status = 'ready', active_turn_id = NULL
            WHERE thread_id = ${stagedSelection.threadId}`;
          yield* sql`INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json)
            VALUES (${stagedSelection.threadId}, NULL, 'pending', ${date}, '[]')`;
          expect(
            yield* Effect.promise(() =>
              stagingOptions.authority.readStatus(stagedSelection, new AbortController().signal),
            ),
          ).toBe("queued");
          yield* sql`UPDATE projection_threads SET hidden_at = ${date} WHERE thread_id = ${stagedSelection.threadId}`;
          expect(yield* Effect.promise(() => f.session.publishSelectedStatus())).toBe(false);
          yield* sql`UPDATE projection_threads SET hidden_at = NULL WHERE thread_id = ${stagedSelection.threadId}`;
          const expiration = bindSelectedStatusLocalAuthority(inputs);
          if (expiration === undefined) throw new Error("Missing expiration fixture");
          const originalApproval = approval;
          approval = null;
          expect(yield* Effect.promise(() => f.session.publishSelectedStatus())).toBe(false);
          approval = originalApproval; // A stale local record may never re-enable a revoked binding.
          expect(yield* Effect.promise(() => f.session.publishSelectedStatus())).toBe(false);
          observedAt = now + 60_000;
          expect(expiration.authority.ownsVisibleSelection(stagedSelection)).toBe(false);
          observedAt = now; // Clock rollback cannot reopen an expired binding.
          expect(expiration.authority.ownsVisibleSelection(stagedSelection)).toBe(false);
          expect(f.socket.sent).toHaveLength(2);
          expect(revision).toBe(1);
        } finally {
          f.session.close();
        }
      }).pipe(Effect.provide(Layer.provide(SqlitePersistenceMemory, NodeServices.layer))),
    ));

  it("writes exactly one versioned status frame after ACK and session activation", async () => {
    const { session, socket, authenticate, version, time } = selectedStatusSessionFixture({
      staging: true,
    });
    expect(await session.publishSelectedStatus()).toBe(false);
    await authenticate(statusFeature);
    try {
      expect(decodeRelayFrame(socket.sent[0]!)).toMatchObject({
        ok: true,
        value: { type: "auth", peer: "node", features: statusFeature },
      });
      expect(await session.publishSelectedStatus()).toBe(false);
      session.activateFrameDelivery();
      expect(await session.publishSelectedStatus()).toBe(true);
      const expected = encodeSelectedStatusRelayControl(
        {
          type: SELECTED_STATUS_RELAY_TYPE,
          publication: {
            type: "status",
            grantId: stagedSelection.grantId,
            observation: { revision: 1, state: "running", observedAt: Math.floor(time / 1000) },
          },
        },
        version,
        RELAY_INITIAL_LIMITS,
        { advertisedByNode: statusFeature, acknowledgedByHub: statusFeature },
      );
      expect(socket.sent).toHaveLength(2);
      if (!expected.ok) throw new Error(expected.error.code);
      expect(Uint8Array.from(expected.value)).toEqual(socket.sent[1]);
      // Generic inbound dispatch may never accept this node-only extension from a Hub.
      expect(decodeRelayFrame(socket.sent[1]!)).toMatchObject({
        ok: false,
        error: { code: "unknown_frame_type" },
      });
    } finally {
      session.close();
    }
  });

  it.each([
    { staging: false, https: true, ack: statusFeature, advertised: false },
    { staging: true, https: true, ack: undefined, advertised: true },
    { staging: true, https: false, ack: statusFeature, advertised: false },
  ])(
    "stays silent with no bilateral TLS staging opt-in (%o)",
    async ({ staging, https, ack, advertised }) => {
      const f = selectedStatusSessionFixture({ staging, https });
      await f.authenticate(ack);
      try {
        const auth = decodeRelayFrame(f.socket.sent[0]!);
        expect(
          auth.ok &&
            auth.value.type === "auth" &&
            auth.value.peer === "node" &&
            auth.value.features?.includes(SELECTED_STATUS_RELAY_FEATURE) === true,
        ).toBe(advertised);
        f.session.activateFrameDelivery();
        expect(await f.session.publishSelectedStatus()).toBe(false);
        expect(f.reads()).toBe(0);
        expect(f.socket.sent).toHaveLength(1);
      } finally {
        f.session.close();
      }
    },
  );

  it.each(["close", "revoke", "backpressure"] as const)(
    "drops a pending observation after %s",
    async (reason) => {
      let owned = true;
      const { promise: pending, resolve: release } = Promise.withResolvers<"running">();
      const { promise: started, resolve: signalStarted } = Promise.withResolvers<void>();
      const f = selectedStatusSessionFixture({
        staging: true,
        ownsSelection: () => owned,
        readStatus: () => {
          signalStarted();
          return pending;
        },
      });
      await f.authenticate(statusFeature);
      try {
        f.session.activateFrameDelivery();
        const sending = f.session.publishSelectedStatus();
        await Promise.race([started, sending]);
        expect(f.reads()).toBe(1);
        expect(await f.session.publishSelectedStatus()).toBe(false); // same-session single flight
        if (reason === "close") f.session.close();
        else if (reason === "revoke") owned = false;
        else f.socket.bufferedAmount = RELAY_INITIAL_LIMITS.maxQueuedBytes;
        release("running");
        expect(await sending).toBe(false);
        expect(f.socket.sent).toHaveLength(1);
      } finally {
        f.session.close();
      }
    },
  );
});
