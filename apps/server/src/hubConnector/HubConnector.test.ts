import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  RELAY_INITIAL_LIMITS,
  type RelayChannelId,
  type RelayFrame,
  type RelayNodeAuthHandshake,
} from "@ryco/contracts/relay";
import type { HubAppNodePolicy } from "@ryco/contracts/hub-app-calls";
import { decodeRelayFrame } from "@ryco/shared/relayCodec";
import { e2eeSha256 } from "@ryco/shared/relayE2eeKeys";
import { stripRelayChunkCapabilityPrelude } from "@ryco/shared/relayMessageChunks";

import { DEFAULT_HUB_CONNECTOR_CONFIG, type HubConnectorConfig } from "../config.ts";
import type {
  NodeE2eeAdvertisement,
  NodeE2eeAdvertisementResult,
} from "../hubIdentity/NodeE2eeCapabilityStatement.ts";
import {
  HubIdentityRuntimeError,
  HubRelayAuthenticationError,
  type HubIdentityRuntimeShape,
} from "./HubIdentityRuntime.ts";
import { encoded, FakeSocket, identity } from "./testUtils/relayFakes.ts";
import {
  HubConnector,
  type HubConnectorScheduler,
  RelayInboundFrameOrder,
} from "./HubConnector.ts";
import type { RelayChannelSendHandle, RelayRpcChannelSession } from "./RelayChannelRegistry.ts";

function ed25519PublicKey(): Uint8Array {
  const key = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" });
  return Uint8Array.from(key.subarray(key.byteLength - 32));
}

function e2eeAdvertisement(statementByte: number, expiresAt: number): NodeE2eeAdvertisement {
  const statement = Uint8Array.of(statementByte);
  return {
    hubOrigin: "https://relay.example",
    statement,
    statementDigest: e2eeSha256(statement),
    expiresAt,
  } as NodeE2eeAdvertisement;
}

const enrollmentMetadata = {
  label: "Test node",
  platformOs: "darwin" as const,
  platformArch: "arm64" as const,
  clientVersion: "0.1.8",
};

function scheduler() {
  let now = 1_000_000;
  let nextId = 0;
  const timers = new Map<number, { callback: () => void; due: number }>();
  const value: HubConnectorScheduler = {
    now: () => now,
    random: () => 0.5,
    setTimeout: (callback, milliseconds) => {
      const id = ++nextId;
      timers.set(id, { callback, due: now + milliseconds });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = async (milliseconds: number) => {
    now += milliseconds;
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.due <= now)
      .toSorted((left, right) => left[1].due - right[1].due);
    for (const [id, timer] of due) {
      timers.delete(id);
      timer.callback();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  /** Move the clock without firing timers — time spent inside an awaited call. */
  const skip = (milliseconds: number) => {
    now += milliseconds;
  };
  return { value, timers, advance, skip };
}

const enabledConfig: HubConnectorConfig = {
  ...DEFAULT_HUB_CONNECTOR_CONFIG,
  enabled: true,
  origin: "https://relay.example",
};

const settle = async (turns = 10) => {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
};

describe("HubConnector", () => {
  it("respects the Hub retry-after floor when wake and network nudges arrive", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code: "rate_limited",
        fatal: true,
        retryAfterMs: 30_000,
      }),
    } as MessageEvent);
    await starting;
    connector.nudge();
    await settle();
    expect(sockets).toHaveLength(1);
    await clock.advance(29_999);
    connector.nudge();
    await settle();
    expect(sockets).toHaveLength(1);
    await clock.advance(1);
    await settle();
    expect(sockets).toHaveLength(2);
    await connector.stop();
    expect(clock.timers.size).toBe(0);
  });

  it.each([
    ["node_revoked", "while authenticating"],
    ["revoked", "while authenticating"],
    ["node_revoked", "while online"],
    ["revoked", "while online"],
  ] as const)(
    "reports a Hub refusal %s %s as the node's revocation, once per terminal state",
    async (code, when) => {
      const clock = scheduler();
      const socket = new FakeSocket();
      let revocations = 0;
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity(),
        transport: { open: () => socket },
        channels: { open: async () => Promise.reject(new Error("unused")) },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
        onRevoked: () => {
          revocations += 1;
        },
      });
      const starting = connector.start();
      await settle();
      socket.emit("open", {} as Event);
      if (when === "while online") {
        socket.emit("message", {
          data: encoded({
            type: "ready",
            protocolMajor: 1,
            protocolMinor: 2,
            limits: RELAY_INITIAL_LIMITS,
          }),
        } as MessageEvent);
        await starting;
        expect(connector.status().state).toBe("online");
        expect(revocations).toBe(0);
      }
      socket.emit("message", {
        data: encoded({
          type: "error",
          protocolMajor: 1,
          protocolMinor: 2,
          code,
          fatal: true,
        }),
      } as MessageEvent);
      await starting;
      await settle();
      expect(connector.status().state).toBe("revoked");
      expect(revocations).toBe(1);
      // Terminal: nothing retries, so nothing reports it again.
      await connector.resume();
      await clock.advance(24 * 60 * 60_000);
      expect(revocations).toBe(1);
      await connector.stop();
      expect(revocations).toBe(1);
    },
  );

  it.each([
    "authentication_failed",
    "connection_replaced",
    "rate_limited",
    "server_draining",
    "internal_error",
    "network",
  ] as const)("never reports a %s failure as the node's revocation", async (failure) => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    let revocations = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      onRevoked: () => {
        revocations += 1;
      },
    });
    const starting = connector.start();
    await settle();
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    if (failure === "network") {
      sockets[0]!.emit("close", { code: 1006, reason: "" } as CloseEvent);
    } else {
      sockets[0]!.emit("message", {
        data: encoded({
          type: "error",
          protocolMajor: 1,
          protocolMinor: 2,
          code: failure,
          fatal: true,
        }),
      } as MessageEvent);
    }
    await settle();
    expect(connector.status().state).toBe("degraded");
    expect(revocations).toBe(0);
    await connector.stop();
    expect(revocations).toBe(0);
  });

  it.each(["close", "error", "opening"] as const)(
    "cannot disrupt a replacement connection when old %s cleanup finishes late",
    async (failure) => {
      const clock = scheduler();
      const sockets: FakeSocket[] = [];
      const cleanup = Promise.withResolvers<void>();
      const close = vi.fn(() => cleanup.promise);
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity(),
        transport: {
          open: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
          },
        },
        channels: {
          open: async () => {
            if (failure === "opening") await cleanup.promise;
            return {
              receive: async () => true,
              queuedBytes: async () => 0,
              supportsChunkedMessages: () => false,
              close,
            };
          },
        },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
      });
      const ready = (socket: FakeSocket) => {
        socket.emit("open", {} as Event);
        socket.emit("message", {
          data: encoded({
            type: "ready",
            protocolMajor: 1,
            protocolMinor: 2,
            limits: RELAY_INITIAL_LIMITS,
          }),
        } as MessageEvent);
      };
      const starting = connector.start();
      await settle();
      ready(sockets[0]!);
      if (failure !== "opening") await starting;
      sockets[0]!.emit("message", {
        data: encoded({
          type: "channel.open",
          protocolMajor: 1,
          protocolMinor: 2,
          channelId: `ch_${"W".repeat(22)}` as RelayChannelId,
          capability: "ryco.rpc",
          effectiveRole: "operator",
        }),
      } as MessageEvent);
      await settle();
      if (failure !== "error") {
        sockets[0]!.emit("close", { code: 1006, reason: "network" } as CloseEvent);
      } else {
        sockets[0]!.emit("message", {
          data: encoded({
            type: "error",
            protocolMajor: 1,
            protocolMinor: 2,
            code: "server_draining",
            fatal: true,
          }),
        } as MessageEvent);
      }
      await settle();
      if (failure !== "opening") expect(close).toHaveBeenCalledOnce();
      const resuming = connector.resume();
      await settle();
      expect(sockets).toHaveLength(2);
      ready(sockets[1]!);
      await resuming;
      cleanup.resolve();
      await starting;
      await settle();
      expect(sockets[1]!.closeCalls).toBe(0);
      expect(connector.status().state).toBe("online");
      await connector.stop();
      expect(clock.timers.size).toBe(0);
    },
  );

  it("does no network work while disabled", async () => {
    let opens = 0;
    const connector = new HubConnector({
      config: DEFAULT_HUB_CONNECTOR_CONFIG,
      identity: identity(),
      transport: {
        open: () => {
          opens += 1;
          return new FakeSocket();
        },
      },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    await connector.start();
    expect(connector.status().state).toBe("disabled");
    expect(opens).toBe(0);
    await connector.stop();
  });

  it("opens no relay socket until the process is handed to the Hub", async () => {
    // A standby connector that gains its identity in this process must close
    // external Agent Control integrations before it becomes reachable.
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    let handOff!: () => void;
    const handedOff = new Promise<void>((resolve) => {
      handOff = resolve;
    });
    let refuse = false;
    const beforeConnect = vi.fn(async () => {
      if (refuse) throw new Error("external listener did not close");
      await handedOff;
    });
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      beforeConnect,
    });
    const starting = connector.start();
    await settle();
    expect(beforeConnect).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(0);

    handOff();
    await settle();
    expect(sockets).toHaveLength(1);
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    expect(connector.status().state).toBe("online");

    // A hand-off that fails ends the attempt before any socket opens.
    refuse = true;
    sockets[0]!.emit("close", {} as CloseEvent);
    await settle();
    await clock.advance(1_000);
    await settle();
    expect(beforeConnect).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    expect(connector.status().state).toBe("degraded");
    await connector.stop();
  });

  it("authenticates one socket, answers heartbeat, backs off once, and shuts down cleanly", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    expect(sockets).toHaveLength(1);
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    expect(connector.status()).toMatchObject({ state: "online", activeChannels: 0 });
    expect(sockets[0]!.sent).toHaveLength(1);

    sockets[0]!.emit("message", {
      data: encoded({
        type: "ping",
        protocolMajor: 1,
        protocolMinor: 2,
        nonce: new Uint8Array(8).fill(4),
      }),
    } as MessageEvent);
    await Promise.resolve();
    await Promise.resolve();
    expect(sockets[0]!.sent).toHaveLength(2);
    const pong = decodeRelayFrame(sockets[0]!.sent[1]!);
    expect(pong.ok && pong.value.type).toBe("pong");

    sockets[0]!.emit("close", {} as CloseEvent);
    await Promise.resolve();
    await Promise.resolve();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "network_unavailable",
    });
    expect(clock.timers.size).toBe(1);
    await clock.advance(1_000);
    expect(sockets).toHaveLength(2);

    await connector.stop();
    expect(connector.status().state).toBe("disabled");
    expect(clock.timers.size).toBe(0);
    expect([...sockets[0]!.listeners.values()].every((set) => set.size === 0)).toBe(true);
  });

  it("publishes and gates minor-3 E2EE state by exact generation, digest, and verifier keys", async () => {
    const clock = scheduler();
    const socket = new FakeSocket();
    let currentAdvertisement = e2eeAdvertisement(1, 2_000_000);
    const revocations: RelayFrame[] = [];
    let onlineCalls = 0;
    let linkedAccessNudges = 0;
    let automationHookNudges = 0;
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        createRelayAuthenticationFrame: async () => {
          const frame = await activeIdentity.createRelayAuthenticationFrame(
            "https://relay.example",
            { protocolMajor: 1, protocolMinor: 3 },
          );
          return { ...frame, protocolMinor: 3 } as RelayNodeAuthHandshake;
        },
        readE2eeAdvertisement: async () => ({
          kind: "available" as const,
          advertisement: currentAdvertisement,
        }),
      }),
      transport: { open: () => socket },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      onE2eeEnrollmentRevoked: (frame) => {
        revocations.push(frame);
      },
      features: ["linked-access-check"],
      onOnline: () => {
        onlineCalls += 1;
      },
      onLinkedAccessChanged: () => {
        linkedAccessNudges += 1;
      },
      onAutomationHooksPending: () => {
        automationHookNudges += 1;
      },
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 3,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    // The Hub sends its verifier keyset immediately after `ready`. The
    // connector must retain this frame until its generation-scoped E2EE state
    // and channel registry are installed.
    socket.emit("message", {
      data: encoded({
        type: "e2ee.verifier-keys",
        protocolMajor: 1,
        protocolMinor: 3,
        generation: 1,
        keys: [
          {
            keyId: `hgk_${"K".repeat(22)}`,
            publicKey: ed25519PublicKey(),
            notBefore: 900_000,
            notAfter: 1_100_000,
          },
        ],
      } as unknown as RelayFrame),
    } as MessageEvent);
    await starting;
    expect(onlineCalls).toBe(1);
    // The auth frame asks for the linked-access nudge.
    const auth = decodeRelayFrame(socket.sent[0]!);
    expect(auth).toMatchObject({
      ok: true,
      value: { type: "auth", peer: "node", features: ["linked-access-check"] },
    });

    const published = socket.sent
      .map((bytes) => decodeRelayFrame(bytes))
      .find((result) => Boolean(result.ok && result.value.type === "node.e2ee.statement"));
    expect(published).toMatchObject({
      ok: true,
      value: {
        type: "node.e2ee.statement",
        protocolMinor: 3,
        statement: currentAdvertisement.statement,
        statementDigest: currentAdvertisement.statementDigest,
      },
    });
    const connectorGeneration = connector.e2eeSnapshot().connectorGeneration!;
    expect(connector.e2eeSnapshot().accountGrantReady).toBe(false);

    socket.emit("message", {
      data: encoded({
        type: "node.e2ee.statement.ack",
        protocolMajor: 1,
        protocolMinor: 3,
        connectorGeneration: connectorGeneration - 1,
        statementDigest: currentAdvertisement.statementDigest,
      } as unknown as RelayFrame),
    } as MessageEvent);
    await settle();
    expect(connector.e2eeSnapshot().acknowledgedStatementDigest).toBeUndefined();

    socket.emit("message", {
      data: encoded({
        type: "node.e2ee.statement.ack",
        protocolMajor: 1,
        protocolMinor: 3,
        connectorGeneration,
        statementDigest: currentAdvertisement.statementDigest,
      } as unknown as RelayFrame),
    } as MessageEvent);
    await settle();
    expect(connector.e2eeSnapshot().accountGrantReady).toBe(true);

    currentAdvertisement = e2eeAdvertisement(2, 2_100_000);
    await connector.refreshE2eeState();
    expect(connector.e2eeSnapshot()).toMatchObject({
      accountGrantReady: false,
      acknowledgedStatementDigest: undefined,
      currentStatementDigest: currentAdvertisement.statementDigest,
    });

    socket.emit("message", {
      data: encoded({
        type: "e2ee.enrollment-revoked",
        protocolMajor: 1,
        protocolMinor: 3,
        enrollmentId: `enr_${"E".repeat(22)}`,
        enrollmentRevision: 1,
        accountAuthEpoch: 1,
        deviceAuthEpoch: 2,
      } as unknown as RelayFrame),
    } as MessageEvent);
    await settle();
    expect(revocations).toHaveLength(1);

    socket.emit("message", {
      data: encoded({
        type: "node.linked-access.changed",
        protocolMajor: 1,
        protocolMinor: 3,
      } as unknown as RelayFrame),
    } as MessageEvent);
    await settle();
    expect(linkedAccessNudges).toBe(1);

    socket.emit("message", {
      data: encoded({
        type: "node.automation-hooks.pending",
        protocolMajor: 1,
        protocolMinor: 3,
      } as unknown as RelayFrame),
    } as MessageEvent);
    await settle();
    expect(automationHookNudges).toBe(1);
    expect(connector.status().state).toBe("online");
    await connector.stop();
    expect(connector.e2eeSnapshot().accountGrantReady).toBe(false);
  });

  describe("connected apps", () => {
    const POLICY = { enabled: true, maxRuntimeMode: "auto", approvals: "none" } as const;

    async function appsConnector(input: {
      readonly acknowledged: ReadonlyArray<string> | undefined;
      readonly listed?: boolean;
      readonly minor?: 2 | 3;
    }) {
      const protocolMinor = input.minor ?? 3;
      const clock = scheduler();
      const sockets: Array<FakeSocket> = [];
      const calls: Array<string> = [];
      const node = { policy: { ...POLICY } as HubAppNodePolicy, reads: 0 };
      const activeIdentity = identity();
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity({
          createRelayAuthenticationFrame: async () => {
            const frame = await activeIdentity.createRelayAuthenticationFrame(
              "https://relay.example",
              { protocolMajor: 1, protocolMinor },
            );
            return { ...frame, protocolMinor } as RelayNodeAuthHandshake;
          },
        }),
        transport: {
          open: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
          },
        },
        channels: { open: async () => Promise.reject(new Error("unused")) },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
        ...(input.listed === false
          ? {}
          : {
              hubApps: {
                readPolicy: async () => {
                  node.reads += 1;
                  return node.policy;
                },
                onCall: (call) => {
                  calls.push(new TextDecoder().decode(call));
                },
              },
            }),
      });
      const starting = connector.start();
      await settle();
      const socket = sockets[0]!;
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor,
          limits: RELAY_INITIAL_LIMITS,
          ...(input.acknowledged === undefined ? {} : { features: input.acknowledged }),
        } as RelayFrame),
      } as MessageEvent);
      await starting;
      await settle();
      const frames = () =>
        socket.sent.flatMap((sent) => {
          const decoded = decodeRelayFrame(sent);
          return decoded.ok ? [decoded.value] : [];
        });
      return {
        connector,
        node,
        calls,
        frames,
        policies: () =>
          frames().flatMap((frame) =>
            frame.type === "node.hub-apps.policy"
              ? [
                  {
                    enabled: frame.enabled,
                    maxRuntimeMode: frame.maxRuntimeMode,
                    approvals: frame.approvals,
                  },
                ]
              : [],
          ),
        call: (text: string) =>
          socket.emit("message", {
            data: encoded({
              type: "node.hub-apps.call",
              protocolMajor: 1,
              protocolMinor: 3,
              call: new TextEncoder().encode(text),
            }),
          } as MessageEvent),
      };
    }

    it("says what this node allows once its Hub serves apps, and again when that changes", async () => {
      const { connector, node, frames, policies } = await appsConnector({
        acknowledged: ["hub-apps"],
      });
      expect(frames()[0]).toMatchObject({ type: "auth", features: ["hub-apps"] });
      expect(policies()).toEqual([POLICY]);

      // A settings change that leaves the policy as it is says nothing.
      connector.refreshHubAppsPolicy();
      await settle();
      expect(policies()).toEqual([POLICY]);

      node.policy = { enabled: true, maxRuntimeMode: "approval-required", approvals: "device" };
      connector.refreshHubAppsPolicy();
      node.policy = { enabled: false, maxRuntimeMode: "approval-required", approvals: "device" };
      connector.refreshHubAppsPolicy();
      await settle();
      // The latest settings, never an older answer after them.
      expect(policies()).toEqual([POLICY, node.policy]);
      await connector.stop();
      connector.refreshHubAppsPolicy();
      await settle();
      expect(policies()).toHaveLength(2);
    });

    it("sends nothing to a Hub that did not acknowledge apps", async () => {
      for (const acknowledged of [undefined, [], ["linked-access-check"]]) {
        const { connector, node, policies } = await appsConnector({ acknowledged });
        connector.refreshHubAppsPolicy();
        await settle();
        expect(connector.status().state).toBe("online");
        expect(policies()).toEqual([]);
        expect(node.reads).toBe(0);
        await connector.stop();
      }
      const older = await appsConnector({ acknowledged: ["hub-apps"], minor: 2 });
      expect(older.policies()).toEqual([]);
      await older.connector.stop();
    });

    it("hands a request over at once and keeps the connection", async () => {
      const { connector, calls, call } = await appsConnector({ acknowledged: ["hub-apps"] });
      call('{"callId":"1"}');
      expect(calls).toEqual(['{"callId":"1"}']);
      await settle();
      expect(connector.status().state).toBe("online");
      await connector.stop();
      call('{"callId":"2"}');
      expect(calls).toHaveLength(1);
    });

    it("refuses requests on a connection that never offered to take them", async () => {
      const { connector, calls, call } = await appsConnector({ acknowledged: [] });
      call('{"callId":"1"}');
      await settle();
      expect(calls).toEqual([]);
      expect(connector.status().state).not.toBe("online");
      await connector.stop();

      const without = await appsConnector({ acknowledged: undefined, listed: false });
      expect(without.frames()[0]).not.toHaveProperty("features");
      without.call('{"callId":"1"}');
      await settle();
      expect(without.connector.status().state).not.toBe("online");
      await without.connector.stop();
    });
  });

  describe("E2EE statement republication", () => {
    async function minor3Connector(
      readE2eeAdvertisement: HubIdentityRuntimeShape["readE2eeAdvertisement"],
    ) {
      const clock = scheduler();
      const socket = new FakeSocket();
      const activeIdentity = identity();
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity({
          createRelayAuthenticationFrame: async () => {
            const frame = await activeIdentity.createRelayAuthenticationFrame(
              "https://relay.example",
              { protocolMajor: 1, protocolMinor: 3 },
            );
            return { ...frame, protocolMinor: 3 } as RelayNodeAuthHandshake;
          },
          readE2eeAdvertisement,
        }),
        transport: { open: () => socket },
        channels: { open: async () => Promise.reject(new Error("unused")) },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
      });
      const starting = connector.start();
      await settle();
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 3,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await starting;
      await settle();
      const statementsSent = () =>
        socket.sent
          .map((bytes) => decodeRelayFrame(bytes))
          .filter((result) => result.ok && result.value.type === "node.e2ee.statement").length;
      // The Hub's heartbeat, so a long wait is not mistaken for a dead socket.
      const advance = async (milliseconds: number) => {
        socket.emit("message", {
          data: encoded({
            type: "ping",
            protocolMajor: 1,
            protocolMinor: 3,
            nonce: new Uint8Array(8).fill(9),
          }),
        } as MessageEvent);
        await settle();
        await clock.advance(milliseconds);
        await settle();
      };
      return { clock, connector, statementsSent, advance };
    }

    it("retries an advertisement it could not build instead of waiting for a reconnect", async () => {
      let unavailable = 2;
      const { clock, connector, statementsSent, advance } = await minor3Connector(async () =>
        unavailable-- > 0
          ? { kind: "unavailable" as const, reason: "identity_unavailable" as const }
          : { kind: "available" as const, advertisement: e2eeAdvertisement(1, 2_000_000) },
      );
      expect(connector.status().state).toBe("online");
      expect(statementsSent()).toBe(0);

      await advance(30_000);
      expect(statementsSent()).toBe(0);
      // Backing off: the second attempt is a minute after the first.
      await advance(30_000);
      expect(statementsSent()).toBe(0);
      await advance(30_000);
      expect(statementsSent()).toBe(1);
      expect(connector.e2eeSnapshot().currentStatementDigest).toBeDefined();
      expect(connector.status().state).toBe("online");
      await connector.stop();
      expect(clock.timers.size).toBe(0);
    });

    it("retries a republish that threw instead of closing every live channel", async () => {
      let calls = 0;
      let failing = 0;
      const { clock, connector, statementsSent } = await minor3Connector(async () => {
        calls += 1;
        if (failing > 0) {
          failing -= 1;
          throw new Error("send queue full");
        }
        return { kind: "available" as const, advertisement: e2eeAdvertisement(calls, 2_000_000) };
      });
      expect(statementsSent()).toBe(1);

      failing = 1;
      await expect(connector.refreshE2eeState()).rejects.toThrow();
      await settle();
      // Withdrawn, but the connection — and every channel on it — stays up.
      expect(connector.status().state).toBe("online");
      expect(connector.e2eeSnapshot().currentStatementDigest).toBeUndefined();
      await clock.advance(1_000);
      await settle();
      expect(statementsSent()).toBe(2);
      expect(connector.status().state).toBe("online");

      // A failure that persists is a wedged control path, and is rebuilt.
      failing = 3;
      await expect(connector.refreshE2eeState()).rejects.toThrow();
      await settle();
      await clock.advance(1_000);
      await settle();
      expect(connector.status().state).toBe("online");
      await clock.advance(2_000);
      await settle();
      expect(connector.status()).toMatchObject({ state: "degraded", failure: "internal_error" });
      await connector.stop();
    });

    /** Answers each advertisement read from `script` in turn; `throw` is a republish that threw. */
    const scripted =
      (script: ("available" | "unavailable" | "throw")[]) =>
      async (): Promise<NodeE2eeAdvertisementResult> => {
        const next = script.shift() ?? "available";
        if (next === "throw") throw new Error("send queue full");
        return next === "unavailable"
          ? { kind: "unavailable", reason: "identity_unavailable" }
          : { kind: "available", advertisement: e2eeAdvertisement(script.length, 2_000_000) };
      };

    it("rebuilds the connection only for failures that are consecutive", async () => {
      // Each throw is followed by an attempt that completed — it found the
      // statement could not be built yet — so no two of them are a run.
      const script: ("available" | "unavailable" | "throw")[] = [
        "available",
        "throw",
        "unavailable",
        "throw",
        "unavailable",
        "throw",
        "available",
      ];
      const { connector, statementsSent, advance } = await minor3Connector(scripted(script));
      await expect(connector.refreshE2eeState()).rejects.toThrow();
      for (let step = 0; step < 40 && script.length > 0; step += 1) {
        expect(connector.status().state).toBe("online");
        await advance(30_000);
      }
      expect(script).toEqual([]);
      expect(connector.status().state).toBe("online");
      expect(statementsSent()).toBe(2);
      await connector.stop();
    });

    it("keeps the unavailable and failure schedules from stretching each other", async () => {
      const script: ("available" | "unavailable" | "throw")[] = [
        "available",
        "throw",
        "unavailable",
        "unavailable",
        "throw",
        "available",
      ];
      const { clock, connector, statementsSent, advance } = await minor3Connector(scripted(script));
      await expect(connector.refreshE2eeState()).rejects.toThrow();
      await clock.advance(1_000);
      await settle();
      expect(script).toHaveLength(3);
      // The first unavailable retry, not one a step further for the throw before it.
      await advance(30_000);
      expect(script).toHaveLength(2);
      await advance(30_000);
      await advance(30_000);
      expect(script).toHaveLength(1);
      // The first failure retry, not one stretched by the unavailable ones.
      await clock.advance(1_000);
      await settle();
      expect(script).toEqual([]);
      expect(statementsSent()).toBe(2);
      expect(connector.status().state).toBe("online");
      await connector.stop();
    });
  });

  it("retries a transient proof preflight with fresh material and one timer", async () => {
    const clock = scheduler();
    const activeIdentity = identity();
    const sockets: FakeSocket[] = [];
    let proofAttempts = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        createRelayAuthenticationFrame: async (...input) => {
          proofAttempts += 1;
          if (proofAttempts === 1) throw new HubRelayAuthenticationError("server_draining");
          const frame = await activeIdentity.createRelayAuthenticationFrame(...input);
          if (frame.peer !== "node") throw new Error("unexpected authentication peer");
          return { ...frame, nonce: new Uint8Array(32).fill(proofAttempts) };
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });

    const starting = connector.start();
    await settle();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "server_draining",
    });
    expect(proofAttempts).toBe(1);
    // The socket opened beside the refused proof is released, unused.
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.sent).toHaveLength(0);
    expect(sockets[0]!.closeCalls).toBe(1);
    expect(clock.timers.size).toBe(1);

    await clock.advance(1_000);
    await settle();
    expect(proofAttempts).toBe(2);
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit("open", {} as Event);
    const auth = decodeRelayFrame(sockets[1]!.sent[0]!);
    expect(
      auth.ok && auth.value.type === "auth" && auth.value.peer === "node" && auth.value.nonce,
    ).toEqual(new Uint8Array(32).fill(2));
    sockets[1]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    await settle();
    expect(connector.status().state).toBe("online");
    expect(clock.timers.size).toBe(2);
    await connector.stop();
    expect(clock.timers.size).toBe(0);
  });

  it("proves before opening a socket after a refused proof, and opens beside the proof again once authenticated", async () => {
    const clock = scheduler();
    const activeIdentity = identity();
    const order: string[] = [];
    const sockets: FakeSocket[] = [];
    let proofAttempts = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        createRelayAuthenticationFrame: async (...input) => {
          proofAttempts += 1;
          const attempt = proofAttempts;
          order.push(`proof:${attempt}`);
          await Promise.resolve();
          if (attempt === 1) throw new HubRelayAuthenticationError("server_draining");
          const frame = await activeIdentity.createRelayAuthenticationFrame(...input);
          order.push(`proved:${attempt}`);
          return frame;
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          order.push(`open:${proofAttempts}`);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const ready = {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent;

    const starting = connector.start();
    await settle(50);
    // The first attempt opens beside its proof; the Hub refuses the proof.
    expect(order).toEqual(["proof:1", "open:1"]);
    await clock.advance(1_000);
    await settle(50);
    // The retry proves first: no socket until the proof is in hand.
    expect(order).toEqual(["proof:1", "open:1", "proof:2", "proved:2", "open:2"]);
    sockets[1]!.emit("open", {} as Event);
    sockets[1]!.emit("message", ready);
    await starting;
    await settle(50);
    expect(connector.status().state).toBe("online");

    // Once authenticated, a later reconnect opens beside its proof again.
    sockets[1]!.emit("close", { code: 1006, reason: "", wasClean: false } as CloseEvent);
    await settle(50);
    await clock.advance(30_000);
    await settle(50);
    expect(order.slice(5, 7)).toEqual(["proof:3", "open:3"]);
    await connector.stop();
  });

  it("keeps opening beside the proof after a proof that failed on the network", async () => {
    const clock = scheduler();
    const activeIdentity = identity();
    const order: string[] = [];
    let proofAttempts = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        createRelayAuthenticationFrame: async (...input) => {
          proofAttempts += 1;
          order.push(`proof:${proofAttempts}`);
          await Promise.resolve();
          const attempt = proofAttempts;
          if (attempt === 1) throw new HubRelayAuthenticationError("network");
          const frame = await activeIdentity.createRelayAuthenticationFrame(...input);
          order.push(`proved:${attempt}`);
          return frame;
        },
      },
      transport: {
        open: () => {
          order.push(`open:${proofAttempts}`);
          return new FakeSocket();
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });

    void connector.start();
    await settle(50);
    expect(order).toEqual(["proof:1", "open:1"]);
    await clock.advance(1_000);
    await settle(50);
    // The outage reached no Hub: the reconnect that ends it stays concurrent.
    expect(order).toEqual(["proof:1", "open:1", "proof:2", "open:2", "proved:2"]);
    await connector.stop();
  });

  it.each(["ping", "pong"] as const)(
    "handles %s while another channel is waiting for its session to open",
    async (type) => {
      const clock = scheduler();
      const socket = new FakeSocket();
      let finishOpen!: () => void;
      const opening = new Promise<void>((resolve) => {
        finishOpen = resolve;
      });
      const open = vi.fn(async () => {
        await opening;
        return {
          receive: async () => true,
          queuedBytes: async () => 0,
          supportsChunkedMessages: () => false,
          close: async () => undefined,
        };
      });
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity(),
        transport: { open: () => socket },
        channels: { open },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
      });
      const starting = connector.start();
      await settle();
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 2,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await starting;
      try {
        socket.emit("message", {
          data: encoded({
            type: "channel.open",
            protocolMajor: 1,
            protocolMinor: 2,
            channelId: `ch_${"W".repeat(22)}` as RelayChannelId,
            capability: "ryco.rpc",
            effectiveRole: "operator",
          }),
        } as MessageEvent);
        await settle();
        expect(open).toHaveBeenCalledTimes(1);

        let nonce = new Uint8Array(8).fill(4);
        if (type === "pong") {
          connector.nudge();
          const probe = decodeRelayFrame(socket.sent.at(-1)!);
          if (!probe.ok || probe.value.type !== "ping") throw new Error("expected probe");
          nonce = Uint8Array.from(probe.value.nonce);
        }
        socket.emit("message", {
          data: encoded({ type, protocolMajor: 1, protocolMinor: 2, nonce }),
        } as MessageEvent);
        await settle();
        if (type === "ping") {
          expect(decodeRelayFrame(socket.sent.at(-1)!)).toMatchObject({
            ok: true,
            value: { type: "pong", nonce },
          });
        } else {
          await clock.advance(5_000);
          await settle();
          expect(connector.status().state).toBe("online");
          expect(socket.closeCalls).toBe(0);
        }
      } finally {
        finishOpen();
        await settle();
        await connector.stop();
      }
      expect(clock.timers.size).toBe(0);
    },
  );

  it("flushes asynchronous channel output without waiting for another inbound frame", async () => {
    const socket = new FakeSocket();
    const channelId = `ch_${"W".repeat(22)}` as RelayChannelId;
    let sendChannelBytes: RelayChannelSendHandle | undefined;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: { open: () => socket },
      channels: {
        open: async ({ send }) => {
          sendChannelBytes = send;
          return {
            receive: async () => true,
            queuedBytes: async () => 0,
            supportsChunkedMessages: () => false,
            close: async () => undefined,
          };
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    socket.emit("message", {
      data: encoded({
        type: "channel.open",
        protocolMajor: 1,
        protocolMinor: 2,
        channelId,
        capability: "ryco.rpc",
        effectiveRole: "operator",
      }),
    } as MessageEvent);
    await settle();
    expect(decodeRelayFrame(socket.sent.at(-1)!)).toMatchObject({
      ok: true,
      value: { type: "channel.accept", channelId },
    });

    expect(sendChannelBytes?.(Uint8Array.of(0, 255, 7))).toEqual({ accepted: true });
    await Promise.resolve();
    const output = decodeRelayFrame(socket.sent.at(-1)!);
    expect(output).toMatchObject({
      ok: true,
      value: { type: "data", channelId, sequence: 0 },
    });
    expect(
      output.ok &&
        output.value.type === "data" &&
        stripRelayChunkCapabilityPrelude(output.value.payload).message,
    ).toEqual(Uint8Array.of(0, 255, 7));
    await connector.stop();
  });

  it("puts a channel's last record on the wire before the outer channel.close", async () => {
    // The ordering §10.3-style close protocols depend on, asserted through the
    // production wiring rather than a test hook: the registry drains the
    // channel itself, so this holds however the connector schedules flushes.
    const socket = new FakeSocket();
    const channelId = `ch_${"F".repeat(22)}` as RelayChannelId;
    let sendChannelBytes: ((bytes: Uint8Array) => boolean) | undefined;
    let closeChannel: ((reason: "channel_rejected") => void) | undefined;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: { open: () => socket },
      channels: {
        open: async ({ send, close }) => {
          sendChannelBytes = (bytes) => send(bytes).accepted;
          closeChannel = close;
          return {
            receive: async () => true,
            queuedBytes: async () => 0,
            supportsChunkedMessages: () => false,
            close: async () => undefined,
          };
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    socket.emit("message", {
      data: encoded({
        type: "channel.open",
        protocolMajor: 1,
        protocolMinor: 2,
        channelId,
        capability: "ryco.rpc",
        effectiveRole: "operator",
      }),
    } as MessageEvent);
    await settle();
    socket.sent.length = 0;

    expect(sendChannelBytes?.(Uint8Array.of(0xff, 0x03))).toBe(true);
    closeChannel?.("channel_rejected");
    await settle();

    const frames = socket.sent.map((bytes) => {
      const decoded = decodeRelayFrame(bytes);
      if (!decoded.ok) throw new Error(decoded.error.code);
      return decoded.value;
    });
    expect(frames.map((frame) => frame.type)).toEqual(["data", "channel.close"]);
    expect(
      frames[0]?.type === "data" && stripRelayChunkCapabilityPrelude(frames[0].payload).message,
    ).toEqual(Uint8Array.of(0xff, 0x03));
    expect(frames[1]).toMatchObject({ channelId, reason: "channel_rejected" });
    await connector.stop();
  });

  it("gives the first channel after enrollment approval a connection identity", async () => {
    // The first connect after approval publishes the registry before its
    // post-authentication identity read completes, so a channel opened in that
    // window used to be handed no Hub origin and no node id — for its entire
    // lifetime, since the value was captured once at open.
    const clock = scheduler();
    const socket = new FakeSocket();
    const channelId = `ch_${"E".repeat(22)}` as RelayChannelId;
    const nodeId = `node_${"N".repeat(22)}`;
    let pending = false;
    let readCalls = 0;
    let releaseIdentityRead: (() => void) | undefined;
    const identityRead = new Promise<void>((resolve) => {
      releaseIdentityRead = resolve;
    });
    let connection:
      | (() => { readonly hubOrigin: string; readonly nodeId: string } | undefined)
      | undefined;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => {
          readCalls += 1;
          // The post-authentication read, and only that one, is held open.
          if (readCalls > 2) await identityRead;
          return {
            version: 1,
            revision: 1,
            environmentId: `env_${"E".repeat(22)}`,
            protectedStoreBackend: "os" as const,
            pendingEnrollment: pending
              ? {
                  hubOrigin: "https://relay.example",
                  keySecretName: "node-key.fixture",
                  pollingSecretName: "enrollment-poll.fixture",
                  label: "Test node",
                  deviceCode: "ABCD-EFGH",
                  createdAt: 1,
                  expiresAt: 2_000_000,
                  pollIntervalMs: 1_000,
                  cleanupRequested: false,
                }
              : null,
            activeNode:
              readCalls > 2
                ? {
                    hubOrigin: "https://relay.example",
                    nodeId,
                    activeKeyId: `nkey_${"K".repeat(22)}`,
                    activeKeySecretName: "node-key.fixture",
                    cleanupPollingSecretName: null,
                    enrolledAt: 1,
                  }
                : null,
            stagedRotation: null,
            pendingTeardown: null,
          };
        },
        startEnrollment: async () => {
          pending = true;
          return {
            deviceCode: "ABCD-EFGH",
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            environmentId: `env_${"E".repeat(22)}`,
            publicKey: {
              algorithm: "ed25519" as const,
              publicKey: new Uint8Array(32),
              fingerprint: new Uint8Array(32),
            },
          };
        },
        pollEnrollment: async () => ({
          status: "approved" as const,
          nodeId,
          environmentId: `env_${"E".repeat(22)}`,
          activeKeyId: `nkey_${"K".repeat(22)}`,
          enrolledAt: 1,
        }),
      }),
      transport: { open: () => socket },
      channels: {
        open: async (input) => {
          connection = input.connection;
          return {
            receive: async () => true,
            queuedBytes: async () => 0,
            supportsChunkedMessages: () => false,
            close: async () => undefined,
          };
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    await connector.enroll();
    await clock.advance(1_000);
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await Promise.resolve();
    socket.emit("message", {
      data: encoded({
        type: "channel.open",
        protocolMajor: 1,
        protocolMinor: 2,
        channelId,
        capability: "ryco.rpc",
        effectiveRole: "operator",
      }),
    } as MessageEvent);
    await settle();

    // The channel is live while the identity read is still outstanding, and it
    // already knows who this connection is.
    expect(connector.status().state).toBe("authenticating");
    expect(connection?.()).toEqual({ hubOrigin: "https://relay.example", nodeId });

    releaseIdentityRead?.();
    await settle();
    expect(connector.status()).toMatchObject({ state: "online", activeChannels: 1 });
    // Still read live, not captured at open.
    expect(connection?.()).toEqual({ hubOrigin: "https://relay.example", nodeId });
    await connector.stop();
  });

  it("handles a channel opened immediately after ready while identity confirmation is pending", async () => {
    const socket = new FakeSocket();
    const channelId = `ch_${"I".repeat(22)}` as RelayChannelId;
    const activeIdentity = identity();
    let readCalls = 0;
    let releaseIdentityRead: (() => void) | undefined;
    const identityRead = new Promise<void>((resolve) => {
      releaseIdentityRead = resolve;
    });
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        readState: async () => {
          readCalls += 1;
          if (readCalls > 1) await identityRead;
          return activeIdentity.readState();
        },
      },
      transport: { open: () => socket },
      channels: {
        open: async () => ({
          receive: async () => true,
          queuedBytes: async () => 0,
          supportsChunkedMessages: () => false,
          close: async () => undefined,
        }),
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await Promise.resolve();
    socket.emit("message", {
      data: encoded({
        type: "channel.open",
        protocolMajor: 1,
        protocolMinor: 2,
        channelId,
        capability: "ryco.rpc",
        effectiveRole: "operator",
      }),
    } as MessageEvent);
    await settle();

    expect(connector.status().state).toBe("authenticating");
    expect(decodeRelayFrame(socket.sent.at(-1)!)).toMatchObject({
      ok: true,
      value: { type: "channel.accept", channelId },
    });

    releaseIdentityRead?.();
    await starting;
    expect(connector.status()).toMatchObject({ state: "online", activeChannels: 1 });
    await connector.stop();
  });

  it("fails closed on a directionally inappropriate post-authentication frame", async () => {
    const socket = new FakeSocket();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: { open: () => socket },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;

    socket.emit("message", {
      data: encoded({
        type: "pong",
        protocolMajor: 1,
        protocolMinor: 2,
        nonce: new Uint8Array(8).fill(3),
      }),
    } as MessageEvent);
    await settle();

    expect(socket.closeCalls).toBe(1);
    expect(connector.status()).toMatchObject({ state: "degraded", failure: "protocol_invalid" });
    await connector.stop();
  });

  describe("inbound frame order", () => {
    const liveChannel = `ch_${"L".repeat(22)}` as RelayChannelId;
    const openingChannel = `ch_${"P".repeat(22)}` as RelayChannelId;

    function gate() {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    }

    /**
     * An online connector whose channel sessions record what they receive.
     * `holdOpen` keeps one channel's session in preparation until released.
     */
    async function onlineConnector(
      options: {
        readonly protocolMinor?: 2 | 3;
        readonly onE2eeEnrollmentRevoked?: () => Promise<void>;
        readonly receive?: (channelId: RelayChannelId, bytes: Uint8Array) => Promise<boolean>;
      } = {},
    ) {
      const protocolMinor = options.protocolMinor ?? 2;
      const socket = new FakeSocket();
      const clock = scheduler();
      const received: string[] = [];
      const closed: RelayChannelId[] = [];
      const preparing = new Map<string, Promise<void>>();
      const activeIdentity = identity();
      const open = vi.fn(async ({ channelId }: { readonly channelId: RelayChannelId }) => {
        await preparing.get(channelId as string);
        return {
          receive: async (bytes: Uint8Array) => {
            if (options.receive !== undefined) return options.receive(channelId, bytes);
            received.push(`${channelId}:${bytes[0]}`);
            return true;
          },
          queuedBytes: async () => 0,
          supportsChunkedMessages: () => false,
          close: async () => {
            closed.push(channelId);
          },
        } satisfies RelayRpcChannelSession;
      });
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity({
          createRelayAuthenticationFrame: async () => {
            const frame = await activeIdentity.createRelayAuthenticationFrame(
              "https://relay.example",
              { protocolMajor: 1, protocolMinor },
            );
            return { ...frame, protocolMinor } as RelayNodeAuthHandshake;
          },
        }),
        transport: { open: () => socket },
        channels: { open },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
        ...(options.onE2eeEnrollmentRevoked === undefined
          ? {}
          : { onE2eeEnrollmentRevoked: options.onE2eeEnrollmentRevoked }),
      });
      const starting = connector.start();
      await settle();
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await starting;
      expect(connector.status().state).toBe("online");
      return {
        connector,
        socket,
        received,
        closed,
        open,
        deliver: (frame: RelayFrame) => {
          socket.emit("message", { data: encoded(frame) } as MessageEvent);
        },
        holdOpen: (channelId: RelayChannelId) => {
          const preparation = gate();
          preparing.set(channelId as string, preparation.promise);
          return preparation.release;
        },
        channelOpen: (channelId: RelayChannelId): RelayFrame => ({
          type: "channel.open",
          protocolMajor: 1,
          protocolMinor,
          channelId,
          capability: "ryco.rpc",
          effectiveRole: "operator",
        }),
        channelData: (channelId: RelayChannelId, sequence: number, byte: number): RelayFrame => ({
          type: "data",
          protocolMajor: 1,
          protocolMinor,
          channelId,
          sequence: sequence as never,
          payload: Uint8Array.of(byte),
        }),
      };
    }

    it("handles a live channel's frames while another channel's session is still opening", async () => {
      const relay = await onlineConnector();
      relay.deliver(relay.channelOpen(liveChannel));
      await settle(50);
      const finishOpen = relay.holdOpen(openingChannel);
      relay.deliver(relay.channelOpen(openingChannel));
      await settle(50);
      expect(relay.open).toHaveBeenCalledTimes(2);

      relay.deliver(relay.channelData(liveChannel, 0, 1));
      relay.deliver(relay.channelData(liveChannel, 1, 2));
      await settle(50);
      // Delivered while the other session is still being prepared.
      expect(relay.received).toEqual([`${liveChannel}:1`, `${liveChannel}:2`]);

      finishOpen();
      await settle(50);
      const accepted = relay.socket.sent
        .map((bytes) => decodeRelayFrame(bytes))
        .flatMap((result) =>
          result.ok && result.value.type === "channel.accept" ? [result.value.channelId] : [],
        );
      expect(accepted).toEqual([liveChannel, openingChannel]);
      expect(relay.connector.status()).toMatchObject({ state: "online", activeChannels: 2 });
      await relay.connector.stop();
    });

    it("holds a channel's own frames until its session has opened", async () => {
      const relay = await onlineConnector();
      const finishOpen = relay.holdOpen(openingChannel);
      relay.deliver(relay.channelOpen(openingChannel));
      relay.deliver(relay.channelData(openingChannel, 0, 7));
      relay.deliver(relay.channelData(openingChannel, 1, 8));
      await settle(50);
      expect(relay.received).toEqual([]);

      finishOpen();
      await settle(50);
      expect(relay.received).toEqual([`${openingChannel}:7`, `${openingChannel}:8`]);
      expect(relay.connector.status()).toMatchObject({ state: "online", activeChannels: 1 });
      await relay.connector.stop();
    });

    it("orders a connection-scoped frame after the frames before it and before the frames after it", async () => {
      const revocation = gate();
      const revoked: string[] = [];
      const relay = await onlineConnector({
        protocolMinor: 3,
        onE2eeEnrollmentRevoked: async () => {
          revoked.push("started");
          await revocation.promise;
          revoked.push("finished");
        },
      });
      relay.deliver(relay.channelOpen(liveChannel));
      await settle(50);
      const finishOpen = relay.holdOpen(openingChannel);
      relay.deliver(relay.channelOpen(openingChannel));
      relay.deliver({
        type: "e2ee.enrollment-revoked",
        protocolMajor: 1,
        protocolMinor: 3,
        enrollmentId: `enr_${"E".repeat(22)}`,
        enrollmentRevision: 1,
        accountAuthEpoch: 1,
        deviceAuthEpoch: 2,
      } as unknown as RelayFrame);
      relay.deliver(relay.channelData(liveChannel, 0, 1));
      await settle(50);
      // The revocation waits for the open received before it, and the live
      // channel's data received after it waits for the revocation.
      expect(revoked).toEqual([]);
      expect(relay.received).toEqual([]);

      finishOpen();
      await settle(50);
      expect(revoked).toEqual(["started"]);
      expect(relay.received).toEqual([]);

      revocation.release();
      await settle(50);
      expect(revoked).toEqual(["started", "finished"]);
      expect(relay.received).toEqual([`${liveChannel}:1`]);
      await relay.connector.stop();
    });

    it.each([
      {
        name: "a frame for a channel that never existed",
        failure: "protocol_invalid",
        frame: (relay: Awaited<ReturnType<typeof onlineConnector>>) =>
          relay.channelData(`ch_${"U".repeat(22)}` as RelayChannelId, 0, 1),
        receive: undefined,
      },
      {
        name: "a channel session that throws",
        failure: "internal_error",
        frame: (relay: Awaited<ReturnType<typeof onlineConnector>>) =>
          relay.channelData(liveChannel, 0, 1),
        receive: async () => {
          throw new Error("session failed");
        },
      },
    ] as const)(
      "fails the connection on $name while another channel is opening",
      async ({ failure, frame, receive }) => {
        const relay = await onlineConnector(receive === undefined ? {} : { receive });
        relay.deliver(relay.channelOpen(liveChannel));
        await settle(50);
        const finishOpen = relay.holdOpen(openingChannel);
        relay.deliver(relay.channelOpen(openingChannel));
        await settle(50);

        relay.deliver(frame(relay));
        await settle(50);
        expect(relay.socket.closeCalls).toBe(1);
        expect(relay.connector.status()).toMatchObject({ state: "degraded", failure });

        // The session still being prepared never goes live: it is closed as
        // soon as it exists.
        finishOpen();
        await settle(50);
        expect(relay.closed).toEqual([liveChannel, openingChannel]);
        await relay.connector.stop();
      },
    );

    it("forgets a channel's queue once its frames are handled", async () => {
      const failures: unknown[] = [];
      const order = new RelayInboundFrameOrder(async (error) => {
        failures.push(error);
      });
      const handled: string[] = [];
      const preparation = gate();
      const frame = (
        type: "channel.open" | "channel.close",
        channelId: RelayChannelId,
      ): RelayFrame =>
        type === "channel.open"
          ? {
              type,
              protocolMajor: 1,
              protocolMinor: 2,
              channelId,
              capability: "ryco.rpc",
              effectiveRole: "operator",
            }
          : { type, protocolMajor: 1, protocolMinor: 2, channelId };

      order.schedule(frame("channel.open", openingChannel), async () => {
        await preparation.promise;
        handled.push("opening:open");
      });
      order.schedule(frame("channel.close", openingChannel), async () => {
        handled.push("opening:close");
      });
      order.schedule(frame("channel.open", liveChannel), async () => {
        handled.push("live:open");
      });
      order.schedule(frame("channel.close", liveChannel), async () => {
        throw new Error("close failed");
      });
      await settle(50);
      expect(handled).toEqual(["live:open"]);
      // A failed handler is reported and does not keep its channel queued.
      expect(failures).toEqual([new Error("close failed")]);
      expect(order.queuedChannels).toBe(1);

      preparation.release();
      await order.settled();
      expect(handled).toEqual(["live:open", "opening:open", "opening:close"]);
      expect(order.queuedChannels).toBe(0);
    });
  });

  describe("liveness watch", () => {
    // Timers run on process uptime, which stops while the machine sleeps, so a
    // wake shows up only as the wall clock jumping ahead of the timers.
    function sleepingScheduler() {
      const clock = scheduler();
      let slept = 0;
      return {
        ...clock,
        value: { ...clock.value, now: () => clock.value.now() + slept },
        sleep: (milliseconds: number) => {
          slept += milliseconds;
        },
      };
    }

    async function onlineConnector(options: { readonly network?: () => string } = {}) {
      const clock = sleepingScheduler();
      const sockets: FakeSocket[] = [];
      const connector = new HubConnector({
        config: enabledConfig,
        identity: identity(),
        transport: {
          open: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
          },
        },
        channels: { open: async () => Promise.reject(new Error("unused")) },
        enrollmentMetadata,
        scheduler: clock.value,
        networkFingerprint: options.network ?? (() => "192.168.1.2"),
      });
      const starting = connector.start();
      await settle();
      sockets[0]!.emit("open", {} as Event);
      sockets[0]!.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 2,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await starting;
      return { clock, sockets, connector };
    }

    const sentFrames = (socket: FakeSocket) =>
      socket.sent.map((bytes) => decodeRelayFrame(bytes)).flatMap((r) => (r.ok ? [r.value] : []));

    it("proves the socket with a ping after the machine wakes", async () => {
      const { clock, sockets, connector } = await onlineConnector();
      clock.sleep(10 * 60_000);
      await clock.advance(5_000);
      await settle();

      const ping = sentFrames(sockets[0]!).find((frame) => frame.type === "ping");
      expect(ping).toBeDefined();
      if (ping?.type !== "ping") throw new Error("expected a ping");
      sockets[0]!.emit("message", {
        data: encoded({ type: "pong", protocolMajor: 1, protocolMinor: 2, nonce: ping.nonce }),
      } as MessageEvent);
      await settle();
      await clock.advance(5_000);
      await settle();

      expect(connector.status().state).toBe("online");
      await connector.stop();
      expect(clock.timers.size).toBe(0);
    });

    it("reconnects at once when the probe goes unanswered", async () => {
      const { clock, sockets, connector } = await onlineConnector();
      clock.sleep(10 * 60_000);
      await clock.advance(5_000);
      await settle();
      await clock.advance(5_000);
      await settle();

      expect(connector.status()).toMatchObject({
        state: "degraded",
        failure: "heartbeat_timeout",
      });
      await clock.advance(1_000);
      await settle();
      expect(sockets).toHaveLength(2);
      await connector.stop();
    });

    it("starts the backoff over when the socket turns out dead after a wake", async () => {
      const { clock, sockets, connector } = await onlineConnector();
      const authenticate = () => {
        sockets.at(-1)!.emit("open", {} as Event);
        sockets.at(-1)!.emit("message", {
          data: encoded({
            type: "ready",
            protocolMajor: 1,
            protocolMinor: 2,
            limits: RELAY_INITIAL_LIMITS,
          }),
        } as MessageEvent);
      };
      // Trouble shortly before the sleep, then online for less than the stable interval.
      sockets[0]!.emit("close", {} as CloseEvent);
      await settle();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await clock.advance(60_000);
        await settle();
        if (attempt < 4) sockets.at(-1)!.emit("close", {} as CloseEvent);
        await settle();
      }
      authenticate();
      await settle();
      expect(connector.status().state).toBe("online");

      clock.sleep(10 * 60_000);
      await clock.advance(5_000);
      await settle();
      // The Hub had given the sleeping machine up; its close arrives right after the wake.
      const attemptsBefore = sockets.length;
      sockets.at(-1)!.emit("close", {} as CloseEvent);
      await settle();
      await clock.advance(1_000);
      await settle();
      expect(sockets).toHaveLength(attemptsBefore + 1);
      await connector.stop();
    });

    it("stays off once the owner turned it off, whatever the machine or the network does", async () => {
      let network = "192.168.1.2";
      const { clock, sockets, connector } = await onlineConnector({ network: () => network });

      const status = await connector.pause();
      expect(status).toMatchObject({ state: "disabled", paused: true });
      expect(sockets[0]!.closeCalls).toBe(1);
      expect(clock.timers.size).toBe(0);

      // A late close of that socket, a wake, a new network and a nudge change nothing.
      sockets[0]!.emit("close", {} as CloseEvent);
      clock.sleep(10 * 60_000);
      network = "10.0.0.7";
      connector.nudge();
      await clock.advance(120_000);
      await settle();
      expect(sockets).toHaveLength(1);
      expect(connector.status()).toMatchObject({ state: "disabled", paused: true });

      const resuming = connector.resume();
      await settle();
      expect(sockets).toHaveLength(2);
      sockets[1]!.emit("open", {} as Event);
      sockets[1]!.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 2,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await resuming;
      expect(connector.status().state).toBe("online");
      expect(connector.status().paused).toBeUndefined();

      // The watch is back too: a wake proves this socket again.
      clock.sleep(10 * 60_000);
      await clock.advance(5_000);
      await settle();
      expect(sentFrames(sockets[1]!).some((frame) => frame.type === "ping")).toBe(true);
      await connector.stop();
      expect(clock.timers.size).toBe(0);
    });

    it("drops the retry it was waiting for when it is turned off", async () => {
      const { clock, sockets, connector } = await onlineConnector();
      sockets[0]!.emit("close", {} as CloseEvent);
      await settle();
      expect(connector.status()).toMatchObject({ degradedMode: "backing_off" });

      await connector.pause();
      expect(clock.timers.size).toBe(0);
      await clock.advance(10 * 60_000);
      await settle();
      expect(sockets).toHaveLength(1);
      expect(connector.status()).toEqual(
        expect.objectContaining({ state: "disabled", paused: true }),
      );
      expect(connector.status().nextRetryAt).toBeUndefined();
      await connector.stop();
    });

    it("lets go of an attempt that is under way when it is turned off", async () => {
      const { clock, sockets, connector } = await onlineConnector();
      sockets[0]!.emit("close", {} as CloseEvent);
      await settle();
      await clock.advance(1_000);
      await settle();
      expect(sockets).toHaveLength(2);

      const paused = connector.pause();
      sockets[1]!.emit("open", {} as Event);
      await paused;
      await settle();
      expect(connector.status()).toMatchObject({ state: "disabled", paused: true });
      expect(sockets[1]!.closeCalls).toBeGreaterThan(0);
      expect(clock.timers.size).toBe(0);
      await expect(connector.enroll()).rejects.toThrow("unavailable");
      await connector.stop();
    });

    it("retries immediately when the network changes while backing off", async () => {
      let network = "192.168.1.2";
      const { clock, sockets, connector } = await onlineConnector({ network: () => network });
      // Grow the backoff: every attempt fails before authenticating.
      sockets[0]!.emit("close", {} as CloseEvent);
      await settle();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await clock.advance(60_000);
        await settle();
        sockets.at(-1)!.emit("close", {} as CloseEvent);
        await settle();
      }
      const attemptsBefore = sockets.length;
      expect(connector.status()).toMatchObject({ state: "degraded", degradedMode: "backing_off" });

      network = "10.0.0.7";
      await clock.advance(5_000);
      await settle();

      expect(sockets.length).toBe(attemptsBefore + 1);
      await connector.stop();
    });
  });

  it("times out a missing heartbeat and resets backoff only after stability", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const connector = new HubConnector({
      config: { ...enabledConfig, reconnectStableMs: 5_000 },
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;

    sockets[0]!.emit("close", {} as CloseEvent);
    await settle();
    expect(connector.status().reconnectAttempt).toBe(0);
    await clock.advance(1_000);
    await settle();
    sockets[1]!.emit("open", {} as Event);
    sockets[1]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await settle();
    await clock.advance(5_000);
    sockets[1]!.emit("close", {} as CloseEvent);
    await settle();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      failure: "network_unavailable",
      reconnectAttempt: 0,
    });

    await clock.advance(1_000);
    await settle();
    sockets[2]!.emit("open", {} as Event);
    sockets[2]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await settle();
    await clock.advance(RELAY_INITIAL_LIMITS.deadConnectionTimeoutMs);
    await settle();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      failure: "heartbeat_timeout",
    });
    await connector.stop();
    expect(clock.timers.size).toBe(0);
  });

  it("confirms an activated staged key only after the replacement key authenticates", async () => {
    const socket = new FakeSocket();
    const confirmed: string[] = [];
    const activeState = {
      version: 1 as const,
      revision: 2,
      environmentId: `env_${"E".repeat(22)}`,
      protectedStoreBackend: "os" as const,
      pendingEnrollment: null,
      activeNode: {
        hubOrigin: "https://relay.example",
        nodeId: `node_${"N".repeat(22)}`,
        activeKeyId: `nkey_${"K".repeat(22)}`,
        activeKeySecretName: "node-key.old",
        cleanupPollingSecretName: null,
        enrolledAt: 1,
      },
      stagedRotation: {
        hubOrigin: "https://relay.example",
        rotationRequestId: `rot_${"R".repeat(22)}`,
        newKeyId: `nkey_${"Q".repeat(22)}`,
        newKeySecretName: "node-key.new",
        continuityMode: "continue" as const,
        stagedAt: 2,
        activatedAt: 3,
      },
      pendingTeardown: null,
    };
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => activeState,
        confirmAuthenticatedKey: async (_origin, keyId) => {
          confirmed.push(keyId);
          return { continuityBreak: null };
        },
      }),
      transport: { open: () => socket },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    expect(confirmed).toEqual([activeState.stagedRotation.newKeyId]);
    await connector.stop();
  });

  it("retries a refused fresh proof on its own slow schedule instead of parking", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    let proofs = 0;
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        createRelayAuthenticationFrame: async (...input) => {
          proofs += 1;
          return activeIdentity.createRelayAuthenticationFrame(...input);
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code: "authentication_failed",
        fatal: true,
      }),
    } as MessageEvent);
    await starting;
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "authentication_failed",
      reconnectAttempt: 0,
      nextRetryAt: new Date(clock.value.now() + 1_012_500).toISOString(),
    });
    expect(clock.timers.size).toBe(1);

    // Nothing that suggests the network moved makes a refused proof worth
    // retrying sooner.
    connector.nudge();
    await settle();
    expect(proofs).toBe(1);

    await clock.advance(1_012_500);
    await settle();
    // A fresh challenge and a fresh proof, through the full handshake.
    expect(proofs).toBe(2);
    expect(sockets).toHaveLength(2);
    await connector.stop();
    expect(clock.timers.size).toBe(0);
  });

  it("retries a keychain that is locked at launch instead of waiting for resume", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const activeIdentity = identity();
    let locked = true;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        readState: async () => {
          if (locked) throw new Error("keychain locked");
          return activeIdentity.readState();
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "identity_unavailable",
      nextRetryAt: new Date(clock.value.now() + 33_000).toISOString(),
    });

    await clock.advance(33_000);
    await settle();
    expect(connector.status()).toMatchObject({
      failure: "identity_unavailable",
      reconnectAttempt: 1,
      nextRetryAt: new Date(clock.value.now() + 60_000).toISOString(),
    });
    expect(sockets).toHaveLength(0);

    // Unlocking the screen, or waking the machine, is when a keychain opens.
    locked = false;
    connector.nudge();
    await settle();
    expect(sockets).toHaveLength(1);
    expect(connector.status().state).toBe("authenticating");
    await connector.stop();
    expect(clock.timers.size).toBe(0);
  });

  it("still parks a credential store that failed to open, which only a restart rebuilds", async () => {
    const clock = scheduler();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => {
          throw new HubIdentityRuntimeError("identity_store_unavailable");
        },
      }),
      transport: {
        open: () => {
          throw new Error("unused");
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "identity_store_unavailable",
    });
    expect(clock.timers.size).toBe(0);
    await connector.stop();
  });

  it("does not wait for an approval of a sign-in that broke off", async () => {
    const clock = scheduler();
    let polls = 0;
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        readState: async () => ({
          ...(await activeIdentity.readState()),
          activeNode: null,
          pendingEnrollment: {
            kind: "native-claim" as const,
            hubOrigin: "https://relay.example",
            keySecretName: "node-key.native-claim.fixture",
            pollingSecretName: "native-claim.marker.fixture",
            label: null,
            deviceCode: null,
            createdAt: 1,
            expiresAt: null,
            pollIntervalMs: null,
            cleanupRequested: false,
          },
        }),
        pollEnrollment: async () => {
          polls += 1;
          throw new Error("not resumable");
        },
      },
      transport: {
        open: () => {
          throw new Error("unused");
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    await clock.advance(10 * 60_000);
    await settle();
    // Ready for a sign-in or an enrollment, not "reconnecting" for good.
    expect(connector.status().state).toBe("enrolling");
    expect(polls).toBe(0);
    expect(clock.timers.size).toBe(0);
    expect(await connector.identitySummary()).toEqual({ enrolled: "none" });
    await connector.stop();
  });

  it("leaves the identity to another local copy while it is turned off", async () => {
    const clock = scheduler();
    const lockCalls: string[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      processLock: {
        acquire: async () => {
          lockCalls.push("acquire");
          return "acquired";
        },
        release: async () => {
          lockCalls.push("release");
        },
      },
    });
    void connector.start();
    await settle();
    expect(lockCalls).toEqual(["acquire"]);

    // An operation that is running keeps the identity until it is done.
    let finish: () => void = () => undefined;
    const operation = connector.asIdentityOwner(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    await settle();
    await connector.pause();
    expect(lockCalls).toEqual(["acquire"]);
    finish();
    await operation;
    expect(lockCalls).toEqual(["acquire", "release"]);

    // Leaving works while it is off, and does not turn it on.
    expect(await connector.leave()).toMatchObject({ state: "disabled", paused: true });
    expect(lockCalls).toEqual(["acquire", "release", "acquire", "release"]);
    void connector.resume();
    await settle();
    expect(connector.status().paused).toBeUndefined();
    expect(connector.status().state).not.toBe("disabled");
    await connector.stop();
  });

  it("leaves the identity to a running operation when it is turned off while both still claim it", async () => {
    const clock = scheduler();
    const lockCalls: string[] = [];
    const answers: Array<() => void> = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      processLock: {
        acquire: () => {
          lockCalls.push("acquire");
          return new Promise((resolve) => answers.push(() => resolve("acquired")));
        },
        release: async () => {
          lockCalls.push("release");
        },
      },
    });
    void connector.start();
    let finish: () => void = () => undefined;
    const operation = connector.asIdentityOwner(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    await settle();
    expect(answers).toHaveLength(2);
    const paused = connector.pause();
    for (const answer of answers) answer();
    await paused;
    await settle();
    expect(lockCalls).toEqual(["acquire", "acquire"]);
    finish();
    await operation;
    expect(lockCalls).toEqual(["acquire", "acquire", "release"]);
    await connector.stop();
  });

  it("stays off an identity another local process holds, and takes it over when that one exits", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    let otherCopyRunning = true;
    let identityReads = 0;
    const lockCalls: string[] = [];
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        readState: async () => {
          identityReads += 1;
          return activeIdentity.readState();
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      processLock: {
        acquire: async () => {
          lockCalls.push("acquire");
          return otherCopyRunning ? "held" : "acquired";
        },
        release: async () => {
          lockCalls.push("release");
        },
      },
    });
    await connector.start();
    // Diagnosed locally: nothing was read, signed, or sent to the Hub.
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "connection_replaced",
      nextRetryAt: new Date(clock.value.now() + 33_000).toISOString(),
    });
    expect(identityReads).toBe(0);
    expect(sockets).toHaveLength(0);
    await expect(connector.leave()).rejects.toThrow("in use by another Ryco process");

    otherCopyRunning = false;
    await clock.advance(33_000);
    await settle();
    expect(identityReads).toBe(1);
    expect(sockets).toHaveLength(1);

    await connector.stop();
    expect(lockCalls.at(-1)).toBe("release");
  });

  it("keeps owner operations and deferred startup off an identity another process holds", async () => {
    const clock = scheduler();
    let otherCopyRunning = true;
    const calls: string[] = [];
    const lock = {
      acquire: async () => {
        calls.push("acquire");
        return otherCopyRunning ? ("held" as const) : ("acquired" as const);
      },
      release: async () => {
        calls.push("release");
      },
    };
    const activeIdentity = identity();
    const makeConnector = (config: HubConnectorConfig) =>
      new HubConnector({
        config,
        identity: {
          ...activeIdentity,
          completeStartup: async () => {
            calls.push("startup");
          },
          readState: async () => {
            calls.push("read");
            return activeIdentity.readState();
          },
        },
        transport: { open: () => new FakeSocket() },
        channels: { open: async () => Promise.reject(new Error("unused")) },
        enrollmentMetadata,
        livenessWatch: false,
        scheduler: clock.value,
        processLock: lock,
      });
    // The native claim, a local introduction, an E2EE owner command.
    const ownerOperation = async () => {
      calls.push("operation");
      return "done";
    };

    const connector = makeConnector(enabledConfig);
    await connector.start();
    expect(connector.status()).toMatchObject({ failure: "connection_replaced" });
    // A read no one authenticated (the direct-route proof) neither claims the
    // identity nor runs its startup work: it answers as if there were none.
    calls.length = 0;
    await expect(connector.ifIdentityOwner(ownerOperation)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await expect(connector.asIdentityOwner(ownerOperation)).rejects.toThrow(
      "in use by another Ryco process",
    );
    await expect(connector.enroll()).rejects.toThrow("in use by another Ryco process");
    expect(calls).not.toContain("startup");
    expect(calls).not.toContain("operation");
    expect(calls).not.toContain("read");

    // The other copy exited. The operation takes the identity over, and the
    // startup work deferred for it runs before anything uses it.
    otherCopyRunning = false;
    calls.length = 0;
    // Free now, but still not this process's: the read does not take it.
    await expect(connector.ifIdentityOwner(ownerOperation)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await expect(connector.asIdentityOwner(ownerOperation)).resolves.toBe("done");
    expect(calls.slice(0, 3)).toEqual(["acquire", "startup", "operation"]);
    // A running connector keeps the claim, and stops waiting out a copy that is
    // gone: it retries at once rather than when its lock check comes round.
    await settle();
    expect(calls).toEqual(["acquire", "startup", "operation", "startup", "read"]);
    expect(connector.status().failure).not.toBe("connection_replaced");
    // Once this process owns it, the read runs, with no lock or startup work of its own.
    calls.length = 0;
    await expect(connector.ifIdentityOwner(ownerOperation)).resolves.toBe("done");
    expect(calls).toEqual(["operation"]);
    await connector.stop();

    // A connector that is switched off hands an operation's claim straight back.
    calls.length = 0;
    const disabled = makeConnector(DEFAULT_HUB_CONNECTOR_CONFIG);
    await disabled.start();
    await expect(disabled.asIdentityOwner(ownerOperation)).resolves.toBe("done");
    expect(calls).toEqual(["acquire", "startup", "operation", "release"]);
    await disabled.stop();
  });

  it("asks the lock again after one it could not use, rather than keeping the identity for good", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    // Unreadable once; by the next check another process has taken it.
    const answers = ["unavailable", "held"] as const;
    let lockChecks = 0;
    const operations: string[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      processLock: {
        acquire: async () => answers[Math.min(lockChecks++, answers.length - 1)]!,
        release: async () => undefined,
      },
    });
    const starting = connector.start();
    await settle();
    // An unusable lock diagnoses nothing, so this attempt carries on without it.
    expect(sockets).toHaveLength(1);

    await expect(
      connector.asIdentityOwner(async () => {
        operations.push("owner operation");
      }),
    ).rejects.toThrow("in use by another Ryco process");
    expect(lockChecks).toBe(2);
    expect(operations).toEqual([]);
    await connector.stop();
    await starting;
  });

  it("does not let a local duplicate's lock checks stretch the gap before a Hub displacement", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    let lockChecks = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
      processLock: {
        // Held for the first three checks, then the other copy exits.
        acquire: async () => (++lockChecks <= 3 ? "held" : "acquired"),
        release: async () => undefined,
      },
    });
    await connector.start();
    for (const delayMs of [33_000, 60_000, 120_000]) {
      expect(connector.status()).toMatchObject({ failure: "connection_replaced" });
      await clock.advance(delayMs);
      await settle();
    }
    expect(sockets).toHaveLength(1);
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code: "connection_replaced",
        fatal: true,
      }),
    } as MessageEvent);
    await settle();
    // The Hub-side schedule starts at its own first step.
    expect(connector.status()).toMatchObject({
      degradedMode: "backing_off",
      failure: "connection_replaced",
      reconnectAttempt: 0,
      nextRetryAt: new Date(clock.value.now() + 337_500).toISOString(),
    });
    await connector.stop();
  });

  it("spaces out a connection the Hub displaced with a bare close", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    sockets[0]!.emit("open", {} as Event);
    sockets[0]!.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    sockets[0]!.emit("close", { code: 1012, reason: "connection_replaced" } as CloseEvent);
    await settle();
    // Not the one-second network retry that would displace the other copy right back.
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "connection_replaced",
      nextRetryAt: new Date(clock.value.now() + 337_500).toISOString(),
    });
    await clock.advance(60_000);
    await settle();
    expect(sockets).toHaveLength(1);
    await connector.stop();
  });

  it("lets two processes sharing an identity converge instead of swapping forever", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity(),
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const replaceLatest = async () => {
      const socket = sockets.at(-1)!;
      socket.emit("open", {} as Event);
      socket.emit("message", {
        data: encoded({
          type: "ready",
          protocolMajor: 1,
          protocolMinor: 2,
          limits: RELAY_INITIAL_LIMITS,
        }),
      } as MessageEvent);
      await settle();
      socket.emit("message", {
        data: encoded({
          type: "error",
          protocolMajor: 1,
          protocolMinor: 2,
          code: "connection_replaced",
          fatal: true,
        }),
      } as MessageEvent);
      await settle();
    };

    const starting = connector.start();
    await settle();
    await replaceLatest();
    await starting;
    // Three displacements an hour, each at least five minutes apart...
    for (const [delayMs, attempt] of [
      [337_500, 0],
      [600_000, 1],
      [787_500, 2],
    ] as const) {
      expect(connector.status()).toMatchObject({
        state: "degraded",
        degradedMode: "backing_off",
        failure: "connection_replaced",
        reconnectAttempt: attempt,
        nextRetryAt: new Date(clock.value.now() + delayMs).toISOString(),
      });
      connector.nudge();
      await settle();
      expect(sockets).toHaveLength(attempt + 1);
      await clock.advance(delayMs);
      await settle();
      expect(sockets).toHaveLength(attempt + 2);
      await replaceLatest();
    }
    // ...then this copy stops and leaves the other one connected.
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "connection_replaced",
    });
    expect(clock.timers.size).toBe(0);

    // An owner who stopped the other copy and pressed Retry gets a fresh budget.
    const resuming = connector.resume();
    await settle();
    expect(sockets).toHaveLength(5);
    await replaceLatest();
    await resuming;
    expect(connector.status()).toMatchObject({
      degradedMode: "backing_off",
      failure: "connection_replaced",
    });
    await connector.stop();
  });

  it("retries a rejected proof that may have outlived its challenge exactly once", async () => {
    const clock = scheduler();
    const sockets: FakeSocket[] = [];
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        createRelayAuthenticationFrame: async (...input) => {
          // A keychain prompt the owner took 25 seconds to answer.
          clock.skip(25_000);
          return activeIdentity.createRelayAuthenticationFrame(...input);
        },
      },
      transport: {
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
      },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const rejectLatest = () => {
      const socket = sockets.at(-1)!;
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
    };

    const starting = connector.start();
    await settle();
    rejectLatest();
    await starting;
    await settle();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "authentication_timeout",
    });

    await clock.advance(1_000);
    await settle();
    expect(sockets).toHaveLength(2);
    rejectLatest();
    await settle();
    // The second is taken at its word — but on the refused-proof schedule, a
    // quarter of an hour away, not the one-second network backoff.
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "backing_off",
      failure: "authentication_failed",
      nextRetryAt: new Date(clock.value.now() + 1_012_500).toISOString(),
    });

    // An owner who answered the prompt and pressed Retry gets the free retry
    // back, rather than going straight to the quarter-hour schedule.
    const resuming = connector.resume();
    await settle();
    expect(sockets).toHaveLength(3);
    rejectLatest();
    await resuming;
    await settle();
    expect(connector.status()).toMatchObject({
      degradedMode: "backing_off",
      failure: "authentication_timeout",
    });
    await connector.stop();
  });

  it("revalidates identity origin before an operator-triggered resume", async () => {
    const clock = scheduler();
    const socket = new FakeSocket();
    let changedOrigin = false;
    const activeIdentity = identity();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: {
        ...activeIdentity,
        readState: async () => {
          const state = await activeIdentity.readState();
          return changedOrigin && state.activeNode !== null
            ? {
                ...state,
                activeNode: { ...state.activeNode, hubOrigin: "https://other.example" },
              }
            : state;
        },
      },
      transport: { open: () => socket },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    socket.emit("close", {} as CloseEvent);
    await settle();

    changedOrigin = true;
    await connector.resume();
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "identity_origin_mismatch",
    });
    expect(clock.timers.size).toBe(0);
    await connector.stop();
  });

  it("starts enrollment, polls approval, and authenticates without exposing polling material", async () => {
    const clock = scheduler();
    const socket = new FakeSocket();
    let pending = false;
    let polls = 0;
    let proposedLabel = "";
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: pending
            ? {
                hubOrigin: "https://relay.example",
                keySecretName: "node-key.fixture",
                pollingSecretName: "enrollment-poll.fixture",
                label: proposedLabel,
                deviceCode: "ABCD-EFGH",
                createdAt: 1,
                expiresAt: 2_000_000,
                pollIntervalMs: 1_000,
                cleanupRequested: false,
              }
            : null,
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        startEnrollment: async (_origin, metadata) => {
          proposedLabel = metadata.label;
          pending = true;
          return {
            deviceCode: "ABCD-EFGH",
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            environmentId: `env_${"E".repeat(22)}`,
            publicKey: {
              algorithm: "ed25519",
              publicKey: new Uint8Array(32),
              fingerprint: new Uint8Array(32),
            },
          };
        },
        pollEnrollment: async () => {
          polls += 1;
          if (polls === 1) return { status: "pending", retryAfterMs: 1_000 };
          return {
            status: "approved",
            nodeId: `node_${"N".repeat(22)}`,
            environmentId: `env_${"E".repeat(22)}`,
            activeKeyId: `nkey_${"K".repeat(22)}`,
            enrolledAt: 1,
          };
        },
      }),
      transport: { open: () => socket },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    const started = await connector.enroll();
    expect(started).toMatchObject({
      deviceCode: "ABCD-EFGH",
      fingerprint: `SHA256:${"A".repeat(43)}`,
      label: proposedLabel,
      pollIntervalMs: 1_000,
      status: { state: "awaiting_approval" },
    });
    expect(proposedLabel).toMatch(/^Test node · [0-9A-HJKMNP-TV-Z]{4}$/);
    // Canary: the enroll response carries exactly the fields an approver
    // compares, and nothing else. Widening this set is a deliberate act — it
    // must stay in step with the approval screen, and it must never grow to
    // include the polling secret, the public key, or the Hub origin.
    expect(Object.keys(started).toSorted()).toEqual([
      "algorithm",
      "clientVersion",
      "deviceCode",
      "expiresAt",
      "fingerprint",
      "label",
      "platformArch",
      "platformOs",
      "pollIntervalMs",
      "status",
    ]);

    await clock.advance(1_000);
    expect(connector.status().state).toBe("awaiting_approval");
    await clock.advance(1_000);
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await settle();
    expect(connector.status().state).toBe("online");
    await connector.stop();
  });

  it("fails enrollment closed when the generated fingerprint is malformed", async () => {
    const clock = scheduler();
    let cancellations = 0;
    let polls = 0;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: null,
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        startEnrollment: async () => ({
          deviceCode: "ABCD-EFGH",
          expiresAt: 2_000_000,
          pollIntervalMs: 1_000,
          environmentId: `env_${"E".repeat(22)}`,
          publicKey: {
            algorithm: "ed25519",
            publicKey: new Uint8Array(32),
            fingerprint: new Uint8Array(31),
          },
        }),
        pollEnrollment: async () => {
          polls += 1;
          return { status: "pending", retryAfterMs: 1_000 };
        },
        cancelEnrollment: async () => {
          cancellations += 1;
        },
      }),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    await expect(connector.enroll()).rejects.toThrow("Hub enrollment could not be started.");
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "enrollment_unavailable",
    });
    expect(clock.timers.size).toBe(0);
    await clock.advance(1_000);
    expect(cancellations).toBe(1);
    expect(polls).toBe(0);
    await connector.stop();
  });

  it("uses the configured node name as the exact enrollment proposal", async () => {
    let proposedLabel = "";
    const connector = new HubConnector({
      config: { ...enabledConfig, nodeName: "Configured node" },
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: null,
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        startEnrollment: async (_origin, metadata) => {
          proposedLabel = metadata.label;
          return {
            deviceCode: "ABCD-EFGH",
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            environmentId: `env_${"E".repeat(22)}`,
            publicKey: {
              algorithm: "ed25519",
              publicKey: new Uint8Array(32),
              fingerprint: new Uint8Array(32),
            },
          };
        },
      }),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
    });

    await connector.start();
    expect((await connector.enroll()).label).toBe("Configured node");
    expect(proposedLabel).toBe("Configured node");
    await connector.stop();
  });

  it("resumes pending enrollment after restart and cancels without leaving a poll timer", async () => {
    const clock = scheduler();
    let cancelled = 0;
    let polls = 0;
    const pendingState = {
      version: 1 as const,
      revision: 1,
      environmentId: `env_${"E".repeat(22)}`,
      protectedStoreBackend: "os" as const,
      pendingEnrollment: {
        hubOrigin: "https://relay.example",
        keySecretName: "node-key.fixture",
        pollingSecretName: "enrollment-poll.fixture",
        label: "Persisted proposal",
        deviceCode: "ABCD-EFGH",
        createdAt: 1,
        expiresAt: 2_000_000,
        pollIntervalMs: 1_000,
        cleanupRequested: false,
      },
      activeNode: null,
      stagedRotation: null,
      pendingTeardown: null,
    };
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => pendingState,
        readPendingEnrollment: async () => ({
          deviceCode: "ABCD-EFGH",
          label: "Persisted proposal",
          fingerprint: new Uint8Array(32),
          algorithm: "ed25519",
          expiresAt: 2_000_000,
          pollIntervalMs: 1_000,
        }),
        pollEnrollment: async () => {
          polls += 1;
          return { status: "pending", retryAfterMs: 1_000 };
        },
        cancelEnrollment: async () => {
          cancelled += 1;
        },
      }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    expect(connector.status().state).toBe("awaiting_approval");
    expect(await connector.readEnrollment()).toMatchObject({
      deviceCode: "ABCD-EFGH",
      label: "Persisted proposal",
    });
    await clock.advance(0);
    expect(polls).toBe(1);
    await connector.cancelEnrollment();
    expect(cancelled).toBe(1);
    expect(connector.status().state).toBe("enrolling");
    expect(clock.timers.size).toBe(0);
    await connector.stop();
  });

  it("uses the pre-feature machine label for a legacy pending ceremony", async () => {
    const connector = new HubConnector({
      config: { ...enabledConfig, nodeName: "New configured name" },
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: {
            hubOrigin: "https://relay.example",
            keySecretName: "node-key.fixture",
            pollingSecretName: "enrollment-poll.fixture",
            label: null,
            deviceCode: "ABCD-EFGH",
            createdAt: 1,
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            cleanupRequested: false,
          },
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        readPendingEnrollment: async () => ({
          deviceCode: "ABCD-EFGH",
          label: null,
          fingerprint: new Uint8Array(32),
          algorithm: "ed25519",
          expiresAt: 2_000_000,
          pollIntervalMs: 1_000,
        }),
      }),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
    });

    await connector.start();
    expect(await connector.readEnrollment()).toMatchObject({ label: "Test node" });
    await connector.stop();
  });

  it("fails closed when local enrollment cancellation cannot erase custody", async () => {
    const clock = scheduler();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: {
            hubOrigin: "https://relay.example",
            keySecretName: "node-key.fixture",
            pollingSecretName: "enrollment-poll.fixture",
            label: "Persisted proposal",
            deviceCode: "ABCD-EFGH",
            createdAt: 1,
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            cleanupRequested: false,
          },
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        cancelEnrollment: async () => Promise.reject(new Error("custody unavailable")),
      }),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    await expect(connector.cancelEnrollment()).rejects.toThrow(
      "Hub enrollment could not be cancelled.",
    );
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "enrollment_unavailable",
    });
    expect(clock.timers.size).toBe(0);
    await connector.stop();
  });

  it("stops polling and requires operator action after enrollment denial or expiry", async () => {
    const clock = scheduler();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: {
            hubOrigin: "https://relay.example",
            keySecretName: "node-key.fixture",
            pollingSecretName: "enrollment-poll.fixture",
            label: "Persisted proposal",
            deviceCode: "ABCD-EFGH",
            createdAt: 1,
            expiresAt: 2_000_000,
            pollIntervalMs: 1_000,
            cleanupRequested: false,
          },
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        pollEnrollment: async () => ({ status: "unavailable", reason: "rejected" }),
      }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    await connector.start();
    await clock.advance(0);
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "enrollment_unavailable",
    });
    expect(clock.timers.size).toBe(0);
    await connector.stop();
  });

  it("ignores an enrollment start that completes after shutdown", async () => {
    let finishEnrollment:
      | ((result: Awaited<ReturnType<HubIdentityRuntimeShape["startEnrollment"]>>) => void)
      | undefined;
    const pendingStart = new Promise<
      Awaited<ReturnType<HubIdentityRuntimeShape["startEnrollment"]>>
    >((resolve) => {
      finishEnrollment = resolve;
    });
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 1,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: null,
          activeNode: null,
          stagedRotation: null,
          pendingTeardown: null,
        }),
        startEnrollment: async () => pendingStart,
      }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    await connector.start();
    const enrolling = connector.enroll();
    await settle();
    await connector.stop();
    finishEnrollment?.({
      deviceCode: "ABCD-EFGH",
      expiresAt: 2_000_000,
      pollIntervalMs: 1_000,
      environmentId: `env_${"E".repeat(22)}`,
      publicKey: {
        algorithm: "ed25519",
        publicKey: new Uint8Array(32),
        fingerprint: new Uint8Array(32),
      },
    });
    await expect(enrolling).rejects.toThrow("superseded");
    expect(connector.status().state).toBe("disabled");
  });
  it("closes the relay socket before erasing custody, and stays enrollable after", async () => {
    const clock = scheduler();
    const socket = new FakeSocket();
    const order: string[] = [];
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        leave: async () => {
          order.push("custody-erased");
        },
      }),
      transport: { open: () => socket },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const socketClose = socket.close.bind(socket);
    socket.close = () => {
      order.push("socket-closed");
      socketClose();
    };

    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    expect(connector.status().state).toBe("online");

    const status = await connector.leave();

    // An authenticated relay session is never revalidated against identity
    // state, so deleting the key does not close it. The socket must be gone
    // before custody is mutated, or the connector would keep serving relayed RPC
    // under an identity that no longer exists.
    expect(socket.closeCalls).toBe(1);
    expect(order).toEqual(["socket-closed", "custody-erased"]);
    expect([...socket.listeners.values()].every((set) => set.size === 0)).toBe(true);
    expect(clock.timers.size).toBe(0);

    // Leave must not latch `#stopping` the way `stop()` does, or the node could
    // never enroll again without a relaunch.
    expect(status.state).toBe("enrolling");
  });

  it("reports a bounded failure and does not claim success when custody erase fails", async () => {
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        leave: async () => {
          throw new Error("keychain locked: /Users/someone/Library/Keychains");
        },
      }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: scheduler().value,
    });

    await expect(connector.leave()).rejects.toThrow("Hub identity could not be erased.");
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "identity_unavailable",
    });
    // The bounded message must not carry the underlying filesystem detail.
    await expect(connector.leave()).rejects.not.toThrow("Keychains");
  });

  it("reports a failed erase from a revoked connector as an identity failure", async () => {
    const clock = scheduler();
    const socket = new FakeSocket();
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        leave: async () => {
          throw new Error("keychain locked");
        },
      }),
      transport: { open: () => socket },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
      scheduler: clock.value,
    });
    const starting = connector.start();
    await settle();
    socket.emit("open", {} as Event);
    socket.emit("message", {
      data: encoded({
        type: "ready",
        protocolMajor: 1,
        protocolMinor: 2,
        limits: RELAY_INITIAL_LIMITS,
      }),
    } as MessageEvent);
    await starting;
    socket.emit("message", {
      data: encoded({
        type: "error",
        protocolMajor: 1,
        protocolMinor: 2,
        code: "revoked",
        fatal: true,
      }),
    } as MessageEvent);
    await settle();
    expect(connector.status().state).toBe("revoked");

    await expect(connector.leave()).rejects.toThrow("Hub identity could not be erased.");
    expect(connector.status()).toMatchObject({
      state: "degraded",
      degradedMode: "operator_action_required",
      failure: "identity_unavailable",
    });
    await connector.stop();
  });

  it("leaves a disabled connector disabled rather than claiming it is enrolling", async () => {
    const connector = new HubConnector({
      config: DEFAULT_HUB_CONNECTOR_CONFIG,
      identity: identity(),
      transport: {
        open: () => {
          throw new Error("unused");
        },
      },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });
    await connector.start();
    const status = await connector.leave();
    expect(status.state).toBe("disabled");
  });

  it("does not report a half-erased identity as enrolled", async () => {
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({
        readState: async () => ({
          version: 1,
          revision: 9,
          environmentId: `env_${"E".repeat(22)}`,
          protectedStoreBackend: "os" as const,
          pendingEnrollment: null,
          // A leave that committed its marker and deleted the secrets, then
          // crashed before clearing state. The keys are gone.
          activeNode: {
            hubOrigin: "https://relay.example",
            nodeId: `node_${"N".repeat(22)}`,
            activeKeyId: `nkey_${"K".repeat(22)}`,
            activeKeySecretName: "node-key.gone",
            cleanupPollingSecretName: null,
            enrolledAt: 1,
          },
          stagedRotation: null,
          pendingTeardown: { secretNames: ["node-key.gone"], requestedAt: 1 },
        }),
      }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });

    expect(await connector.identitySummary()).toEqual({ enrolled: "none" });
  });

  it("reports only the canonical active fingerprint for local recovery", async () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({ readActiveFingerprint: async () => fingerprint }),
      transport: { open: () => new FakeSocket() },
      channels: {
        open: async () => {
          throw new Error("unused");
        },
      },
      enrollmentMetadata,
      livenessWatch: false,
    });

    expect(await connector.identitySummary()).toEqual({ enrolled: "active", fingerprint });
    expect(JSON.stringify(await connector.identitySummary())).not.toContain("publicKey");
    expect(JSON.stringify(await connector.identitySummary())).not.toContain("secretName");
  });

  it("reports enrollment without opening key custody when the fingerprint is not wanted", async () => {
    // Desktop probes reachability every minute; the fingerprint is derived from
    // the private key, which that probe must not load.
    const readActiveFingerprint = vi.fn(async () => `SHA256:${"A".repeat(43)}`);
    const connector = new HubConnector({
      config: enabledConfig,
      identity: identity({ readActiveFingerprint }),
      transport: { open: () => new FakeSocket() },
      channels: { open: async () => Promise.reject(new Error("unused")) },
      enrollmentMetadata,
      livenessWatch: false,
    });

    expect(await connector.identitySummary({ fingerprint: false })).toEqual({ enrolled: "active" });
    expect(readActiveFingerprint).not.toHaveBeenCalled();
  });
});
