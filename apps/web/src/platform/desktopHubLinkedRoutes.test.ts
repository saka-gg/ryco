import { EnvironmentId, type DesktopWorkspaceTransportEvent } from "@ryco/contracts";
import { encodeDirectRouteIdentityTranscript } from "@ryco/shared/directRouteIdentity";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({
  descriptors: new Map<string, string>(),
  /** The private key each address signs identity challenges with; none: it can't. */
  signers: new Map<string, CryptoKey>(),
  proofAnswers: [] as Array<"unreachable">,
  proofs: [] as string[],
  descriptorReads: 0,
  wsUrl: vi.fn(),
  authError: class AuthError extends Error {},
}));
const catalog = vi.hoisted(() => ({
  linked: [] as Array<Record<string, unknown>>,
  bearers: new Map<string, string>(),
  removed: [] as string[],
}));

vi.mock("../environments/remote/api", () => ({
  fetchRemoteEnvironmentDescriptor: async ({ httpBaseUrl }: { httpBaseUrl: string }) => {
    remote.descriptorReads += 1;
    const environmentId = remote.descriptors.get(httpBaseUrl);
    if (environmentId === undefined) throw new Error("unreachable");
    return { environmentId };
  },
  resolveRemoteWebSocketConnectionUrl: remote.wsUrl,
  isRemoteEnvironmentAuthHttpError: (error: unknown) => error instanceof remote.authError,
}));
const workspace = vi.hoisted(() => ({
  machines: [] as Array<{ environmentId: string; online: boolean; offHub?: true }>,
  listeners: new Set<() => void>(),
}));
vi.mock("./desktopWorkspace", () => ({
  readDesktopWorkspaceState: () => ({ machines: workspace.machines }),
  subscribeDesktopWorkspaceState: (listener: () => void) => {
    workspace.listeners.add(listener);
    return () => workspace.listeners.delete(listener);
  },
}));
vi.mock("./directRouteIdentityRequest", () => ({
  requestWebDirectRouteIdentityProof: async ({
    httpBaseUrl,
    challenge,
    origin,
  }: {
    httpBaseUrl: string;
    challenge: string;
    origin: string;
  }) => {
    remote.proofs.push(httpBaseUrl);
    if (remote.proofAnswers.shift() === "unreachable") return { kind: "unreachable" };
    const signer = remote.signers.get(httpBaseUrl);
    if (signer === undefined) return { kind: "refused" };
    const environmentId = remote.descriptors.get(httpBaseUrl) ?? "";
    const transcript = encodeDirectRouteIdentityTranscript({
      environmentId,
      origin,
      challenge: Uint8Array.from(Buffer.from(challenge, "base64url")),
    });
    const signature = await crypto.subtle.sign("Ed25519", signer, Uint8Array.from(transcript));
    return { kind: "signed", signature: Buffer.from(signature).toString("base64url") };
  },
}));
vi.mock("../environments/runtime/catalog", () => ({
  listLinkedDirectRecords: () => catalog.linked,
  readSavedEnvironmentBearerToken: async (environmentId: string) =>
    catalog.bearers.get(environmentId) ?? null,
  removeSavedEnvironmentBearerToken: async (environmentId: string) => {
    catalog.bearers.delete(environmentId);
  },
  useSavedEnvironmentRegistryStore: {
    getState: () => ({
      remove: (environmentId: string) => {
        catalog.removed.push(environmentId);
        catalog.linked = catalog.linked.filter((record) => record.environmentId !== environmentId);
      },
    }),
  },
}));

/** What main was told to accept, before each of its answers. */
const main = vi.hoisted(() => {
  const told: Array<ReadonlyArray<{ address: string; certificateSha256: string }>> = [];
  /** Sockets open at once, unless the address is one that refuses them. */
  const refusing = new Set<string>();
  const opened: EventTarget[] = [];
  class FakeWebSocket extends EventTarget {
    readyState = 0;
    constructor(readonly url: string) {
      super();
      opened.push(this);
      queueMicrotask(() => {
        const refused = refusing.has(new URL(url).host);
        this.readyState = refused ? 3 : 1;
        this.dispatchEvent(new Event(refused ? "close" : "open"));
      });
    }
    close() {
      this.readyState = 3;
    }
  }
  Object.assign(globalThis, { WebSocket: FakeWebSocket });
  // The route module asks once, when it loads, whether this desktop build can pin.
  Object.assign(globalThis, {
    window: {
      desktopBridge: {
        setLocalNetworkCertificates: async (certificates: (typeof told)[number]) => {
          told.push(certificates);
          return true;
        },
      },
    },
  });
  return { told, refusing, opened };
});

import { RELAY_ROUTE, environmentRouteKey } from "@ryco/client-runtime/connection";
import { useNodeRoutesStore } from "@ryco/client-runtime/state/nodeRoutes";
import { DEFAULT_CLIENT_SETTINGS } from "@ryco/contracts/settings";

import { replaceClientSettingsSnapshot } from "../hooks/clientSettingsStore";
import { createRouteWalk } from "./desktopWorkspaceRoutes";
import { DIRECT_SILENCE_MS, type DesktopWorkspaceLiveRoute } from "./desktopWorkspaceSocket";

import {
  subscribeDesktopHubPresence,
  createDesktopHubLinkedRoutes,
  keepDesktopHubRouteUpgraded,
  requestDesktopHubRouteCheck,
  forgetDesktopHubLinkedDirectAccess,
} from "./desktopHubLinkedRoutes";

const HUB = EnvironmentId.make("env_hub");
const DIRECT = "env-direct";

const keyPair = () =>
  crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
let nodeKey: CryptoKeyPair;
let impostorKey: CryptoKeyPair;
let NODE_KEY = "";

beforeAll(async () => {
  nodeKey = await keyPair();
  impostorKey = await keyPair();
  NODE_KEY = Buffer.from(await crypto.subtle.exportKey("raw", nodeKey.publicKey)).toString(
    "base64url",
  );
});

/** The machine answers at `httpBaseUrl`: its descriptor and its identity key. */
function machineAt(httpBaseUrl: string) {
  remote.descriptors.set(httpBaseUrl, DIRECT);
  remote.signers.set(httpBaseUrl, nodeKey.privateKey);
}

function linked(httpBaseUrl: string, overrides: Record<string, unknown> = {}) {
  return {
    environmentId: DIRECT,
    label: "Studio",
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/u, "ws"),
    createdAt: "2026-10-20T00:00:00.000Z",
    lastConnectedAt: null,
    hubLink: {
      hubEnvironmentId: HUB,
      linkedAt: new Date(Date.now() - 60_000).toISOString(),
      nodeIdentityPublicKey: NODE_KEY,
    },
    ...overrides,
  };
}

const signal = () => new AbortController().signal;
const live = (
  routeKey: string,
  overrides: Partial<DesktopWorkspaceLiveRoute> = {},
): DesktopWorkspaceLiveRoute => ({ routeKey, connectedAt: 1, roundTripMs: null, ...overrides });

beforeEach(() => {
  remote.descriptors.clear();
  remote.signers.clear();
  remote.proofAnswers = [];
  remote.proofs = [];
  remote.descriptorReads = 0;
  remote.wsUrl.mockReset();
  remote.wsUrl.mockImplementation(
    async ({ wsBaseUrl, bearerToken }: { wsBaseUrl: string; bearerToken: string }) =>
      `${wsBaseUrl}/anything?wsToken=${bearerToken}-token`,
  );
  catalog.linked = [];
  catalog.removed = [];
  catalog.bearers = new Map([[DIRECT, "linked-bearer"]]);
  replaceClientSettingsSnapshot(DEFAULT_CLIENT_SETTINGS);
});

afterEach(() => {
  requestDesktopHubRouteCheck(HUB);
});

describe("Desktop's routes to a Hub machine", () => {
  it("hears when the Hub sees the machine come back, also one that only lost the Hub", () => {
    const say = (machine: { online: boolean; offHub?: true }) => {
      workspace.machines = [{ environmentId: HUB, ...machine }];
      for (const listener of workspace.listeners) listener();
    };
    const back = vi.fn();
    say({ online: true });
    const stop = subscribeDesktopHubPresence(HUB, back);
    say({ online: true });
    say({ online: false });
    expect(back).not.toHaveBeenCalled();
    say({ online: true, offHub: true });
    expect(back).not.toHaveBeenCalled();
    say({ online: true });
    expect(back).toHaveBeenCalledOnce();
    stop();
    say({ online: false });
    say({ online: true });
    expect(back).toHaveBeenCalledOnce();
    workspace.machines = [];
  });

  it("takes the best linked address that answers as the machine, with the linked bearer", async () => {
    catalog.linked = [linked("http://100.64.1.20:3773"), linked("https://studio.tail1.ts.net")];
    machineAt("http://100.64.1.20:3773");
    machineAt("https://studio.tail1.ts.net");

    const route = await createDesktopHubLinkedRoutes(HUB).resolve(signal());

    expect(route).toMatchObject({
      routeKey: "https://studio.tail1.ts.net",
      url: "wss://studio.tail1.ts.net/ws?wsToken=linked-bearer-token",
    });
    expect(remote.wsUrl).toHaveBeenCalledWith(
      expect.objectContaining({ bearerToken: "linked-bearer" }),
    );
  });

  it("sends no credential to an address that answers as another machine, and falls back to the relay", async () => {
    catalog.linked = [linked("http://100.64.1.20:3773")];
    remote.descriptors.set("http://100.64.1.20:3773", "env-someone-else");

    expect(await createDesktopHubLinkedRoutes(HUB).resolve(signal())).toBeNull();
    expect(remote.wsUrl).not.toHaveBeenCalled();
  });

  it("uses no link that names another Hub machine or is due for renewal", async () => {
    catalog.linked = [
      linked("http://100.64.1.20:3773", {
        hubLink: {
          hubEnvironmentId: "env_other",
          linkedAt: new Date().toISOString(),
          nodeIdentityPublicKey: NODE_KEY,
        },
      }),
      linked("http://100.64.1.21:3773", {
        hubLink: {
          hubEnvironmentId: HUB,
          linkedAt: "2026-01-01T00:00:00.000Z",
          nodeIdentityPublicKey: NODE_KEY,
        },
      }),
    ];
    machineAt("http://100.64.1.20:3773");
    machineAt("http://100.64.1.21:3773");

    expect(await createDesktopHubLinkedRoutes(HUB).resolve(signal())).toBeNull();
  });

  it("holds back an address whose bearer the machine refused until the link changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      catalog.linked = [linked("http://100.64.1.20:3773")];
      machineAt("http://100.64.1.20:3773");
      remote.wsUrl.mockRejectedValueOnce(new remote.authError("401"));
      const onRefused = vi.fn();
      const routes = createDesktopHubLinkedRoutes(HUB, { onRefused });

      expect(await routes.resolve(signal())).toBeNull();
      expect(onRefused).toHaveBeenCalledTimes(1);
      // Not on a timer: hours later it is still held, so a healthy relay
      // connection is never dropped for the same refusal.
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000);
      catalog.linked = [
        linked("http://100.64.1.20:3773", {
          hubLink: {
            hubEnvironmentId: HUB,
            linkedAt: new Date(Date.now() - 60_000).toISOString(),
            nodeIdentityPublicKey: NODE_KEY,
          },
        }),
      ];
      expect(await routes.resolve(signal())).toBeNull();
      expect(remote.wsUrl).toHaveBeenCalledTimes(1);

      // Relinked (renewed over the relay): the address is tried again.
      requestDesktopHubRouteCheck(HUB);
      expect(await routes.resolve(signal())).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never sends the bearer to a plain LAN address, even one that answers as the machine", async () => {
    catalog.linked = [linked("http://192.168.1.20:3773")];
    machineAt("http://192.168.1.20:3773");

    expect(await createDesktopHubLinkedRoutes(HUB).resolve(signal())).toBeNull();
    expect(remote.wsUrl).not.toHaveBeenCalled();
  });

  it("sends no bearer to an address that copies the machine's descriptor but lacks its key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      catalog.linked = [linked("https://studio.tail1.ts.net")];
      remote.descriptors.set("https://studio.tail1.ts.net", DIRECT);
      remote.signers.set("https://studio.tail1.ts.net", impostorKey.privateKey);
      const onRefused = vi.fn();
      const routes = createDesktopHubLinkedRoutes(HUB, { onRefused });

      expect(await routes.resolve(signal())).toBeNull();
      expect(remote.wsUrl).not.toHaveBeenCalled();
      // Renewed over the relay, which names the key the machine holds now.
      expect(onRefused).toHaveBeenCalledTimes(1);
      // Held like a refused bearer until the link changes, never on a timer.
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000);
      catalog.linked = [linked("https://studio.tail1.ts.net")];
      expect(await routes.resolve(signal())).toBeNull();
      expect(remote.proofs).toHaveLength(1);

      // The real machine answers again after the link was renewed.
      requestDesktopHubRouteCheck(HUB);
      machineAt("https://studio.tail1.ts.net");
      expect(await routes.resolve(signal())).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips an address that did not answer the challenge this time, without holding it", async () => {
    catalog.linked = [linked("https://studio.tail1.ts.net")];
    machineAt("https://studio.tail1.ts.net");
    remote.proofAnswers = ["unreachable"];
    const onRefused = vi.fn();
    const routes = createDesktopHubLinkedRoutes(HUB, { onRefused });

    expect(await routes.resolve(signal())).toBeNull();
    expect(remote.wsUrl).not.toHaveBeenCalled();
    expect(onRefused).not.toHaveBeenCalled();
    expect(await routes.resolve(signal())).not.toBeNull();
  });

  it("uses no link saved before the identity proof, which names no key", async () => {
    catalog.linked = [
      linked("https://studio.tail1.ts.net", {
        hubLink: { hubEnvironmentId: HUB, linkedAt: new Date(Date.now() - 60_000).toISOString() },
      }),
    ];
    machineAt("https://studio.tail1.ts.net");

    expect(await createDesktopHubLinkedRoutes(HUB).resolve(signal())).toBeNull();
    expect(remote.proofs).toEqual([]);
    expect(remote.wsUrl).not.toHaveBeenCalled();
  });

  it("forgets a machine's links and their bearers on Remove direct access, or all on sign-out", async () => {
    catalog.linked = [
      linked("http://100.64.1.20:3773"),
      linked("http://100.64.1.30:3773", {
        environmentId: "env-other-direct",
        hubLink: { hubEnvironmentId: "env_other_hub", linkedAt: new Date().toISOString() },
      }),
    ];
    catalog.bearers.set("env-other-direct", "other-bearer");

    await forgetDesktopHubLinkedDirectAccess(HUB);
    expect(catalog.removed).toEqual([DIRECT]);
    expect(catalog.bearers.has(DIRECT)).toBe(false);
    expect(catalog.bearers.get("env-other-direct")).toBe("other-bearer");

    await forgetDesktopHubLinkedDirectAccess();
    expect(catalog.removed).toEqual([DIRECT, "env-other-direct"]);
    expect(catalog.bearers.size).toBe(0);
  });

  it("withdraws removed direct access independently of optional upgrade eligibility", async () => {
    catalog.linked = [linked("http://100.64.1.20:3773")];
    const reconnect = vi.fn();
    const withdrawDirectAccess = vi.fn(() => {
      expect(catalog.linked).toEqual([]);
      return true;
    });
    const { stop } = keepDesktopHubRouteUpgraded({
      hubEnvironmentId: HUB,
      readActiveRouteKey: () => "http://100.64.1.20:3773",
      readLive: () => live("http://100.64.1.20:3773"),
      mayUpgrade: () => false,
      routesChanged: vi.fn(),
      withdrawDirectAccess,
      upgrade: vi.fn(),
      reconnect,
    });
    try {
      requestDesktopHubRouteCheck(HUB);
      expect(reconnect).not.toHaveBeenCalled();
      await forgetDesktopHubLinkedDirectAccess(HUB);
      expect(withdrawDirectAccess).toHaveBeenCalledOnce();
      expect(reconnect).toHaveBeenCalledOnce();
      expect(catalog.bearers.has(DIRECT)).toBe(false);
      expect(remote.descriptorReads).toBe(0);
    } finally {
      stop();
    }
  });

  it("checks for a better route each minute only while the window is shown", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const document = {
      visibilityState: "hidden",
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: () => undefined,
    };
    vi.stubGlobal("document", document);
    // On the relay, with a linked address that does not answer (a home LAN while away).
    catalog.linked = [linked("http://100.64.1.20:3773")];
    const onRelay = vi.fn();
    const { stop } = keepDesktopHubRouteUpgraded({
      hubEnvironmentId: HUB,
      readActiveRouteKey: () => environmentRouteKey(RELAY_ROUTE),
      readLive: () => live(environmentRouteKey(RELAY_ROUTE)),
      mayUpgrade: () => true,
      routesChanged: vi.fn(),
      withdrawDirectAccess: () => false,
      upgrade: vi.fn(),
      reconnect: vi.fn(),
      onRelay,
    });
    try {
      // Connected over the relay just now: the link is brought up to date at once.
      expect(onRelay.mock.calls).toEqual([[{ fresh: true }]]);
      onRelay.mockClear();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      // Hidden: no probe for ten minutes (ten before), while the link's renewal still rides on
      // each minute.
      expect(remote.descriptorReads).toBe(0);
      expect(onRelay).toHaveBeenCalledTimes(10);

      // Shown again: it checks at once, then each minute.
      document.visibilityState = "visible";
      listeners.get("visibilitychange")?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(remote.descriptorReads).toBe(1);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(remote.descriptorReads).toBe(3);
    } finally {
      stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  describe("on the local network", () => {
    const LAN = "https://192.168.1.20:3783";
    const TAILNET = "http://100.64.1.20:3773";
    const certificateSha256 = "c".repeat(43);
    const machine = () => {
      const record = linked(TAILNET);
      return {
        ...record,
        hubLink: {
          ...record.hubLink,
          addresses: [
            { httpBaseUrl: TAILNET, wsBaseUrl: "ws://100.64.1.20:3773" },
            { httpBaseUrl: LAN, wsBaseUrl: "wss://192.168.1.20:3783", certificateSha256 },
          ],
        },
      };
    };

    it("goes there first, once main accepts the machine's certificate and no other", async () => {
      catalog.linked = [machine()];
      machineAt(LAN);
      machineAt(TAILNET);
      await expect(createDesktopHubLinkedRoutes(HUB).resolve(signal())).resolves.toMatchObject({
        routeKey: LAN,
        url: "wss://192.168.1.20:3783/ws?wsToken=linked-bearer-token",
      });
      expect(main.told.at(-1)).toEqual([{ address: "192.168.1.20", certificateSha256 }]);

      // Direct connections are turned off: main is told to accept it no longer.
      await forgetDesktopHubLinkedDirectAccess(HUB);
      await vi.waitFor(() => expect(main.told.at(-1)).toEqual([]));
    });

    it("takes the next way when an address answers and then refuses the socket", async () => {
      catalog.linked = [machine()];
      machineAt(LAN);
      machineAt(TAILNET);
      main.refusing.add("192.168.1.20:3783");
      try {
        const routes = createDesktopHubLinkedRoutes(HUB);
        await expect(routes.resolve(signal())).resolves.toMatchObject({ routeKey: TAILNET });
        // Left alone for a while: the next attempt does not ask it again.
        remote.proofs = [];
        await expect(routes.resolve(signal())).resolves.toMatchObject({ routeKey: TAILNET });
        expect(remote.proofs).toEqual([TAILNET]);
      } finally {
        main.refusing.clear();
      }
    });

    it("follows the person's order for every machine, and for this one", async () => {
      catalog.linked = [machine()];
      machineAt(LAN);
      machineAt(TAILNET);
      const taken = async () =>
        (await createDesktopHubLinkedRoutes(HUB).resolve(signal()))?.routeKey ?? "relay";
      const order = (settings: object) =>
        replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...settings });
      order({ nodeRouteOrder: ["tailscale"] });
      expect(await taken()).toBe(TAILNET);
      order({ nodeRouteOrder: ["hub"] });
      expect(await taken()).toBe("relay");
      order({ nodeRouteOrder: ["hub"], nodeRouteOrderByEnvironment: { [HUB]: ["lan"] } });
      expect(await taken()).toBe(LAN);
    });

    describe("a connection whose ways are reordered", () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      /** The machine's connection, with a transport that answers a second reconnect with the first. */
      async function connect() {
        catalog.linked = [machine()];
        machineAt(LAN);
        machineAt(TAILNET);
        let transports = 0;
        let emit: (event: DesktopWorkspaceTransportEvent) => void = () => undefined;
        let hold: Promise<void> = Promise.resolve();
        let underWay: Promise<void> | null = null;
        let relayAnswers = true;
        let relayRefuses = false;
        const closed: string[] = [];
        const reportDirect = vi.fn(async (_report: { readonly direct: boolean }) => undefined);
        const bridge = {
          reportDesktopWorkspaceDirectRoute: reportDirect,
          prepareDesktopWorkspaceTransport: async () => ({ transportId: String(++transports) }),
          activateDesktopWorkspaceTransport: async (transportId: string) => {
            if (relayRefuses) {
              const refusal = { code: 4401, reason: "Relay unavailable", retryable: false };
              emit({ type: "close", transportId, ...refusal });
            } else if (relayAnswers) emit({ type: "open", transportId });
            return { ok: true } as const;
          },
          sendDesktopWorkspaceTransport: () => undefined,
          closeDesktopWorkspaceTransport: (transportId: string) => void closed.push(transportId),
          onDesktopWorkspaceTransportEvent: (listener: typeof emit) => {
            emit = listener;
            return () => undefined;
          },
        };
        const session = async () => {
          const on = walk.socketFactory.lifecycleHandlers;
          on.onSessionStart?.();
          const socket = walk.socketFactory.createSocket(await walk.socketFactory.nextUrl());
          await vi.waitFor(() => expect(socket.readyState).toBe(1));
          on.onOpen?.();
        };
        const walk = createRouteWalk({
          machine: { environmentId: HUB, label: "Studio" },
          bridge,
          forgetFolded: async () => undefined,
          reconnect: () =>
            (underWay ??= (async () => {
              await session();
              // The old session is still being closed.
              await hold;
            })().finally(() => {
              underWay = null;
            })),
        });
        await session();
        walk.keep();
        return {
          route: () => useNodeRoutesStore.getState().byEnvironmentId[HUB]?.inUse,
          walk,
          closed,
          reportDirect,
          /** The Hub withdrew this account's access. */
          refuseRelay: () => {
            relayRefuses = true;
          },
          /** The relay opens a channel only once told to: the machine itself hangs. */
          holdRelay: () => {
            relayAnswers = false;
            return () => emit({ type: "open", transportId: String(transports) });
          },
          holdReplacement: () => {
            let release: () => void = () => undefined;
            hold = new Promise((resolve) => {
              release = () => resolve();
            });
            return () => release();
          },
        };
      }
      const order = (nodeRouteOrder?: ReadonlyArray<"lan" | "tailscale" | "public" | "hub">) =>
        replaceClientSettingsSnapshot({
          ...DEFAULT_CLIENT_SETTINGS,
          ...(nodeRouteOrder === undefined ? {} : { nodeRouteOrder }),
        });

      it("goes back when the order is reset while the switch to the Hub still runs", async () => {
        const { route, walk, holdReplacement } = await connect();
        try {
          expect(route()).toBe("lan");
          const release = holdReplacement();
          order(["hub"]);
          await vi.waitFor(() => expect(route()).toBe("hub"));
          const reads = remote.descriptorReads;
          order();
          await vi.advanceTimersByTimeAsync(20);
          // A switch now would be lost in the one under way: it waits its turn.
          expect(remote.descriptorReads).toBe(reads);
          expect(route()).toBe("hub");
          release();
          await vi.waitFor(() => expect(route()).toBe("lan"));
        } finally {
          walk.stop();
        }
      });

      it("never makes a switch that was reordered away before it began", async () => {
        const { route, walk } = await connect();
        const { lifecycleHandlers: on, live: before } = walk.socketFactory;
        try {
          // A request under way holds the switch back meanwhile.
          on.onRequestStart?.({ id: "1", tag: "git.commit", stream: false });
          order(["hub"]);
          await vi.advanceTimersByTimeAsync(20);
          order();
          on.onRequestExit?.({ id: "1", tag: "git.commit", stream: false });
          await vi.advanceTimersByTimeAsync(200);
          expect(route()).toBe("lan");
          expect(walk.socketFactory.live).toBe(before);
        } finally {
          walk.stop();
        }
      });

      const request = { id: "1", tag: "git.status", stream: false };
      /** The network drops packets: the machine's addresses answer nothing, and nothing closes. */
      const goSilent = () => remote.descriptors.clear();
      let relayGivesUp: AbortController;
      beforeEach(() => {
        vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
          relayGivesUp = new AbortController();
          return relayGivesUp.signal;
        });
      });
      afterEach(() => {
        vi.restoreAllMocks();
      });

      it("leaves a local network that went silent for the Hub", async () => {
        const { route, walk, reportDirect } = await connect();
        try {
          expect(reportDirect).toHaveBeenLastCalledWith({ environmentId: HUB, direct: true });
          goSilent();
          walk.socketFactory.lifecycleHandlers.onRequestStart?.(request);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS - 1);
          expect(route()).toBe("lan");
          await vi.advanceTimersByTimeAsync(1);
          await vi.waitFor(() => expect(route()).toBe("hub"));
          expect(reportDirect).toHaveBeenLastCalledWith({ environmentId: HUB, direct: false });
          // The network is back: tried again as soon as the wait after the loss is over.
          machineAt(LAN);
          await vi.advanceTimersByTimeAsync(29_000);
          expect(route()).toBe("hub");
          const later = Date.now() + 30_000;
          vi.spyOn(Date, "now").mockImplementation(() => later);
          await vi.advanceTimersByTimeAsync(1_500);
          await vi.waitFor(() => expect(route()).toBe("lan"));
        } finally {
          walk.stop();
        }
      });

      it("ends the direct connection when the Hub refuses the machine meanwhile", async () => {
        const { walk, refuseRelay } = await connect();
        const { lifecycleHandlers: on } = walk.socketFactory;
        const socket = main.opened.at(-1)! as WebSocket;
        const close = vi.spyOn(socket, "close");
        refuseRelay();
        try {
          goSilent();
          on.onRequestStart?.(request);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS);
          await vi.waitFor(() => expect(close).toHaveBeenCalled());
          expect(on.shouldReconnect?.()).toBe(false);
          await expect(walk.socketFactory.nextUrl()).rejects.toThrow("requires attention");
          expect(walk.socketFactory.mayUpgrade).toBe(false);
        } finally {
          walk.stop();
        }
      });

      it("stays while the machine answers and only a request takes its time", async () => {
        const { walk } = await connect();
        const { lifecycleHandlers: on, live: before } = walk.socketFactory;
        try {
          const reads = remote.descriptorReads;
          on.onRequestStart?.(request);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS);
          await vi.waitFor(() => expect(remote.descriptorReads).toBe(reads + 1));
          await vi.waitFor(() => expect(walk.socketFactory.silentSince).toBeNull());
          await vi.advanceTimersByTimeAsync(60_000);
          expect(walk.socketFactory.live).toBe(before);
        } finally {
          walk.stop();
        }
      });

      it("keeps the connection to a machine that hangs itself, on the Hub too", async () => {
        const { route, walk, holdRelay, closed } = await connect();
        const { lifecycleHandlers: on, live: before } = walk.socketFactory;
        const socket = main.opened.at(-1)!;
        const openRelay = holdRelay();
        try {
          goSilent();
          on.onHeartbeatPing?.();
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS + 1_000);
          expect(route()).toBe("lan");
          // It is back before the relay reaches it: nothing is worth a switch any more.
          socket.dispatchEvent(new Event("message"));
          openRelay();
          await vi.waitFor(() => expect(closed).toHaveLength(1));
          expect(walk.socketFactory.live).toBe(before);
          // Heard since, so a request that takes its time is only that again.
          machineAt(LAN);
          on.onRequestStart?.(request);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS);
          await vi.waitFor(() => expect(walk.socketFactory.silentSince).toBeNull());
          expect(walk.socketFactory.live).toBe(before);
        } finally {
          walk.stop();
        }
      });

      it("opens a new connection once the network is back and the old one stays silent", async () => {
        const { route, walk, holdRelay } = await connect();
        const { lifecycleHandlers: on, live: before } = walk.socketFactory;
        holdRelay();
        try {
          // This computer is off the network: no way to the machine opens.
          goSilent();
          on.onRequestStart?.(request);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS + 1_000);
          expect(walk.socketFactory.live).toBe(before);
          machineAt(LAN);
          // The attempt over the relay is given up, and the address asked again.
          relayGivesUp.abort();
          await vi.advanceTimersByTimeAsync(0);
          await vi.advanceTimersByTimeAsync(DIRECT_SILENCE_MS);
          await vi.waitFor(() => expect(walk.socketFactory.live).not.toBe(before));
          await vi.waitFor(() => expect(route()).toBe("lan"));
          expect(main.opened.length).toBeGreaterThan(1);
        } finally {
          walk.stop();
        }
      });

      it("counts a lost direct connection as direct while the machine may just restart", async () => {
        const { walk, reportDirect } = await connect();
        try {
          const lost = { code: 1006, reason: "" };
          walk.socketFactory.lifecycleHandlers.onClose?.(lost, { intentional: false });
          await vi.advanceTimersByTimeAsync(20_000);
          expect(reportDirect).toHaveBeenCalledOnce();
          await vi.advanceTimersByTimeAsync(10_000);
          expect(reportDirect).toHaveBeenLastCalledWith({ environmentId: HUB, direct: false });
        } finally {
          walk.stop();
        }
      });

      it("tries the way the person chose at once, though it just failed", async () => {
        const { route, walk } = await connect();
        try {
          // The local network's socket died: the Hub carries the machine, and holds the way back.
          walk.socketFactory.lifecycleHandlers.onClose?.(
            { code: 1006, reason: "" },
            { intentional: false },
          );
          const socket = walk.socketFactory.createSocket(await walk.socketFactory.nextUrl());
          await vi.waitFor(() => expect(socket.readyState).toBe(1));
          walk.socketFactory.lifecycleHandlers.onOpen?.();
          expect(route()).toBe("hub");
          expect(walk.socketFactory.mayUpgrade).toBe(false);
          order(["tailscale", "lan", "hub"]);
          await vi.waitFor(() => expect(route()).toBe("tailscale"));
        } finally {
          walk.stop();
        }
      });
    });

    it("publishes how the machine is reached, and moves when the person reorders the ways", async () => {
      catalog.linked = [machine()];
      machineAt(LAN);
      machineAt(TAILNET);
      let active = live(TAILNET, { connectedAt: 5, roundTripMs: 12 });
      const upgrade = vi.fn();
      const kept = keepDesktopHubRouteUpgraded({
        hubEnvironmentId: HUB,
        readActiveRouteKey: () => active.routeKey,
        readLive: () => active,
        mayUpgrade: () => true,
        routesChanged: vi.fn(),
        withdrawDirectAccess: () => false,
        upgrade,
        reconnect: vi.fn(),
      });
      const status = () => useNodeRoutesStore.getState().byEnvironmentId[HUB];
      expect(status()).toMatchObject({ inUse: "tailscale", connectedAt: 5, roundTripMs: 12 });
      expect(status()?.routes.map((route) => [route.kind, route.address])).toEqual([
        ["lan", "192.168.1.20:3783"],
        ["tailscale", "100.64.1.20:3773"],
        ["hub", null],
      ]);

      replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, nodeRouteOrder: ["lan", "hub"] });
      expect(status()?.routes.map((route) => route.kind)).toEqual(["lan", "hub", "tailscale"]);
      await vi.waitFor(() => expect(upgrade).toHaveBeenCalledOnce());
      active = live(LAN, { connectedAt: 9 });
      kept.liveChanged();
      expect(status()).toMatchObject({ inUse: "lan", connectedAt: 9, roundTripMs: null });
      expect(status()?.routes[0]).toMatchObject({ kind: "lan", state: "in-use" });

      kept.stop();
      expect(status()).toBeUndefined();
    });
  });
});
