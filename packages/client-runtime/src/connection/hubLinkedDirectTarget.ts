import type {
  AuthLinkedDirectAccess,
  EnvironmentId,
  ExecutionEnvironmentDescriptor,
} from "@ryco/contracts";
import type { NodeRouteKind } from "@ryco/contracts/node-routes";
import type { SavedEnvironmentLinkedAddress } from "@ryco/contracts/saved-environment";

import type { DirectRouteIdentityOutcome } from "./directRouteIdentity.ts";
import {
  directAddressAuthenticatesMachine,
  orderEnvironmentRoutes,
  routeReachForBaseUrl,
  type EnvironmentRoute,
} from "./environmentRoutes.ts";

/**
 * Where a Hub-linked grant's code may be redeemed (`hubLinkedDirectAccess.ts`).
 * A module of its own: only linking uses it, so it loads with the link code
 * and never with the app's first paint.
 */

/** What adding direct access to a Hub machine came to, on Desktop or the phone. */
export type HubLinkOutcome =
  | "linked"
  /** The owner paired this machine by hand; that pairing is left alone. */
  | "already-paired"
  /** The machine listens on loopback only. */
  | "no-direct-endpoint"
  /** The machine is older than the direct identity proof: it names no key to prove. */
  | "node-update-required"
  /** None of its addresses answered as the machine from this network. */
  | "unreachable";

/** What "Add direct access" reports. `null` once linked: the row then says so itself. */
export function describeHubLinkOutcome(
  label: string,
  outcome: HubLinkOutcome | "failed",
): string | null {
  switch (outcome) {
    case "linked":
      return null;
    case "already-paired":
      return `${label} is already paired directly on this device.`;
    case "no-direct-endpoint":
      return `${label} is on no network another device could reach it on directly.`;
    case "node-update-required":
      return `Update Ryco on ${label} first: this version can't prove which machine answers at its direct address.`;
    case "unreachable":
      return `None of ${label}'s addresses answered as ${label} from this network.`;
    case "failed":
      return `Direct access to ${label} could not be set up. Try again in a moment.`;
  }
}

/** Each endpoint probe; a slow LAN address must not hold up the relay connection. */
export const HUB_LINKED_DIRECT_ACCESS_PROBE_TIMEOUT_MS = 3_000;

export interface HubLinkedDirectTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly credential: string;
  /** The key the address proved; every later use of the link proves it again. */
  readonly nodeIdentityPublicKey: string;
  /** Every address of the machine this client may use, for the routes of its link. */
  readonly addresses: ReadonlyArray<SavedEnvironmentLinkedAddress>;
}

/**
 * The addresses of a grant whose transport names the machine: HTTPS and
 * Tailscale ones, and for a client that checks certificates by their
 * fingerprint the machine's local network ones. In the person's order.
 */
export function linkedAccessAddresses(
  access: Exclude<AuthLinkedDirectAccess, { readonly kind: "unavailable" }>,
  options?: {
    readonly pinsCertificates?: boolean;
    readonly order?: ReadonlyArray<NodeRouteKind>;
  },
): ReadonlyArray<SavedEnvironmentLinkedAddress> {
  const local = options?.pinsCertificates === true ? access.localNetwork : undefined;
  const addresses: ReadonlyArray<SavedEnvironmentLinkedAddress> = [
    ...(local?.addresses ?? []).map((address) => ({
      ...address,
      certificateSha256: local!.certificateSha256,
    })),
    ...access.endpoints.map(({ httpBaseUrl, wsBaseUrl }) => ({ httpBaseUrl, wsBaseUrl })),
  ];
  const byKey = new Map<string, SavedEnvironmentLinkedAddress>();
  const routes: EnvironmentRoute[] = [];
  for (const address of addresses) {
    const reach = routeReachForBaseUrl(address.httpBaseUrl);
    if (
      reach === null ||
      byKey.has(address.httpBaseUrl) ||
      !directAddressAuthenticatesMachine(address.httpBaseUrl)
    ) {
      continue;
    }
    byKey.set(address.httpBaseUrl, address);
    routes.push({
      kind: "direct",
      httpBaseUrl: address.httpBaseUrl,
      wsBaseUrl: address.wsBaseUrl,
      reach,
      expectedDescriptorId: access.environmentId,
    });
  }
  return orderEnvironmentRoutes(routes, options?.order).flatMap((route) =>
    route.kind === "direct" ? [byKey.get(route.httpBaseUrl)!] : [],
  );
}

/** Settles `null` after `timeoutMs`, aborting `controller`. */
function withTimeout<A>(
  run: (signal: AbortSignal) => Promise<A>,
  timeoutMs: number,
): Promise<A | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  return Promise.race([run(controller.signal), timedOut]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * The first address in the person's order whose transport names the machine
 * ({@link linkedAccessAddresses}), that answers with the node's own
 * direct environment id, and then proves it holds the node identity key the
 * grant named: the same node, not merely something listening there or a copy
 * of its public descriptor. `null` when none does, and always for a grant from
 * a node older than the proof (it names no key), so its code is never sent
 * anywhere. Plain LAN and public addresses are never probed: no route uses them.
 */
export async function resolveHubLinkedDirectTarget(input: {
  readonly access: Extract<AuthLinkedDirectAccess, { readonly kind: "issued" }>;
  readonly fetchDescriptor: (httpBaseUrl: string) => Promise<ExecutionEnvironmentDescriptor>;
  readonly proveIdentity: (input: {
    readonly httpBaseUrl: string;
    readonly environmentId: EnvironmentId;
    readonly nodeIdentityPublicKey: string;
    readonly signal: AbortSignal;
  }) => Promise<DirectRouteIdentityOutcome>;
  /**
   * Makes the platform accept these addresses' certificates by their
   * fingerprints. Absent, the machine's local network addresses are left out.
   */
  readonly pinCertificates?: (
    addresses: ReadonlyArray<SavedEnvironmentLinkedAddress>,
  ) => Promise<void>;
  readonly order?: ReadonlyArray<NodeRouteKind>;
  readonly timeoutMs?: number;
}): Promise<HubLinkedDirectTarget | null> {
  const nodeIdentityPublicKey = input.access.nodeIdentityPublicKey;
  if (nodeIdentityPublicKey === undefined) return null;
  const timeoutMs = input.timeoutMs ?? HUB_LINKED_DIRECT_ACCESS_PROBE_TIMEOUT_MS;
  const addresses = linkedAccessAddresses(input.access, {
    pinsCertificates: input.pinCertificates !== undefined,
    ...(input.order === undefined ? {} : { order: input.order }),
  });
  await input.pinCertificates?.(
    addresses.filter((address) => address.certificateSha256 !== undefined),
  );
  // Asked at once, taken in order: the silent ones cost one timeout, not one each.
  const answers = addresses.map((address) =>
    withTimeout(() => input.fetchDescriptor(address.httpBaseUrl), timeoutMs).catch(() => null),
  );
  for (const [index, endpoint] of addresses.entries()) {
    try {
      const descriptor = await answers[index];
      if (descriptor?.environmentId !== input.access.environmentId) continue;
      const proof = await withTimeout(
        (signal) =>
          input.proveIdentity({
            httpBaseUrl: endpoint.httpBaseUrl,
            environmentId: input.access.environmentId,
            nodeIdentityPublicKey,
            signal,
          }),
        timeoutMs,
      );
      if (proof !== "proven") continue;
      return {
        environmentId: input.access.environmentId,
        label: input.access.label,
        httpBaseUrl: endpoint.httpBaseUrl,
        wsBaseUrl: endpoint.wsBaseUrl,
        credential: input.access.credential,
        nodeIdentityPublicKey,
        addresses,
      };
    } catch {
      // Unreachable from here: try the next one.
    }
  }
  return null;
}
