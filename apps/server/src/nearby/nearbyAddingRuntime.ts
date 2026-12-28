/**
 * nearbyAddingRuntime - When this node can be found on its local network, and
 * the conversation with an app that adds it (`NearbyAdding.ts` loads this;
 * `@ryco/shared/nearbyAdding` is what both sides say).
 *
 * Its Hub code leaves this node only sealed to the app a person here agreed to.
 *
 * @module nearby/nearbyAddingRuntime
 */
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";

import type {
  HubEnrollmentCeremonyDetail,
  HubNearbyAction,
  HubNearbyRequest,
  HubNearbyState,
} from "@ryco/contracts";
import { type LocalNetworkAddress, localNetworks } from "@ryco/shared/localNetworkAddresses";
import {
  createNearbySide,
  isNearbyValue,
  matchesNearbyCommitment,
  nearbyCommitment,
  NEARBY_REQUEST_MS,
  type NearbyChannel,
  type NearbySecretSide,
  openNearbyChannel,
} from "@ryco/shared/nearbyAdding";
import {
  NEARBY_PROTOCOL_VERSION,
  type NearbyAnnouncement,
  type NearbyDeviceKind,
  nearbyDeviceName,
} from "@ryco/shared/nearbyDiscovery";

import { makeProofPacer } from "../hubConnector/directRouteIdentityProof.ts";
import type { HubConnectorServiceShape } from "../hubConnector/HubConnectorService.ts";
import { type NearbyHandler, type NearbyHost, openNearbyHost } from "./nearbyHost.ts";
import { createNearbyResponder } from "./nearbyResponder.ts";

/** How often the machine's networks, the setting and the account are looked at again. */
export const NEARBY_CHECK_MS = 5_000;
/** How long the window of a desktop app keeps its node findable. */
export const NEARBY_WINDOW_MS = 15 * 60_000;
/** With no question for this long the port closes; the next question opens it again. */
export const NEARBY_QUIET_MS = 5 * 60_000;
/** Between the app's first two messages, which it sends one after the other. */
const OPENING_MS = 10_000;
/**
 * An app that starts again was closed or reloaded before, and takes its own
 * request's place; one the person agreed to only after the Hub had the time to
 * tell this node of an approval.
 */
const SETTLED_MS = 20_000;
const MAX_OPENING = 4;
/**
 * Requests a person can be shown, from everybody together. Each is one guess at
 * the digits for somebody in between, so there are only a few while one app waits.
 */
const SHOWN_BURST = 5;
const SHOWN_REFILL_MS = 20_000;
const MAX_REFUSED = 64;

export interface NearbyAddingPorts {
  readonly connector: Pick<
    HubConnectorServiceShape,
    "status" | "enroll" | "readEnrollment" | "cancelEnrollment"
  >;
  readonly hubOrigin: string | null;
  readonly kind: NearbyDeviceKind;
  readonly allowed: () => Promise<boolean>;
  readonly describe: () => Promise<{ readonly name: string; readonly version: string }>;
  readonly log: (message: string) => void;
  /** Test seams. */
  readonly readNetworks?: () => ReadonlyArray<LocalNetworkAddress>;
  readonly nowMs?: () => number;
  readonly every?: (ms: number, run: () => Promise<void>) => () => void;
  readonly responder?: typeof createNearbyResponder;
  readonly openHost?: typeof openNearbyHost;
}

export interface NearbyAddingRuntime {
  /** A server's own rule: findable for as long as it has no account. */
  readonly keepFindable: () => Promise<void>;
  readonly read: () => Promise<HubNearbyState>;
  readonly act: (action: HubNearbyAction) => Promise<HubNearbyState>;
  readonly close: () => Promise<void>;
}

/** A conversation that has begun, before the person here sees it. */
interface Opening {
  readonly own: NearbySecretSide;
  readonly commitment: string;
  readonly name: string;
  readonly address: string;
  readonly expiresAt: number;
}

interface Asking {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly channel: NearbyChannel;
  readonly expiresAt: number;
  /** When it came to its state. */
  readonly since: number;
  readonly state: HubNearbyRequest["state"] | "declined" | "expired";
  /** The Hub code for the app, sealed; from `approving` on. */
  readonly sealed?: string;
  /** This conversation started the enrollment, so ending it takes it back. */
  readonly startedEnrollment?: boolean;
}

const repeat = (ms: number, run: () => Promise<void>): (() => void) => {
  const timer = setInterval(() => void run().catch(() => undefined), ms);
  timer.unref();
  return () => clearInterval(timer);
};

const ok = (body: Readonly<Record<string, unknown>>) => ({ status: 200, body });
const refused = (status: number, error: string) => ({ status, body: { error } });

export function createNearbyAddingRuntime(ports: NearbyAddingPorts): NearbyAddingRuntime {
  const nowMs = ports.nowMs ?? Date.now;
  const readNetworks = ports.readNetworks ?? (() => localNetworks(networkInterfaces()));
  const openHost = ports.openHost ?? openNearbyHost;
  let standing = false;
  let openUntil = 0;
  let stopWatching: (() => void) | null = null;
  let closed = false;
  let networks: ReadonlyArray<LocalNetworkAddress> = [];
  let lastQuestionAt = 0;
  let instanceId = "";
  let host: Promise<NearbyHost | null> | null = null;
  const openings = new Map<string, Opening>();
  const paceShown = makeProofPacer({
    perAddressBurst: SHOWN_BURST,
    perAddressRefillMs: SHOWN_REFILL_MS,
    now: nowMs,
  });
  /** Told "not mine" by the person here: not asked about again while it waits. */
  const refusedAddresses = new Set<string>();
  let asking: Asking | null = null;

  /** It has a Hub to join and no account yet. */
  const waiting = (): boolean => {
    const status = ports.connector.status();
    return (
      status.state === "enrolling" ||
      status.state === "awaiting_approval" ||
      (status.state === "degraded" &&
        (status.failure === "enrollment_unavailable" || status.failure === "enrollment_expired"))
    );
  };

  const availability = async (): Promise<HubNearbyState["availability"]> => {
    if (waiting() && ports.hubOrigin !== null) return (await ports.allowed()) ? "available" : "off";
    const { failure, state } = ports.connector.status();
    // Off, still starting, or without a place to keep an identity.
    return state === "disabled" || failure?.startsWith("identity_") === true
      ? "unavailable"
      : "added";
  };

  const wanted = async () =>
    (standing || nowMs() < openUntil) && (await availability()) === "available";

  /** What became of the conversation by itself: it ran out, or the node got its account. */
  const settle = () => {
    if (asking === null) return;
    if (asking.state === "asking" && nowMs() >= asking.expiresAt) {
      asking = { ...asking, state: "expired" };
    } else if (asking.state === "approving" && !waiting()) {
      asking = { ...asking, state: "added" };
    } else if (asking.state === "approving" && nowMs() >= asking.expiresAt) {
      asking = { ...asking, state: "failed" };
    }
    for (const [id, opening] of openings) if (nowMs() >= opening.expiresAt) openings.delete(id);
  };
  const busy = () =>
    asking !== null &&
    (asking.state === "asking" || asking.state === "adding" || asking.state === "approving");

  const closeHost = async () => {
    const open = host;
    host = null;
    openings.clear();
    await (await open)?.close();
  };

  let takingBack: Promise<unknown> = Promise.resolve();
  const takeBack = (request: Asking) => {
    if (request.startedEnrollment !== true || request.state !== "approving") return;
    takingBack = ports.connector.cancelEnrollment().catch(() => undefined);
  };

  const start: NearbyHandler = (_step, body, address) => {
    const { commitment, name } = body;
    if (!isNearbyValue(commitment) || typeof name !== "string") return refused(400, "invalid");
    if (!waiting()) return refused(410, "added");
    if (refusedAddresses.has(address)) return refused(403, "declined");
    if (
      asking?.address === address &&
      (asking.state === "asking" ||
        (asking.state === "approving" && nowMs() - asking.since >= SETTLED_MS))
    ) {
      takeBack(asking);
      asking = null;
    }
    if (busy() || openings.size >= MAX_OPENING) return refused(409, "busy");
    const id = randomBytes(16).toString("base64url");
    const own = createNearbySide();
    openings.set(id, {
      own,
      commitment,
      name: nearbyDeviceName(name) || "Another device",
      address,
      expiresAt: nowMs() + OPENING_MS,
    });
    // Its random value only once the app's request is shown: nobody learns the
    // digits of a conversation that no person sees.
    return ok({ id, key: own.key, commitment: nearbyCommitment("device", own) });
  };

  const reveal: NearbyHandler = (_step, body, address) => {
    const { id, key, nonce } = body;
    const opening = typeof id === "string" ? openings.get(id) : undefined;
    if (typeof id !== "string" || opening?.address !== address) return refused(404, "gone");
    openings.delete(id);
    if (busy()) return refused(409, "busy");
    if (!isNearbyValue(key) || !isNearbyValue(nonce)) return refused(400, "invalid");
    const app = { key, nonce };
    const channel = matchesNearbyCommitment(opening.commitment, "app", app)
      ? openNearbyChannel({ own: opening.own, app, device: opening.own })
      : null;
    if (channel === null) return refused(400, "invalid");
    if (!paceShown("everybody")) return refused(429, "slow-down");
    asking = {
      id,
      name: opening.name,
      address,
      channel,
      expiresAt: nowMs() + NEARBY_REQUEST_MS,
      since: nowMs(),
      state: "asking",
    };
    ports.log(
      ports.kind === "server"
        ? "a Ryco app on this network asks to add this device: compare its code with `ryco hub nearby`"
        : "a Ryco app on this network asks to add this device",
    );
    return ok({ state: "asking", nonce: opening.own.nonce });
  };

  const handle: NearbyHandler = (step, body, address) => {
    settle();
    if (step === "start") return start(step, body, address);
    if (step === "reveal") return reveal(step, body, address);
    const request = asking;
    if (request === null || request.id !== body["id"]) return refused(404, "gone");
    if (!request.channel.provedBy(step, body["proof"])) return refused(403, "invalid");
    if (step === "cancel") {
      takeBack(request);
      asking = null;
      return ok({});
    }
    return ok({
      state: request.state,
      ...(request.sealed === undefined ? {} : { sealed: request.sealed }),
    });
  };

  /** A question opens the port that the answer names. */
  const announcement = async (): Promise<NearbyAnnouncement | null> => {
    if (!(await wanted())) return null;
    lastQuestionAt = nowMs();
    host ??= openHost(() => networks, handle);
    const opening = host;
    const open = await opening;
    if (open === null) {
      if (host === opening) host = null;
      return null;
    }
    const { name, version } = await ports.describe();
    return {
      instanceId,
      name: nearbyDeviceName(name) || "Ryco",
      kind: ports.kind,
      version: version.slice(0, 32),
      protocol: NEARBY_PROTOCOL_VERSION,
      port: open.port,
    };
  };
  const responder = (ports.responder ?? createNearbyResponder)({ announcement });

  let work: Promise<unknown> = Promise.resolve();
  const serialized = <A>(run: () => Promise<A>): Promise<A> => {
    const result = work.then(run, run);
    work = result.catch(() => undefined);
    return result;
  };

  const watch = () => {
    stopWatching ??= (ports.every ?? repeat)(NEARBY_CHECK_MS, () => serialized(check));
  };
  const check = async (): Promise<void> => {
    settle();
    if (standing && !closed) watch();
    if (closed || !(await wanted())) {
      await responder.sync([]);
      await closeHost();
      refusedAddresses.clear();
      instanceId = "";
      // A server goes on looking until it has an account: the owner may allow it
      // later, and right after the launch its connector is not up yet.
      if (closed || !standing || (await availability()) === "added") {
        stopWatching?.();
        stopWatching = null;
      }
      return;
    }
    if (instanceId === "") instanceId = randomBytes(16).toString("base64url");
    networks = readNetworks();
    if (!busy() && nowMs() - lastQuestionAt >= NEARBY_QUIET_MS) await closeHost();
    await responder.sync(networks);
    watch();
  };

  const read = async (): Promise<HubNearbyState> => {
    settle();
    const available = await availability();
    const findable = available === "available" && (standing || nowMs() < openUntil);
    const request = asking;
    return {
      availability: available,
      findable,
      until: findable && !standing ? new Date(openUntil).toISOString() : null,
      request:
        request === null || request.state === "declined" || request.state === "expired"
          ? null
          : {
              id: request.id,
              name: request.name,
              address: request.address,
              code: request.channel.code,
              state: request.state,
              expiresAt: new Date(request.expiresAt).toISOString(),
            },
    };
  };

  const enrollment = async (): Promise<{
    readonly detail: HubEnrollmentCeremonyDetail;
    readonly started: boolean;
  }> => {
    await takingBack;
    if (ports.connector.status().state === "awaiting_approval") {
      const pending = await ports.connector.readEnrollment();
      if (pending !== null) return { detail: pending, started: false };
      await ports.connector.cancelEnrollment();
    }
    return { detail: await ports.connector.enroll(), started: true };
  };

  /** The person here agreed: get a Hub code and seal it to that app. */
  const add = async (request: Asking) => {
    const current = () => asking !== null && asking.id === request.id;
    try {
      const { detail, started } = await enrollment();
      if (!current()) {
        if (started) await ports.connector.cancelEnrollment().catch(() => undefined);
        return;
      }
      asking = {
        ...request,
        state: "approving",
        since: nowMs(),
        expiresAt: Date.parse(detail.expiresAt),
        startedEnrollment: started,
        sealed: request.channel.seal(
          JSON.stringify({
            hubOrigin: ports.hubOrigin,
            deviceCode: detail.deviceCode,
            fingerprint: detail.fingerprint,
          }),
        ),
      };
    } catch {
      if (current()) asking = { ...request, state: "failed" };
    }
  };

  const act = async (action: HubNearbyAction): Promise<HubNearbyState> => {
    settle();
    if (action.action === "answer") {
      const request = asking;
      if (request === null || request.id !== action.requestId || request.state !== "asking") {
        return read();
      }
      if (!action.accept) {
        if (refusedAddresses.size < MAX_REFUSED) refusedAddresses.add(request.address);
        asking = { ...request, state: "declined" };
        return read();
      }
      asking = { ...request, state: "adding" };
      void add(asking);
      return read();
    }
    if (action.action === "open") {
      openUntil = nowMs() + NEARBY_WINDOW_MS;
      refusedAddresses.clear();
      if (!busy()) asking = null;
    } else {
      openUntil = 0;
      if (asking !== null) takeBack(asking);
      asking = null;
    }
    await serialized(check);
    return read();
  };

  return {
    keepFindable: () => {
      standing = true;
      return serialized(check);
    },
    read,
    act,
    close: () => {
      closed = true;
      return serialized(check);
    },
  };
}
