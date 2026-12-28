import type { HubConnectorStatus, HubEnrollmentStartResult } from "@ryco/contracts";
import {
  askNearbyDevice,
  createNearbySide,
  isNearbyValue,
  nearbyCommitment,
  type NearbyConversation,
  type NearbyReply,
  type NearbyStep,
} from "@ryco/shared/nearbyAdding";
import type { NearbyAnnouncement } from "@ryco/shared/nearbyDiscovery";
import { describe, expect, it } from "vite-plus/test";

import {
  createNearbyAddingRuntime,
  NEARBY_QUIET_MS,
  NEARBY_WINDOW_MS,
  type NearbyAddingPorts,
} from "./nearbyAddingRuntime.ts";
import type { NearbyHandler } from "./nearbyHost.ts";

const NETWORK = { address: "192.168.1.9", netmask: "255.255.255.0" };
const APP = "192.168.1.20";
const STRANGER = "192.168.1.66";
const HUB = "https://hub.example.test";
const FINGERPRINT = `SHA256:${"A".repeat(43)}`;

function makeNode(input: { readonly kind?: "app" | "server"; readonly allowed?: boolean } = {}) {
  const node = {
    now: Date.parse("2026-01-01T00:00:00.000Z"),
    allowed: input.allowed ?? true,
    state: "enrolling" as HubConnectorStatus["state"],
    enrollments: 0,
    cancelled: 0,
    logs: [] as string[],
    /** How many networks the responder listens on; null once told none. */
    listening: 0,
    openHosts: 0,
    handle: null as NearbyHandler | null,
    announce: null as (() => Promise<NearbyAnnouncement | null>) | null,
    tick: null as (() => Promise<void>) | null,
  };
  const status = (): HubConnectorStatus => ({
    state: node.state,
    transitionedAt: "2026-01-01T00:00:00.000Z" as HubConnectorStatus["transitionedAt"],
    activeChannels: 0,
    queuedBytes: 0,
  });
  const ports: NearbyAddingPorts = {
    connector: {
      status,
      enroll: async () => {
        node.enrollments += 1;
        node.state = "awaiting_approval";
        return {
          status: status(),
          deviceCode: "WDJB-MJHT",
          fingerprint: FINGERPRINT,
          label: "Studio · 7K2Q",
          platformOs: "linux",
          platformArch: "x64",
          clientVersion: "0.1.73",
          algorithm: "ed25519",
          expiresAt: new Date(node.now + 600_000).toISOString(),
          pollIntervalMs: 5_000,
        } satisfies HubEnrollmentStartResult;
      },
      readEnrollment: async () => null,
      cancelEnrollment: async () => {
        node.cancelled += 1;
        node.state = "enrolling";
        return status();
      },
    },
    hubOrigin: HUB,
    kind: input.kind ?? "server",
    allowed: async () => node.allowed,
    describe: async () => ({ name: "Studio", version: "0.1.73" }),
    log: (message) => node.logs.push(message),
    readNetworks: () => [NETWORK],
    nowMs: () => node.now,
    every: (_ms, run) => {
      node.tick = run;
      return () => {
        node.tick = null;
      };
    },
    responder: ({ announcement }) => {
      node.announce = announcement;
      return {
        sync: async (networks) => {
          node.listening = networks.length;
        },
        close: async () => undefined,
      };
    },
    openHost: async (_networks, handle) => {
      node.openHosts += 1;
      node.handle = handle;
      return {
        port: 50_000,
        close: async () => {
          node.openHosts -= 1;
          node.handle = null;
        },
      };
    },
  };
  const post =
    (address: string) =>
    async (step: NearbyStep, body: Readonly<Record<string, unknown>>): Promise<NearbyReply> =>
      node.handle?.(step, body, address) ?? { status: 503, body: {} };
  const runtime = createNearbyAddingRuntime(ports);
  const ask = async (address = APP, name = "MacBook Pro") => {
    const asked = await askNearbyDevice({ name, post: post(address) });
    return "failure" in asked ? asked.failure : asked;
  };
  return { node, runtime, ask, post };
}

const conversation = (asked: NearbyConversation | string): NearbyConversation => {
  if (typeof asked === "string") throw new Error(`not asked: ${asked}`);
  return asked;
};

async function found(node: ReturnType<typeof makeNode>) {
  await node.runtime.keepFindable();
  expect(await node.node.announce!()).not.toBeNull();
  return node;
}

describe("being found", () => {
  it("opens nothing before somebody on the network asks, and closes after quiet", async () => {
    const { node, runtime } = makeNode();
    await runtime.keepFindable();
    expect(node.listening).toBe(1);
    expect(node.openHosts).toBe(0);
    const announcement = await node.announce!();
    expect(announcement).toEqual({
      instanceId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u),
      name: "Studio",
      kind: "server",
      version: "0.1.73",
      protocol: 1,
      port: 50_000,
    });
    expect(node.openHosts).toBe(1);
    node.now += NEARBY_QUIET_MS;
    await node.tick!();
    expect(node.openHosts).toBe(0);
    expect(node.listening).toBe(1);
  });

  it("ends with the account, and looks no more", async () => {
    const { node, runtime } = await found(makeNode());
    node.state = "online";
    await node.tick!();
    expect(await node.announce!()).toBeNull();
    expect({ listening: node.listening, hosts: node.openHosts, tick: node.tick }).toEqual({
      listening: 0,
      hosts: 0,
      tick: null,
    });
    expect((await runtime.read()).availability).toBe("added");
  });

  it("follows the owner's setting without a restart", async () => {
    const { node, runtime } = makeNode({ allowed: false });
    await runtime.keepFindable();
    expect(node.listening).toBe(0);
    expect(await runtime.read()).toMatchObject({ availability: "off", findable: false });
    expect(await node.announce!()).toBeNull();
    node.allowed = true;
    await node.tick!();
    expect(node.listening).toBe(1);
  });

  it("waits for a connector that is not up yet", async () => {
    const { node, runtime } = makeNode();
    node.state = "disabled";
    await runtime.keepFindable();
    expect((await runtime.read()).availability).toBe("unavailable");
    node.state = "enrolling";
    await node.tick!();
    expect(node.listening).toBe(1);
  });

  it("is something an app's window asks for, for a while", async () => {
    const { node, runtime } = makeNode({ kind: "app" });
    expect(await runtime.read()).toMatchObject({ availability: "available", findable: false });
    expect(await node.announce!()).toBeNull();
    const opened = await runtime.act({ action: "open" });
    expect(opened.findable).toBe(true);
    expect(Date.parse(opened.until!)).toBe(node.now + NEARBY_WINDOW_MS);
    expect(await node.announce!()).toMatchObject({ kind: "app" });
    node.now += NEARBY_WINDOW_MS;
    await node.tick!();
    expect(node.listening).toBe(0);
    expect(await runtime.read()).toMatchObject({ findable: false, until: null });
  });
});

describe("being added", () => {
  it("shows the app's digits, and gives the Hub code to it once the person here agrees", async () => {
    const { node, runtime, ask } = await found(makeNode());
    const app = conversation(await ask());
    const { request } = await runtime.read();
    expect(request).toMatchObject({ name: "MacBook Pro", address: APP, code: app.code });
    expect(await app.read()).toEqual({ state: "asking" });
    expect(node.enrollments).toBe(0);
    await runtime.act({ action: "answer", requestId: request!.id, accept: true });
    await expect
      .poll(() => app.read())
      .toEqual({
        state: "agreed",
        hub: { hubOrigin: HUB, deviceCode: "WDJB-MJHT", fingerprint: FINGERPRINT },
      });
    expect(node.enrollments).toBe(1);
    node.state = "online";
    expect(await app.read()).toEqual({ state: "added" });
    expect((await runtime.read()).request?.state).toBe("added");
  });

  it("never puts the Hub code on the network in the clear", async () => {
    const { node, runtime, post } = await found(makeNode());
    const replies: string[] = [];
    const asked = await askNearbyDevice({
      name: "MacBook Pro",
      post: async (step, body) => {
        const reply = await post(APP)(step, body);
        replies.push(JSON.stringify(reply));
        return reply;
      },
    });
    if ("failure" in asked) throw new Error(asked.failure);
    const { request } = await runtime.read();
    await runtime.act({ action: "answer", requestId: request!.id, accept: true });
    await expect.poll(async () => (await asked.read()).state).toBe("agreed");
    expect(replies.join("\n")).not.toContain("WDJB");
    expect(node.logs.join("\n")).not.toMatch(/WDJB|192\.168|MacBook|\d{6}/u);
  });

  it("asks again about nobody the person refused", async () => {
    const { runtime, ask } = await found(makeNode());
    const app = conversation(await ask(STRANGER, "MacBook Pro"));
    const { request } = await runtime.read();
    await runtime.act({ action: "answer", requestId: request!.id, accept: false });
    expect(await app.read()).toEqual({ state: "declined" });
    expect((await runtime.read()).request).toBeNull();
    expect(await ask(STRANGER)).toBe("declined");
    expect(typeof (await ask(APP))).toBe("object");
  });

  it("looks at one request at a time, and an answer counts for that one only", async () => {
    const { node, runtime, ask } = await found(makeNode());
    conversation(await ask(STRANGER));
    expect(await ask(APP)).toBe("busy");
    const { request } = await runtime.read();
    node.now = Date.parse(request!.expiresAt);
    const app = conversation(await ask(APP));
    await runtime.act({ action: "answer", requestId: request!.id, accept: true });
    expect(await app.read()).toEqual({ state: "asking" });
    expect(node.enrollments).toBe(0);
  });

  it("refuses an app that reveals something else than it committed to", async () => {
    const { runtime, post } = await found(makeNode());
    const other = "A".repeat(43);
    const started = await post(APP)("start", { commitment: other, name: "MacBook Pro" });
    const { id, key } = started.body;
    expect((await post(APP)("reveal", { id, key, nonce: other })).status).toBe(400);
    expect((await runtime.read()).request).toBeNull();
  });

  it("tells its half of the digits only once a person can see the request", async () => {
    const { runtime, post } = await found(makeNode());
    const own = createNearbySide();
    const start = () =>
      post(STRANGER)("start", { commitment: nearbyCommitment("app", own), name: "MacBook Pro" });
    const { body } = await start();
    expect(Object.keys(body).toSorted()).toEqual(["commitment", "id", "key"]);
    expect((await runtime.read()).request).toBeNull();
    const revealed = await post(STRANGER)("reveal", {
      id: body["id"],
      key: own.key,
      nonce: own.nonce,
    });
    expect(isNearbyValue(revealed.body["nonce"])).toBe(true);
    expect((await runtime.read()).request?.state).toBe("asking");
  });

  it("shows only a few requests in a row, whoever they are from", async () => {
    const { node, ask } = await found(makeNode());
    for (let guess = 0; guess < 5; guess += 1) {
      await conversation(await ask(`192.168.1.${100 + guess}`)).cancel();
    }
    expect(await ask(STRANGER)).toBe("busy");
    node.now += 20_000;
    expect(typeof (await ask(APP))).toBe("object");
  });

  it("answers a conversation only to its own app", async () => {
    const { runtime, ask, post } = await found(makeNode());
    conversation(await ask());
    const { request } = await runtime.read();
    const body = { id: request!.id, proof: "A".repeat(43) };
    expect((await post(APP)("state", body)).status).toBe(403);
    expect((await post(STRANGER)("cancel", body)).status).toBe(403);
    expect((await runtime.read()).request?.state).toBe("asking");
  });

  it("takes its enrollment back when the app gives up, or the window closes", async () => {
    const { node, runtime, ask } = await found(makeNode());
    const app = conversation(await ask());
    const { request } = await runtime.read();
    await runtime.act({ action: "answer", requestId: request!.id, accept: true });
    await expect.poll(async () => (await app.read()).state).toBe("agreed");
    await app.cancel();
    expect(node.cancelled).toBe(1);
    expect((await runtime.read()).request).toBeNull();
  });

  it("lets an app that was closed start again in its own place, but not over an approval", async () => {
    const { node, runtime, ask } = await found(makeNode());
    conversation(await ask());
    const app = conversation(await ask());
    const { request } = await runtime.read();
    expect(request?.code).toBe(app.code);
    await runtime.act({ action: "answer", requestId: request!.id, accept: true });
    await expect.poll(async () => (await app.read()).state).toBe("agreed");
    expect(await ask()).toBe("busy");
    expect(node.cancelled).toBe(0);
    node.now += 20_000;
    conversation(await ask());
    expect(node.cancelled).toBe(1);
  });

  it("starts nothing new once it has its account", async () => {
    const { node, ask } = await found(makeNode());
    node.state = "online";
    expect(await ask()).toBe("added");
  });
});
