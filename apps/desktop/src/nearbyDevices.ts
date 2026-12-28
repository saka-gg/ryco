/**
 * Finds computers the person could add to their account, and asks one of them
 * (`DesktopBridge.nearbyDevices`, docs/adding-devices.md). Loaded with the first
 * look, and working only while the window asks: nothing here has a timer of its
 * own.
 *
 * What the network answers is a hint. It is shown; only the person's press
 * connects to a device, and only to the one they pressed.
 */
import { createSocket } from "node:dgram";
import { request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import { randomInt } from "node:crypto";

import {
  DesktopNearbyCall,
  type DesktopNearbyAnswer,
  type DesktopNearbyAsk,
  type DesktopNearbyNetworkDevice,
  type DesktopNearbyNetworkScan,
  type DesktopNearbyTailscaleDevice,
  type DesktopNearbyTailscaleScan,
} from "@ryco/contracts/desktop-nearby-devices";
import {
  isOnLocalNetwork,
  type LocalNetworkAddress,
  localNetworks,
} from "@ryco/shared/localNetworkAddresses";
import {
  askNearbyDevice,
  NEARBY_BODY_MAX_BYTES,
  NEARBY_PATHS,
  NEARBY_REQUEST_MS,
  type NearbyConversation,
  type NearbyReply,
} from "@ryco/shared/nearbyAdding";
import {
  encodeNearbyQuery,
  MDNS_GROUP,
  MDNS_PORT,
  NEARBY_PROTOCOL_VERSION,
  type NearbyAnnouncement,
  parseNearbyAnswer,
} from "@ryco/shared/nearbyDiscovery";
import {
  readTailscaleOwnDevices,
  type TailscaleOwnDevice,
  type TailscaleOwnDevices,
} from "@ryco/tailscale/devices";
import * as Schema from "effect/Schema";

const SCAN_MS = 1_200;
/** Asked twice, since a datagram may get lost. */
const ASK_AGAIN_MS = 400;
const MAX_DEVICES = 64;
/** A flood of answers ends the reading, not the app. */
const MAX_MESSAGES = 512;
/** A device of an earlier look can still be asked for this long. */
const REMEMBERED_MS = 30_000;
const REQUEST_TIMEOUT_MS = 4_000;
const POLL_MS = 1_000;
/** So many polls in a row may fail before the device counts as gone. */
const MAX_FAILED_POLLS = 6;
/** The person's time at the device, and the Hub's to give the device a code. */
const ANSWER_MS = NEARBY_REQUEST_MS + 30_000;

/** Where a Ryco server answers when nobody chose another port. */
const DEFAULT_RYCO_PORT = 3773;
const DESCRIPTOR_PATH = "/.well-known/ryco/environment";
const DESCRIPTOR_TIMEOUT_MS = 2_500;
const DESCRIPTOR_MAX_BYTES = 64 * 1024;
const DESCRIPTORS_AT_ONCE = 8;

export interface FoundDevice {
  readonly announcement: NearbyAnnouncement;
  /** Where the answer came from. */
  readonly address: string;
}

const decodeCall = Schema.decodeUnknownSync(DesktopNearbyCall);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Asks one network, from one of this computer's addresses, and listens for a moment. */
function askNetwork(
  network: LocalNetworkAddress,
  found: (device: FoundDevice) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    let messages = 0;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      socket.close(() => resolve());
    };
    socket.on("error", close);
    socket.on("message", (message, from) => {
      messages += 1;
      if (messages > MAX_MESSAGES) return close();
      if (from.port !== MDNS_PORT || !isOnLocalNetwork(network, from.address)) return;
      const announcement = parseNearbyAnswer(message);
      if (announcement !== null) found({ announcement, address: from.address });
    });
    // From a port of its own: devices answer this socket alone, and the
    // system's own responder is not touched.
    socket.bind({ address: network.address, port: 0 }, () => {
      try {
        socket.setMulticastInterface(network.address);
        socket.setMulticastTTL(255);
      } catch {
        return close();
      }
      const ask = () => {
        if (closed) return;
        socket.send(encodeNearbyQuery(randomInt(1, 0xffff)), MDNS_PORT, MDNS_GROUP, (error) => {
          if (error) close();
        });
      };
      ask();
      setTimeout(ask, ASK_AGAIN_MS);
      setTimeout(close, SCAN_MS);
    });
  });
}

/** One question to every network of this computer. */
async function askEveryNetwork(
  networks: ReadonlyArray<LocalNetworkAddress>,
): Promise<ReadonlyArray<FoundDevice>> {
  const devices = new Map<string, FoundDevice>();
  await Promise.all(
    networks.map((network) =>
      askNetwork(network, (device) => {
        const { instanceId } = device.announcement;
        // A device on two networks at once answers twice: the first way counts.
        if (!devices.has(instanceId) && devices.size < MAX_DEVICES) devices.set(instanceId, device);
      }),
    ),
  );
  return [...devices.values()];
}

/** One request to a device's own small service: no proxy, no redirect, a bounded answer. */
function postJson(
  address: string,
  port: number,
  path: string,
  body: Readonly<Record<string, unknown>>,
): Promise<NearbyReply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: address,
        port,
        path,
        method: "POST",
        agent: false,
        timeout: REQUEST_TIMEOUT_MS,
        headers: { "Content-Type": "application/json" },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > NEARBY_BODY_MAX_BYTES) request.destroy(new Error("long answer"));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          try {
            const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            resolve({
              status: response.statusCode ?? 0,
              body:
                typeof value === "object" && value !== null
                  ? (value as Readonly<Record<string, unknown>>)
                  : {},
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error("bad answer"));
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("no answer")));
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

const Descriptor = Schema.Struct({
  environmentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  serverVersion: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
const decodeDescriptor = Schema.decodeUnknownSync(Schema.fromJsonString(Descriptor));

async function readDescriptor(baseUrl: string): Promise<DesktopNearbyTailscaleDevice["ryco"]> {
  try {
    const response = await fetch(new URL(DESCRIPTOR_PATH, baseUrl), {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(DESCRIPTOR_TIMEOUT_MS),
    });
    if (!response.ok || response.body === null) return null;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > DESCRIPTOR_MAX_BYTES) return null;
      chunks.push(chunk);
    }
    const { environmentId, label, serverVersion } = decodeDescriptor(
      Buffer.concat(chunks).toString("utf8"),
    );
    return { environmentId, label, version: serverVersion };
  } catch {
    return null;
  }
}

/** Ryco on a Tailscale device, at the two addresses it gives itself: Tailscale Serve and its port. */
async function readRycoOn(
  device: TailscaleOwnDevice,
): Promise<DesktopNearbyTailscaleDevice["ryco"]> {
  const [served, direct] = await Promise.all([
    device.magicDnsName === null ? null : readDescriptor(`https://${device.magicDnsName}`),
    readDescriptor(`http://${device.address}:${String(DEFAULT_RYCO_PORT)}`),
  ]);
  return served ?? direct;
}

async function mapAtOnce<A, B>(
  values: ReadonlyArray<A>,
  limit: number,
  run: (value: A) => Promise<B>,
): Promise<ReadonlyArray<B>> {
  const results: B[] = [];
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await run(values[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

/** Joins a call under way instead of starting the same one twice. */
function shared<A>(run: () => Promise<A>): () => Promise<A> {
  let running: Promise<A> | null = null;
  return () =>
    (running ??= run().finally(() => {
      running = null;
    }));
}

const compatibilityOf = (protocol: number): DesktopNearbyNetworkDevice["compatibility"] =>
  protocol === NEARBY_PROTOCOL_VERSION
    ? "ready"
    : protocol < NEARBY_PROTOCOL_VERSION
      ? "device-too-old"
      : "app-too-old";

interface Request {
  readonly conversation: NearbyConversation;
  cancelled: boolean;
}

export interface NearbyDevicesPorts {
  /** The Hub this app is signed in to. */
  readonly hubOrigin: () => string | null;
  /** What a device shows of who asks for it. */
  readonly name: () => string;
  /** Test seams. */
  readonly readNetworks?: () => ReadonlyArray<LocalNetworkAddress>;
  readonly askEveryNetwork?: typeof askEveryNetwork;
  readonly readTailscale?: () => Promise<TailscaleOwnDevices>;
  readonly readRyco?: typeof readRycoOn;
  readonly post?: typeof postJson;
  readonly nowMs?: () => number;
  readonly pause?: typeof pause;
}

/** Answers one call of the window's `nearbyDevices`; throws for anything else. */
export function createNearbyDevices(ports: NearbyDevicesPorts): (raw: unknown) => Promise<unknown> {
  const nowMs = ports.nowMs ?? Date.now;
  const wait = ports.pause ?? pause;
  const post = ports.post ?? postJson;
  const known = new Map<string, FoundDevice & { readonly seenAt: number }>();
  let request: Request | null = null;
  /** The question under way: one that was called off meanwhile must not take the place of the next. */
  let asking = 0;

  const scanNetwork = shared(async (): Promise<DesktopNearbyNetworkScan> => {
    const networks = (ports.readNetworks ?? (() => localNetworks(networkInterfaces())))();
    const found = await (ports.askEveryNetwork ?? askEveryNetwork)(networks);
    const now = nowMs();
    for (const [id, device] of known) if (now - device.seenAt > REMEMBERED_MS) known.delete(id);
    for (const device of found) {
      known.set(device.announcement.instanceId, { ...device, seenAt: now });
    }
    return {
      state: networks.length === 0 ? "no-network" : "ready",
      devices: found
        .map(({ address, announcement }) => ({
          id: announcement.instanceId,
          name: announcement.name,
          kind: announcement.kind,
          address,
          version: announcement.version,
          compatibility: compatibilityOf(announcement.protocol),
        }))
        .toSorted(
          (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
        ),
    };
  });

  const scanTailscale = shared(async (): Promise<DesktopNearbyTailscaleScan> => {
    const own = await (ports.readTailscale ?? readTailscaleOwnDevices)();
    if (own.state !== "running") return { state: own.state, devices: [] };
    const readRyco = ports.readRyco ?? readRycoOn;
    const devices = await mapAtOnce(own.devices, DESCRIPTORS_AT_ONCE, async (device) => ({
      id: device.id,
      name: device.name,
      host: device.magicDnsName ?? device.address,
      address: device.address,
      os: device.os,
      online: device.online,
      ryco: device.online ? await readRyco(device) : null,
    }));
    return { state: "running", devices };
  });

  const endRequest = async () => {
    const ended = request;
    request = null;
    if (ended === null || ended.cancelled) return;
    ended.cancelled = true;
    await ended.conversation.cancel().catch(() => undefined);
  };

  const cancel = async () => {
    asking += 1;
    await endRequest();
  };

  const ask = async (id: string): Promise<DesktopNearbyAsk> => {
    asking += 1;
    const own = asking;
    await endRequest();
    if (own !== asking) return { ok: false, failure: "cancelled" };
    const device = known.get(id);
    if (device === undefined) return { ok: false, failure: "unreachable" };
    if (device.announcement.protocol !== NEARBY_PROTOCOL_VERSION) {
      return { ok: false, failure: "failed" };
    }
    const asked = await askNearbyDevice({
      name: ports.name(),
      post: (step, body) =>
        post(device.address, device.announcement.port, NEARBY_PATHS[step], body),
    }).catch(() => ({ failure: "unreachable" as const }));
    if (own !== asking) {
      if (!("failure" in asked)) await asked.cancel().catch(() => undefined);
      return { ok: false, failure: "cancelled" };
    }
    if ("failure" in asked) return { ok: false, failure: asked.failure };
    request = { conversation: asked, cancelled: false };
    return { ok: true, code: asked.code };
  };

  const answer = async (): Promise<DesktopNearbyAnswer> => {
    const current = request;
    if (current === null) return { ok: false, failure: "cancelled" };
    const until = nowMs() + ANSWER_MS;
    let failed = 0;
    while (!current.cancelled) {
      const read = await current.conversation.read().catch(() => null);
      if (current.cancelled) break;
      failed = read === null ? failed + 1 : 0;
      if (failed === MAX_FAILED_POLLS) return { ok: false, failure: "unreachable" };
      if (read !== null && read.state === "agreed") {
        if (read.hub.hubOrigin !== ports.hubOrigin()) {
          await cancel();
          return { ok: false, failure: "other-hub" };
        }
        const { deviceCode, fingerprint } = read.hub;
        return { ok: true, deviceCode, fingerprint };
      }
      if (read !== null && read.state !== "asking" && read.state !== "adding") {
        return { ok: false, failure: read.state };
      }
      if (nowMs() >= until) return { ok: false, failure: "expired" };
      await wait(POLL_MS);
    }
    return { ok: false, failure: "cancelled" };
  };

  return (raw) => {
    const call = decodeCall(raw, { onExcessProperty: "error" });
    switch (call.method) {
      case "scanNetwork":
        return scanNetwork();
      case "scanTailscale":
        return scanTailscale();
      case "ask":
        return ask(call.id);
      case "answer":
        return answer();
      case "cancel":
        return cancel();
    }
  };
}
