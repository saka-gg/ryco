/**
 * nearbyResponder - Answers "which Ryco devices wait to be added here?" on the
 * local network (`docs/adding-devices.md`).
 *
 * It says nothing on its own: without a question it is one silent socket. A
 * question counts only from the same link as one of this machine's private
 * addresses, so an answer never leaves the network it was asked on, and both
 * one address and everybody together get only so many of them.
 *
 * @module nearby/nearbyResponder
 */
import { createSocket, type Socket } from "node:dgram";

import { isOnLocalNetwork, type LocalNetworkAddress } from "@ryco/shared/localNetworkAddresses";
import {
  encodeNearbyAnswer,
  MDNS_GROUP,
  MDNS_PORT,
  type NearbyAnnouncement,
  parseNearbyQuestion,
} from "@ryco/shared/nearbyDiscovery";

import { makeProofPacer } from "../hubConnector/directRouteIdentityProof.ts";

export interface NearbyResponder {
  /** Follows the machine's networks; binds again after an error. */
  readonly sync: (networks: ReadonlyArray<LocalNetworkAddress>) => Promise<void>;
  readonly close: () => Promise<void>;
}

export function createNearbyResponder(input: {
  /** What to answer now, or `null` for nothing. */
  readonly announcement: () => Promise<NearbyAnnouncement | null>;
  /** Test seam: another port than the real one. */
  readonly port?: number;
}): NearbyResponder {
  const port = input.port ?? MDNS_PORT;
  let networks: ReadonlyArray<LocalNetworkAddress> = [];
  let socket: Socket | null = null;
  let joined = new Set<string>();
  const pace = makeProofPacer({
    perAddressBurst: 5,
    perAddressRefillMs: 1_000,
    globalBurst: 20,
    globalRefillMs: 200,
  });

  const answer = async (on: Socket, message: Buffer, from: { address: string; port: number }) => {
    const network = networks.find((candidate) => isOnLocalNetwork(candidate, from.address));
    if (network === undefined) return;
    const question = parseNearbyQuestion(message);
    if (question === null || !pace(from.address)) return;
    const announcement = await input.announcement();
    if (announcement === null || socket !== on) return;
    // An asker that is no responder itself, or asks to be answered alone, is
    // answered alone (RFC 6762, sections 5.4 and 6.7).
    const direct = from.port !== port;
    if (direct || question.unicast) {
      const bytes = encodeNearbyAnswer(announcement, network.address, direct ? question : null);
      on.send(bytes, from.port, from.address, () => undefined);
      return;
    }
    on.setMulticastInterface(network.address);
    const bytes = encodeNearbyAnswer(announcement, network.address, null);
    on.send(bytes, port, MDNS_GROUP, () => undefined);
  };

  const shut = async () => {
    const open = socket;
    socket = null;
    joined = new Set();
    if (open !== null) await new Promise<void>((resolve) => open.close(() => resolve()));
  };

  const bind = () =>
    new Promise<Socket | null>((resolve) => {
      const created = createSocket({ type: "udp4", reuseAddr: true });
      created.once("error", () => {
        created.close();
        resolve(null);
      });
      // On the group's own address, so messages to this machine alone stay with
      // the system's responder. Windows binds no multicast address.
      created.bind({ port, address: process.platform === "win32" ? "0.0.0.0" : MDNS_GROUP }, () => {
        created.removeAllListeners("error");
        created.on("error", () => {
          if (socket === created) void shut();
        });
        created.on("message", (message, from) => {
          void answer(created, message, from).catch(() => undefined);
        });
        created.setMulticastTTL(255);
        // The app's own server keeps the process running, never this socket.
        created.unref();
        resolve(created);
      });
    });

  return {
    sync: async (next) => {
      networks = next;
      if (next.length === 0) {
        await shut();
        return;
      }
      socket ??= await bind();
      if (socket === null) return;
      const addresses = new Set(next.map((network) => network.address));
      for (const address of joined) {
        if (!addresses.has(address)) joined.delete(address);
      }
      for (const address of addresses) {
        if (joined.has(address)) continue;
        try {
          socket.addMembership(MDNS_GROUP, address);
          joined.add(address);
        } catch {
          // The network went away in between; the next check sees it.
        }
      }
    },
    close: shut,
  };
}
