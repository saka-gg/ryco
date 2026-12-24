/**
 * NodeLinks - creating, listing and removing this node's links, and the RPC
 * connections its outbound links open to their targets (`docs/linked-nodes.md`).
 *
 * Inbound (this node is the target): `prepareInbound` records the link and
 * mints a one-time credential whose session carries the subject
 * `node-link:<linkId>`. `ServerAuth` gives that session the inbound link's
 * role on every authentication; `removeInbound` revokes its pairing, which
 * also closes its live sockets.
 *
 * Outbound (this node acts): `addOutbound` checks that the invite's address
 * answers as the node the invite names, redeems the credential there and keeps
 * the session in the secret store. `withPeer` lends a pooled RPC client for a
 * link, connecting on first use (trying the last address that worked first),
 * renewing the session once a week, and closing it after a minute unused.
 *
 * Through the Hub ("Through the Hub" in the doc): `prepareOutbound` makes the
 * link's key before the target is asked for its invite, the target pins it
 * (`prepareInbound`'s `peerLinkKey`) and answers its own Hub identity in the
 * invite (`hub`), and `addOutbound` keeps both. A link then also reaches its
 * target through the Hub's relay when no address answers, or only that way
 * when none ever did.
 *
 * @module NodeLinks
 */
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts";
import {
  NODE_LINK_INVITE_TTL_MINUTES,
  NODE_LINK_MAX_PER_DIRECTION,
  type NodeLinkEndpoint,
  type NodeLinkHubPin,
  type NodeLinkId,
  type NodeLinkInbound,
  type NodeLinkInvite,
  type NodeLinkOutbound,
  NodeLinkRpcError,
  type NodeLinkTransport,
  nodeLinkSessionSubject,
} from "@ryco/contracts/node-links";
import {
  Cause,
  Clock,
  Data,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Ref,
  Schedule,
  Scope,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import { RpcClient } from "effect/rpc";

import { linkedDirectAccessEndpoints } from "../auth/linkedDirectAccess.ts";
import { BootstrapCredentialService } from "../auth/Services/BootstrapCredentialService.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import type { CliRemoteEndpoint } from "../cliRemote/remotes.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { AdvertisedEndpointRegistry } from "../remote/Services/AdvertisedEndpointRegistry.ts";
import { NodeLinkHub } from "./NodeLinkHub.ts";
import {
  forkNodeLinkRenewal,
  NODE_LINK_SESSION_RENEW_AFTER,
  NodeLinks,
  type NodeLinkRpcClient,
  type NodeLinksShape,
} from "./NodeLinksService.ts";
import { removeInboundLinks } from "./inboundLinkRemoval.ts";
import { NodeLinkKeyStore, type NodeLinkKeyStoreError } from "./NodeLinkKeyStore.ts";
import { nodeLinkKeyBytes } from "./nodeLinkKeys.ts";
import type { NodeLinkHubConnectInput } from "./nodeLinkRelayClient.ts";
import {
  NodeLinkStore,
  type NodeLinkStoreError,
  type StoredOutboundLink,
} from "./NodeLinkStore.ts";

/** A pooled connection nobody used for this long is closed. */
export const NODE_LINK_IDLE_CLOSE_AFTER = Duration.minutes(1);
/** How long one address may take to answer before the next is tried. */
const ENDPOINT_TIMEOUT = Duration.seconds(8);
/** Allow the normal eight-second RPC heartbeat some jitter before checking on reuse. */
const PROBE_AFTER_MS = 12_000;
const PROBE_TIMEOUT = Duration.seconds(3);
/** After direct addresses failed, prefer a working relay briefly. */
const DIRECT_RECHECK_AFTER = Duration.minutes(5);

const linkError = (reason: NodeLinkRpcError["reason"], message: string) =>
  new NodeLinkRpcError({ reason, message });

const storageFailure = (error: NodeLinkStoreError | NodeLinkKeyStoreError) =>
  linkError("storage", error.detail);

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const toView = (link: StoredOutboundLink): NodeLinkOutbound => {
  const { endpoints: _endpoints, sessionRenewedAt: _renewed, hub: _hub, ...view } = link;
  return view;
};

const sameEndpoint = (left: NodeLinkEndpoint, right: NodeLinkEndpoint) =>
  left.httpBaseUrl === right.httpBaseUrl && left.wsBaseUrl === right.wsBaseUrl;

const uniqueEndpoints = (endpoints: Iterable<NodeLinkEndpoint>): Array<NodeLinkEndpoint> => {
  const kept: Array<NodeLinkEndpoint> = [];
  for (const endpoint of endpoints) {
    if (!kept.some((existing) => sameEndpoint(existing, endpoint))) kept.push(endpoint);
  }
  return kept;
};

/*
 * The remote clients (client-runtime's connection module, the RPC client, the relay engine) load
 * with the first link call, never on the `serve` path: most nodes have no links.
 */
const remoteApi = async (baseOrigin: string) => {
  const { createRemoteEnvironmentApi } = await import("@ryco/client-runtime/connection");
  return createRemoteEnvironmentApi(
    {
      fetch: (url, init) =>
        globalThis.fetch(
          url,
          init === undefined ? undefined : (init as RequestInit),
        ) as Promise<Response>,
    },
    baseOrigin,
  );
};

/** A request to another node that failed or did not answer in time. */
class NodeLinkRequestError extends Data.TaggedError("NodeLinkRequestError")<{
  readonly message: string;
}> {}

const tryPromise = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new NodeLinkRequestError({ message: describeCause(cause) }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ENDPOINT_TIMEOUT,
      orElse: () => Effect.fail(new NodeLinkRequestError({ message: "timed out" })),
    }),
  );

/** A call failed because the socket under it broke, not because the target refused it. */
const isBrokenSocket = (cause: Cause.Cause<unknown>): boolean => {
  const failure: unknown = Cause.squash(cause);
  return (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    failure._tag === "RpcClientError"
  );
};

/** The socket protocol reports open and disconnect through the connection hooks. */
type Dial<E> = Effect.Effect<NodeLinkRpcClient, E, Scope.Scope | RpcClient.ConnectionHooks>;

/** How a link connects to its target and renews its session there; tests replace them. */
export interface NodeLinkConnectors {
  /** A new session token for `token` at `endpoint`. */
  readonly rotate: (
    endpoint: NodeLinkEndpoint,
    token: string,
  ) => Effect.Effect<string, { readonly message: string }>;
  readonly direct: (endpoint: CliRemoteEndpoint) => Dial<Error>;
  readonly hub: (input: NodeLinkHubConnectInput) => Dial<NodeLinkRpcError>;
}

const defaultConnectors: NodeLinkConnectors = {
  rotate: (endpoint, token) =>
    tryPromise(async (signal) =>
      (await remoteApi(endpoint.httpBaseUrl)).rotateRemoteBearerSession({
        httpBaseUrl: endpoint.httpBaseUrl,
        bearerToken: token,
        signal,
      }),
    ).pipe(Effect.map((renewed) => renewed.sessionToken)),
  direct: (endpoint) =>
    Effect.promise(() => import("../cliRemote/remotes.ts")).pipe(
      Effect.flatMap(({ connectCliRemote }) => connectCliRemote(endpoint)),
    ),
  hub: (input) =>
    Effect.promise(() => import("./nodeLinkRelayClient.ts")).pipe(
      Effect.flatMap(({ connectNodeLinkThroughHub }) => connectNodeLinkThroughHub(input)),
    ),
};

interface LinkSocket {
  readonly client: NodeLinkRpcClient;
  readonly disconnected: () => boolean;
  readonly responsive: Effect.Effect<boolean>;
}

/**
 * Both transports use a one-shot RPC socket. Constructing the client starts its reader
 * asynchronously, before the socket is necessarily open. Wait for the reader so a failed
 * direct upgrade can still fall back to the Hub before handing any call to the client.
 * The transport knows it disconnected even if no RPC was in flight or the caller mapped
 * the RPC error to its own type. Keep that fact on this socket alone.
 */
const openSocket = <E>(dial: Dial<E>) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<boolean>();
    let disconnected = false;
    const clock = yield* Clock.Clock;
    let lastResponseMs = clock.currentTimeMillisUnsafe();
    const responded = Effect.sync(() => {
      lastResponseMs = clock.currentTimeMillisUnsafe();
    });
    const client = yield* dial.pipe(
      Effect.provideService(RpcClient.ConnectionHooks, {
        onConnect: responded.pipe(Effect.andThen(Deferred.succeed(ready, true)), Effect.asVoid),
        onPong: responded,
        onDisconnect: Effect.sync(() => {
          disconnected = true;
        }).pipe(Effect.andThen(Deferred.succeed(ready, false)), Effect.asVoid),
      }),
    );
    const opened = yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: ENDPOINT_TIMEOUT,
        orElse: () => Effect.fail(linkError("unreachable", "The socket did not open in time.")),
      }),
    );
    if (!opened || disconnected) {
      return yield* linkError("unreachable", "The connection closed before it was ready.");
    }
    // After sleep the reader can still be open while the network route is gone. Check it
    // under the opening lock, before handing it a possibly non-repeatable request. An empty
    // shells read returns only the projection sequence, even on a large node.
    const responsive = Effect.gen(function* () {
      const elapsed = clock.currentTimeMillisUnsafe() - lastResponseMs;
      if (elapsed >= 0 && elapsed < PROBE_AFTER_MS) return true;
      const answered = yield* client[ORCHESTRATION_WS_METHODS.getThreadShells]({
        threadIds: [],
      }).pipe(
        Effect.match({
          onSuccess: () => true,
          // An application error also confirms the route still works.
          onFailure: (error) => error._tag !== "RpcClientError",
        }),
        // The socket protocol can also surface a failed write as a defect when a
        // close races the probe. Retire this lease rather than strand a counted user.
        Effect.catchDefect(() => Effect.succeed(false)),
        Effect.timeoutOrElse({ duration: PROBE_TIMEOUT, orElse: () => Effect.succeed(false) }),
      );
      if (answered) yield* responded;
      return answered && !disconnected;
    });
    return { client, disconnected: () => disconnected, responsive } satisfies LinkSocket;
  });

type HubAttempt =
  | { readonly ok: true; readonly socket: LinkSocket; readonly scope: Scope.Closeable }
  | {
      readonly ok: false;
      readonly problem: string;
      /** `rejected`: trying again will not help until the link changes. */
      readonly reason: "unreachable" | "rejected";
    };

const hubProblem = (problem: string, reason: "unreachable" | "rejected"): HubAttempt => ({
  ok: false,
  problem,
  reason,
});

interface PooledConnection extends LinkSocket {
  readonly transport: NodeLinkTransport;
  /** Unique per connection: how the pool tells one connection of a link from the next. */
  readonly scope: Scope.Closeable;
  readonly users: number;
  readonly lastUsedMs: number;
}

interface PoolState {
  /** Each link's connection new callers share. */
  readonly live: ReadonlyMap<NodeLinkId, PooledConnection>;
  /** Broken or removed connections still in use; each closes when its last user is done. */
  readonly draining: ReadonlySet<PooledConnection>;
}

/** Connections to close, and the pool after the change. */
type PoolStep = readonly [ReadonlyArray<PooledConnection>, PoolState];

interface LinkBackoff {
  readonly reason: BackoffReason;
  readonly untilMs: number;
  readonly delayMs: number;
  readonly message: string;
}

type BackoffReason = "unreachable" | "rejected";

/**
 * After a link failed, the next attempt waits this long, doubling to the max: briefly when the
 * target could not be reached, longer when it (or the Hub) refused the link, which only a change
 * to the link fixes.
 */
const BACKOFF: Readonly<
  Record<BackoffReason, { readonly initialMs: number; readonly maxMs: number }>
> = {
  unreachable: { initialMs: 15_000, maxMs: 5 * 60_000 },
  rejected: { initialMs: 60_000, maxMs: 30 * 60_000 },
};

/** Everything links are made of: their stores, the Hub meeting point, and this node's auth. */
export type NodeLinksRequirements =
  | NodeLinkStore
  | NodeLinkKeyStore
  | NodeLinkHub
  | ServerEnvironment
  | AdvertisedEndpointRegistry
  | BootstrapCredentialService
  | SessionCredentialService
  | Scope.Scope;

export const makeNodeLinksWith = (
  connectors: NodeLinkConnectors = defaultConnectors,
): Effect.Effect<NodeLinksShape, never, NodeLinksRequirements> =>
  Effect.gen(function* () {
    const store = yield* NodeLinkStore;
    const keys = yield* NodeLinkKeyStore;
    const hub = yield* NodeLinkHub;
    const environment = yield* ServerEnvironment;
    const endpointsRegistry = yield* AdvertisedEndpointRegistry;
    const bootstrapCredentials = yield* BootstrapCredentialService;
    const sessions = yield* SessionCredentialService;

    const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

    const list: NodeLinksShape["list"] = Effect.all({
      outbound: store.listOutbound.pipe(Effect.map((links) => links.map(toView))),
      inbound: store.listInbound,
    });

    /** Ends every pairing a link holds here; their sockets close with them. */
    const revokeLinkSessions = (linkId: NodeLinkId) =>
      sessions.listActive().pipe(
        Effect.flatMap((active) =>
          Effect.forEach(
            active.filter((session) => session.subject === nodeLinkSessionSubject(linkId)),
            (session) => sessions.revoke(session.sessionId),
            { discard: true },
          ),
        ),
        Effect.mapError((error) => linkError("storage", error.message)),
      );

    /** This node's identity on its Hub as an acting node pins it; null without a Hub. */
    const readHubPin: Effect.Effect<NodeLinkHubPin | null> = Effect.suspend(() => {
      const access = hub.access();
      if (access === null) return Effect.succeed(null);
      return Effect.tryPromise(() => access.readPin()).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("node-links.hub-pin-unavailable", { cause: describeCause(cause) }).pipe(
            Effect.as(null),
          ),
        ),
      );
    });

    const prepareOutbound: NodeLinksShape["prepareOutbound"] = (input) =>
      keys.prepare(input.linkId).pipe(
        Effect.mapError(storageFailure),
        Effect.map((linkKey) => ({ linkId: input.linkId, linkKey })),
      );

    const prepareInbound: NodeLinksShape["prepareInbound"] = (input) =>
      Effect.gen(function* () {
        const descriptor = yield* environment.getDescriptor;
        if (input.peerEnvironmentId === descriptor.environmentId) {
          return yield* linkError("self", "A node cannot be linked to itself.");
        }
        if (input.peerLinkKey !== undefined && nodeLinkKeyBytes(input.peerLinkKey) === null) {
          return yield* linkError("rejected", "The acting node's link key is not a valid key.");
        }
        const existing = yield* store.listInbound;
        const others = existing.filter((link) => link.linkId !== input.linkId);
        if (others.length >= NODE_LINK_MAX_PER_DIRECTION) {
          return yield* linkError(
            "limit",
            `This node already has ${NODE_LINK_MAX_PER_DIRECTION} incoming links; remove one first.`,
          );
        }
        // An older link from the same node keeps working until this one is redeemed, which
        // supersedes it (`ServerAuth`): a relink that fails half-way leaves the old link intact.
        yield* revokeLinkSessions(input.linkId);
        const inbound: NodeLinkInbound = {
          linkId: input.linkId,
          peerEnvironmentId: input.peerEnvironmentId,
          peerLabel: input.peerLabel,
          role: input.role,
          ...(input.peerLinkKey === undefined ? {} : { peerLinkKey: input.peerLinkKey }),
          createdAt: yield* nowIso,
        };
        yield* store.putInbound(inbound).pipe(Effect.mapError(storageFailure));
        // A channel opened for what the link was before (another key) ends with it.
        hub.closeChannels(input.linkId);
        const issued = yield* bootstrapCredentials
          .issueOneTimeToken({
            ttl: Duration.minutes(NODE_LINK_INVITE_TTL_MINUTES),
            role: "client",
            subject: nodeLinkSessionSubject(input.linkId),
            label: `Linked node: ${input.peerLabel}`.slice(0, 120),
          })
          .pipe(Effect.mapError((error) => linkError("storage", error.message)));
        const advertised = linkedDirectAccessEndpoints(yield* endpointsRegistry.list);
        // A Hub channel must prove the key pinned by this inbound link. Without
        // it, even an acting node with a pending key can only redeem directly.
        const hubPin = inbound.peerLinkKey === undefined ? null : yield* readHubPin;
        return {
          linkId: input.linkId,
          environmentId: descriptor.environmentId,
          label: descriptor.label.slice(0, 120),
          role: input.role,
          credential: issued.credential,
          endpoints: uniqueEndpoints(
            advertised.map((endpoint) => ({
              httpBaseUrl: endpoint.httpBaseUrl,
              wsBaseUrl: endpoint.wsBaseUrl,
            })),
          ).slice(0, 16),
          ...(hubPin === null ? {} : { hub: hubPin }),
          expiresAt: DateTime.formatIso(issued.expiresAt),
        } satisfies NodeLinkInvite;
      });

    const removeInbound: NodeLinksShape["removeInbound"] = (linkId) =>
      removeInboundLinks({ store, sessions, hub }, [linkId]).pipe(
        Effect.mapError((error) =>
          error._tag === "NodeLinkStoreError"
            ? storageFailure(error)
            : linkError("storage", error.message),
        ),
      );

    /** The first address that answers as the invite's node; fails when none does. */
    const findEndpoint = (
      invite: NodeLinkInvite,
      candidates: ReadonlyArray<NodeLinkEndpoint>,
    ): Effect.Effect<NodeLinkEndpoint, NodeLinkRpcError> =>
      Effect.gen(function* () {
        const problems: Array<string> = [];
        for (const endpoint of candidates) {
          const descriptor = yield* tryPromise(async (signal) =>
            (await remoteApi(endpoint.httpBaseUrl)).fetchRemoteEnvironmentDescriptor({
              httpBaseUrl: endpoint.httpBaseUrl,
              signal,
            }),
          ).pipe(
            Effect.catch((cause) => {
              problems.push(`${endpoint.httpBaseUrl}: ${describeCause(cause)}`);
              return Effect.succeed(null);
            }),
          );
          if (descriptor === null) continue;
          if (descriptor.environmentId !== invite.environmentId) {
            problems.push(`${endpoint.httpBaseUrl} is another node (${descriptor.label})`);
            continue;
          }
          return endpoint;
        }
        return yield* linkError(
          candidates.length > 0 && problems.every((problem) => problem.includes("another node"))
            ? "identity-mismatch"
            : "unreachable",
          candidates.length === 0
            ? `${invite.label} advertises no address this node could reach.`
            : `This node cannot reach ${invite.label}: ${problems.join("; ")}`.slice(0, 900),
        );
      });

    const addOutbound: NodeLinksShape["addOutbound"] = (input) =>
      Effect.gen(function* () {
        const { invite } = input;
        const ownId = yield* environment.getEnvironmentId;
        if (invite.environmentId === ownId) {
          return yield* linkError("self", "A node cannot be linked to itself.");
        }
        const existing = yield* store.listOutbound;
        const others = existing.filter((link) => link.linkId !== invite.linkId);
        if (others.length >= NODE_LINK_MAX_PER_DIRECTION) {
          return yield* linkError(
            "limit",
            `This node already has ${NODE_LINK_MAX_PER_DIRECTION} outgoing links; remove one first.`,
          );
        }
        const candidates = uniqueEndpoints([...invite.endpoints, ...(input.extraEndpoints ?? [])]);
        // Through the Hub: the target is on this node's Hub (one Hub routes between its own
        // nodes only) and answered the identity this link pins.
        const access = hub.access();
        const hubPin =
          invite.hub !== undefined && access !== null && access.hubOrigin === invite.hub.hubOrigin
            ? invite.hub
            : null;
        const direct = yield* findEndpoint(invite, candidates).pipe(
          Effect.flatMap((endpoint) =>
            tryPromise(async () =>
              (await remoteApi(endpoint.httpBaseUrl)).bootstrapRemoteBearerSession({
                httpBaseUrl: endpoint.httpBaseUrl,
                credential: invite.credential,
              }),
            ).pipe(
              Effect.mapError((cause) =>
                linkError(
                  "rejected",
                  `${invite.label} did not accept the link: ${describeCause(cause)}`.slice(0, 900),
                ),
              ),
              Effect.map((session) => ({ endpoint, sessionToken: session.sessionToken })),
            ),
          ),
          // A target no address of which answers is still linked through the Hub, when it can be.
          // A refusal is a refusal on every transport: the target answered and said no.
          Effect.catch((error) =>
            hubPin !== null && error.reason === "unreachable"
              ? Effect.succeed(null)
              : Effect.fail(error),
          ),
        );
        // The key `prepareOutbound` made for this link, kept now that the link is made. Without
        // one, the target pinned none either: the link stays direct.
        const linkKey =
          hubPin === null
            ? null
            : yield* keys.commit(invite.linkId).pipe(
                Effect.catch((error) =>
                  direct === null
                    ? Effect.fail(storageFailure(error))
                    : Effect.logWarning("node-links.link-key-unavailable", {
                        detail: error.detail,
                      }).pipe(Effect.as(null)),
                ),
              );
        if (direct === null && linkKey === null) {
          return yield* linkError(
            "unreachable",
            `This node cannot reach ${invite.label} directly, and the link has no key for the Hub; link the nodes again from an app.`,
          );
        }
        const transports: Array<NodeLinkTransport> = [
          ...(direct === null ? [] : (["direct"] as const)),
          ...(linkKey === null ? [] : (["hub"] as const)),
        ];
        const now = yield* nowIso;
        const link: StoredOutboundLink = {
          linkId: invite.linkId,
          peerEnvironmentId: invite.environmentId,
          peerLabel: invite.label,
          role: invite.role,
          agentWrites: input.agentWrites,
          transports,
          ...(direct === null
            ? {}
            : { endpoint: direct.endpoint, connectedVia: "direct" as const, lastConnectedAt: now }),
          createdAt: now,
          endpoints:
            direct === null
              ? candidates
              : [
                  direct.endpoint,
                  ...candidates.filter((entry) => !sameEndpoint(entry, direct.endpoint)),
                ],
          sessionRenewedAt: now,
          ...(linkKey === null || hubPin === null ? {} : { hub: hubPin }),
        };
        // One link per target: the new one replaces an older link to the same node.
        for (const old of others.filter(
          (entry) => entry.peerEnvironmentId === invite.environmentId,
        )) {
          yield* removeOutbound(old.linkId);
        }
        yield* withOpening(
          invite.linkId,
          retirePooled(invite.linkId).pipe(
            Effect.andThen(store.putOutbound(link, direct?.sessionToken ?? null)),
            Effect.mapError(storageFailure),
          ),
        );
        return toView(link);
      });

    const updateOutbound: NodeLinksShape["updateOutbound"] = (input) =>
      store
        .updateOutbound(input.linkId, (link) => ({ ...link, agentWrites: input.agentWrites }))
        .pipe(
          // Changing a link is also how its owner asks for it to be tried again now.
          Effect.tap(() => Effect.sync(() => backoffs.delete(input.linkId))),
          Effect.mapError(storageFailure),
          Effect.flatMap((link) =>
            link === null
              ? Effect.fail(linkError("not-found", "There is no such link on this node."))
              : Effect.succeed(toView(link)),
          ),
        );

    // ── Connections ────────────────────────────────────────────────────────────────────────────
    //
    // `pool` holds each link's live connection and the broken or removed ones still in use
    // (`draining`). Every change is one `Ref.modify`: a connection is counted, released, retired
    // and closed only as the state holds it at that moment, never from an older snapshot.

    const pool = yield* Ref.make<PoolState>({ live: new Map(), draining: new Set() });
    // One opening at a time per link; links never wait on each other.
    const openings = new Map<NodeLinkId, Semaphore.Semaphore>();
    const openingFor = (linkId: NodeLinkId) =>
      Effect.sync(() => {
        const existing = openings.get(linkId);
        if (existing) return existing;
        const created = Semaphore.makeUnsafe(1);
        openings.set(linkId, created);
        return created;
      });
    // A link that could not be reached is not tried again before its backoff ends: callers that
    // ask for it meanwhile (the completion-return scan) fail at once instead of waiting.
    const backoffs = new Map<NodeLinkId, LinkBackoff>();
    const retryDirectAt = new Map<NodeLinkId, number>();

    const closeConnection = (connection: PooledConnection) =>
      Scope.close(connection.scope, Exit.void);
    const closeAll = (connections: ReadonlyArray<PooledConnection>) =>
      Effect.forEach(connections, closeConnection, { discard: true });

    /** Runs `effect` holding the link's lock: no connection of the link opens meanwhile. */
    const withOpening = <A, E>(linkId: NodeLinkId, effect: Effect.Effect<A, E>) =>
      Effect.flatMap(openingFor(linkId), (opening) => opening.withPermits(1)(effect));

    /**
     * Takes the link's live connection out of the pool; it closes once nobody uses it. Call it
     * holding the link's lock (`withOpening`), with the change to the link, so that a connection
     * being opened meanwhile cannot land in the pool after it.
     */
    const retirePooled = (linkId: NodeLinkId) =>
      Ref.modify(pool, (current): PoolStep => {
        const connection = current.live.get(linkId);
        if (connection === undefined) return [[], current] as const;
        const live = new Map(current.live);
        live.delete(linkId);
        if (connection.users <= 0) return [[connection], { ...current, live }] as const;
        const draining = new Set(current.draining).add(connection);
        return [[], { live, draining }] as const;
      }).pipe(
        Effect.flatMap(closeAll),
        Effect.andThen(
          Effect.sync(() => {
            backoffs.delete(linkId);
            retryDirectAt.delete(linkId);
          }),
        ),
      );

    const removeOutbound: NodeLinksShape["removeOutbound"] = (linkId) =>
      withOpening(
        linkId,
        Effect.gen(function* () {
          const link = yield* store.getOutbound(linkId);
          yield* retirePooled(linkId);
          const removed = yield* store.removeOutbound(linkId).pipe(Effect.mapError(storageFailure));
          // Only a link through the Hub has a key: others never open the protected store.
          if (link?.transports.includes("hub") === true) {
            yield* keys.remove(linkId).pipe(Effect.mapError(storageFailure));
          }
          return removed;
        }),
      );

    const recordFailure = (linkId: NodeLinkId, message: string) =>
      store
        .updateOutbound(linkId, (link) => ({ ...link, lastError: message.slice(0, 500) }))
        .pipe(Effect.ignore);

    /**
     * Renews the link's session at one of its addresses: a new token in the secret store, and the
     * time it was renewed. Fails with why, in words; the old session stays until it expires.
     */
    const renewSession = (link: StoredOutboundLink, token: string, endpoint: NodeLinkEndpoint) =>
      Effect.gen(function* () {
        const renewed = yield* connectors
          .rotate(endpoint, token)
          .pipe(
            Effect.mapError(
              (cause) =>
                `Could not renew the link's session at ${endpoint.httpBaseUrl}: ${cause.message}`,
            ),
          );
        yield* store
          .writeOutboundToken(link.linkId, renewed)
          .pipe(Effect.mapError((error) => error.detail));
        const now = yield* nowIso;
        yield* store
          .updateOutbound(link.linkId, (current) => ({ ...current, sessionRenewedAt: now }))
          .pipe(Effect.mapError((error) => error.detail));
        return renewed;
      });

    const sessionDue = (link: StoredOutboundLink) =>
      Effect.map(Clock.currentTimeMillis, (nowMs) => {
        const renewedAtMs = Date.parse(link.sessionRenewedAt);
        return (
          !Number.isFinite(renewedAtMs) ||
          nowMs - renewedAtMs > Duration.toMillis(NODE_LINK_SESSION_RENEW_AFTER)
        );
      });

    /** The token to connect with, renewed first when it is due and the renewal works. */
    const currentToken = (link: StoredOutboundLink, endpoint: NodeLinkEndpoint) =>
      Effect.gen(function* () {
        const token = yield* store
          .readOutboundToken(link.linkId)
          .pipe(Effect.mapError(storageFailure));
        if (token === null) {
          return yield* linkError("not-found", `The link to ${link.peerLabel} has no session.`);
        }
        if (!(yield* sessionDue(link))) return token;
        // A failed renewal still connects with the old session; the renewer records it.
        return yield* renewSession(link, token, endpoint).pipe(Effect.orElseSucceed(() => token));
      });

    /**
     * Renews every direct session older than `NODE_LINK_SESSION_RENEW_AFTER` (sessions last 30
     * days), so a link nobody used for weeks does not quietly expire. A renewal that fails at
     * every address is recorded on the link; the next run tries again.
     */
    const renewDueSessions: Effect.Effect<void> = Effect.gen(function* () {
      const links = yield* store.listOutbound;
      for (const link of links) {
        if (!link.transports.includes("direct") || !(yield* sessionDue(link))) continue;
        const opening = yield* openingFor(link.linkId);
        yield* opening.withPermits(1)(
          Effect.gen(function* () {
            // Read again under the lock: a connection may just have renewed it.
            const current = yield* store.getOutbound(link.linkId);
            if (current === null || !(yield* sessionDue(current))) return;
            const token = yield* store
              .readOutboundToken(current.linkId)
              .pipe(Effect.orElseSucceed(() => null));
            if (token === null) return;
            const problems: Array<string> = [];
            for (const endpoint of uniqueEndpoints([
              ...(current.endpoint === undefined ? [] : [current.endpoint]),
              ...current.endpoints,
            ])) {
              const renewed = yield* renewSession(current, token, endpoint).pipe(
                Effect.match({
                  onFailure: (problem) => {
                    problems.push(problem);
                    return false;
                  },
                  onSuccess: () => true,
                }),
              );
              if (renewed) return;
            }
            yield* recordFailure(
              current.linkId,
              problems.length > 0
                ? problems.join("; ")
                : `Could not renew the link's session: ${current.peerLabel} has no address.`,
            );
          }),
        );
      }
    });

    /** The link's connection through the Hub, or why there is none, in words. */
    const connectThroughHub = (link: StoredOutboundLink): Effect.Effect<HubAttempt> =>
      Effect.gen(function* () {
        const pin = link.hub;
        const access = hub.access();
        if (pin === undefined) {
          return hubProblem(
            `${link.peerLabel} pinned no Hub identity; link the nodes again.`,
            "rejected",
          );
        }
        if (access === null) {
          return hubProblem(
            `Cannot reach ${link.peerLabel} through the Hub: this node is not connected to a Hub.`,
            "unreachable",
          );
        }
        const privateKey = yield* keys.read(link.linkId).pipe(
          Effect.map((key): Uint8Array | string | null => key),
          Effect.catch((error) => Effect.succeed(error.detail)),
        );
        if (typeof privateKey === "string") {
          return hubProblem(
            `Cannot reach ${link.peerLabel} through the Hub: the link's key is unavailable (${privateKey}).`,
            "unreachable",
          );
        }
        if (privateKey === null) {
          return hubProblem(
            `Cannot reach ${link.peerLabel} through the Hub: this node lost the link's key; link the nodes again.`,
            "rejected",
          );
        }
        const scope = yield* Scope.make();
        return yield* openSocket(
          connectors.hub({
            linkId: link.linkId,
            peerLabel: link.peerLabel,
            pin,
            privateKeyPkcs8: privateKey,
            access,
            onPinUpdated: (identityFingerprint) =>
              Effect.runFork(
                store
                  .updateOutbound(link.linkId, (current) =>
                    current.hub === undefined
                      ? current
                      : { ...current, hub: { ...current.hub, identityFingerprint } },
                  )
                  .pipe(Effect.ignore),
              ),
          }),
        ).pipe(
          Scope.provide(scope),
          Effect.map((socket) => ({ ok: true, socket, scope }) as HubAttempt),
          Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
          Effect.catch((error: NodeLinkRpcError) =>
            Effect.succeed(
              hubProblem(error.message, error.reason === "rejected" ? "rejected" : "unreachable"),
            ),
          ),
          Effect.ensuring(Effect.sync(() => privateKey.fill(0))),
        );
      });

    const openConnection = (linkId: NodeLinkId, silentTransport?: NodeLinkTransport) =>
      Effect.gen(function* () {
        const link = yield* store.getOutbound(linkId);
        if (link === null) {
          return yield* linkError("not-found", "There is no such link on this node.");
        }
        const candidates = link.transports.includes("direct")
          ? uniqueEndpoints([
              ...(link.endpoint === undefined ? [] : [link.endpoint]),
              ...link.endpoints,
            ])
          : [];
        const problems: Array<string> = [];
        const connected = (transport: NodeLinkTransport, endpoint: NodeLinkEndpoint | null) =>
          Effect.gen(function* () {
            const now = yield* nowIso;
            yield* store
              .updateOutbound(linkId, (current) => {
                const { lastError: _cleared, ...rest } = current;
                return {
                  ...rest,
                  ...(endpoint === null ? {} : { endpoint }),
                  connectedVia: transport,
                  lastConnectedAt: now,
                };
              })
              .pipe(Effect.ignore);
          });
        const hasHub = link.transports.includes("hub");
        const startedAt = yield* Clock.currentTimeMillis;
        const preferHub =
          hasHub &&
          (silentTransport === "direct" ||
            (silentTransport !== "hub" && (retryDirectAt.get(linkId) ?? 0) > startedAt));
        let hubRefused = false;
        let triedHub = false;
        const tryHub = Effect.gen(function* () {
          triedHub = true;
          const viaHub = yield* connectThroughHub(link);
          if (viaHub.ok) {
            yield* connected("hub", null);
            if (candidates.length > 0 && (!preferHub || silentTransport === "direct")) {
              retryDirectAt.set(
                linkId,
                (yield* Clock.currentTimeMillis) + Duration.toMillis(DIRECT_RECHECK_AFTER),
              );
            }
            return { ...viaHub.socket, scope: viaHub.scope, transport: "hub" as const };
          }
          problems.push(viaHub.problem);
          hubRefused = viaHub.reason === "rejected";
          return null;
        });
        // A laptop can stay off the LAN across many idle pool closes. Don't spend another
        // full timeout per address each time. If the relay fails, still try direct immediately.
        if (preferHub) {
          const opened = yield* tryHub;
          if (opened !== null) return opened;
        }
        for (const endpoint of candidates) {
          // A laptop may advertise several unreachable addresses. Give the relay a turn
          // after one endpoint timeout, then keep trying the rest if the relay is down.
          if (
            hasHub &&
            !triedHub &&
            (yield* Clock.currentTimeMillis) - startedAt >= Duration.toMillis(ENDPOINT_TIMEOUT)
          ) {
            const opened = yield* tryHub;
            if (opened !== null) return opened;
          }
          const token = yield* currentToken(link, endpoint).pipe(
            Effect.catch((error) => {
              problems.push(error.message);
              return Effect.succeed(null);
            }),
          );
          if (token === null) continue;
          const scope = yield* Scope.make();
          const socket = yield* openSocket(connectors.direct({ ...endpoint, token })).pipe(
            Scope.provide(scope),
            Effect.timeoutOrElse({
              duration: ENDPOINT_TIMEOUT,
              orElse: () => Effect.fail(new NodeLinkRequestError({ message: "timed out" })),
            }),
            Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
            Effect.catch((cause) => {
              problems.push(`${endpoint.httpBaseUrl}: ${describeCause(cause)}`);
              return Effect.succeed(null);
            }),
          );
          if (socket === null) continue;
          retryDirectAt.delete(linkId);
          yield* connected("direct", endpoint);
          return { ...socket, scope, transport: "direct" as const };
        }
        if (hasHub && !triedHub) {
          const opened = yield* tryHub;
          if (opened !== null) return opened;
        }
        // Refused only when nothing else may work: a direct address may come back.
        // The Hub's reason already names the target.
        return yield* linkError(
          hubRefused && candidates.length === 0 ? "rejected" : "unreachable",
          (problems.length === 1 && problems[0]!.startsWith("Cannot reach")
            ? problems[0]!
            : `Cannot reach ${link.peerLabel}${problems.length > 0 ? `: ${problems.join("; ")}` : "."}`
          ).slice(0, 800),
        );
      });

    /** Counts one more user of the link's live connection, if it has one. */
    const useLive = (linkId: NodeLinkId, nowMs: number) =>
      Ref.modify(pool, (current) => {
        const connection = current.live.get(linkId);
        if (connection === undefined) return [null, current] as const;
        const counted = { ...connection, users: connection.users + 1, lastUsedMs: nowMs };
        return [counted, { ...current, live: new Map(current.live).set(linkId, counted) }] as const;
      });

    /** Puts a new connection in the link's empty slot, counted once; false when it is taken. */
    const insertLive = (linkId: NodeLinkId, connection: PooledConnection) =>
      Ref.modify(pool, (current) =>
        current.live.has(linkId)
          ? ([false, current] as const)
          : ([true, { ...current, live: new Map(current.live).set(linkId, connection) }] as const),
      );

    const acquire = (linkId: NodeLinkId) =>
      Effect.flatMap(openingFor(linkId), (opening) =>
        opening.withPermits(1)(
          Effect.gen(function* () {
            const pooled = yield* useLive(linkId, yield* Clock.currentTimeMillis);
            let silentTransport: NodeLinkTransport | undefined;
            if (pooled !== null) {
              if (!pooled.disconnected()) {
                if (yield* pooled.responsive) return pooled;
                silentTransport = pooled.transport;
              }
              yield* release(linkId, pooled, true);
            }
            const backoff = backoffs.get(linkId);
            if (backoff !== undefined && (yield* Clock.currentTimeMillis) < backoff.untilMs) {
              return yield* linkError(backoff.reason, backoff.message);
            }
            const opened = yield* openConnection(linkId, silentTransport).pipe(
              Effect.tapError((error) => {
                const reason = error.reason;
                if (reason !== "unreachable" && reason !== "rejected") return Effect.void;
                return Effect.gen(function* () {
                  const { initialMs, maxMs } = BACKOFF[reason];
                  const delayMs =
                    backoff === undefined || backoff.reason !== reason
                      ? initialMs
                      : Math.min(Math.max(initialMs, backoff.delayMs * 2), maxMs);
                  const untilMs = (yield* Clock.currentTimeMillis) + delayMs;
                  const message = `${error.message} Next attempt after ${new Date(untilMs).toISOString()}.`;
                  backoffs.set(linkId, { reason, untilMs, delayMs, message });
                  yield* recordFailure(linkId, message);
                });
              }),
            );
            backoffs.delete(linkId);
            const connection: PooledConnection = {
              ...opened,
              users: 1,
              lastUsedMs: yield* Clock.currentTimeMillis,
            };
            // Removal and replacement hold this link's lock too, so the link is still there and
            // its slot empty; checked anyway, so a connection never outlives its link.
            const stillLinked = (yield* store.getOutbound(linkId)) !== null;
            if (!stillLinked || !(yield* insertLive(linkId, connection))) {
              yield* closeConnection(connection);
              return yield* linkError(
                stillLinked ? "unreachable" : "not-found",
                stillLinked
                  ? "The link's connection changed; try again."
                  : "There is no such link on this node.",
              );
            }
            return connection;
          }),
        ),
      );

    /**
     * One user is done with `connection`. A broken one leaves the pool at once, so the next
     * caller connects again, and closes when its last user is done.
     */
    const release = (linkId: NodeLinkId, connection: PooledConnection, broken: boolean) =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
        Ref.modify(pool, (current): PoolStep => {
          const live = current.live.get(linkId);
          if (live !== undefined && live.scope === connection.scope) {
            const released = { ...live, users: live.users - 1, lastUsedMs: nowMs };
            if (!broken) {
              return [
                [],
                { ...current, live: new Map(current.live).set(linkId, released) },
              ] as const;
            }
            const nextLive = new Map(current.live);
            nextLive.delete(linkId);
            if (released.users <= 0) return [[released], { ...current, live: nextLive }] as const;
            return [
              [],
              { live: nextLive, draining: new Set(current.draining).add(released) },
            ] as const;
          }
          const drained = [...current.draining].find((entry) => entry.scope === connection.scope);
          if (drained === undefined) return [[], current] as const;
          const draining = new Set(current.draining);
          draining.delete(drained);
          const released = { ...drained, users: drained.users - 1 };
          if (released.users <= 0) return [[released], { ...current, draining }] as const;
          return [[], { ...current, draining: draining.add(released) }] as const;
        }),
      ).pipe(Effect.flatMap(closeAll));

    const withPeer: NodeLinksShape["withPeer"] = (linkId, use) =>
      Effect.acquireUseRelease(
        acquire(linkId),
        (connection) => use(connection.client),
        (connection, exit) =>
          release(
            linkId,
            connection,
            connection.disconnected() || (Exit.isFailure(exit) && isBrokenSocket(exit.cause)),
          ),
      );

    const reapIdle = Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
      Ref.modify(pool, (current): PoolStep => {
        const idleMs = Duration.toMillis(NODE_LINK_IDLE_CLOSE_AFTER);
        const closing: Array<PooledConnection> = [];
        const live = new Map<NodeLinkId, PooledConnection>();
        for (const [linkId, connection] of current.live) {
          if (connection.users <= 0 && nowMs - connection.lastUsedMs > idleMs) {
            closing.push(connection);
          } else live.set(linkId, connection);
        }
        return [closing, closing.length === 0 ? current : { ...current, live }] as const;
      }),
    ).pipe(Effect.flatMap(closeAll));

    const reaper = yield* reapIdle.pipe(
      Effect.repeat(Schedule.spaced(Duration.seconds(20))),
      Effect.forkDetach,
    );
    yield* Effect.addFinalizer(() =>
      Fiber.interrupt(reaper).pipe(
        Effect.andThen(
          Ref.getAndSet(pool, { live: new Map(), draining: new Set<PooledConnection>() }),
        ),
        Effect.flatMap((state) => closeAll([...state.live.values(), ...state.draining])),
      ),
    );

    return NodeLinks.of({
      list,
      renewDueSessions,
      prepareOutbound,
      prepareInbound,
      addOutbound,
      updateOutbound,
      removeOutbound,
      removeInbound,
      outboundFor: (peerEnvironmentId) =>
        store.listOutbound.pipe(
          Effect.map((links) => {
            const link = links.find((entry) => entry.peerEnvironmentId === peerEnvironmentId);
            return link === undefined ? null : toView(link);
          }),
        ),
      withPeer,
    });
  });

export const makeNodeLinks = makeNodeLinksWith();

/**
 * Links built at once, with their background renewal. The server builds them on first use instead
 * (`NodeLinksDeferred.ts`); this layer is for tests and tools.
 */
export const NodeLinksLive: Layer.Layer<
  NodeLinks,
  never,
  Exclude<NodeLinksRequirements, Scope.Scope>
> = Layer.effect(
  NodeLinks,
  Effect.tap(makeNodeLinks, (links) => forkNodeLinkRenewal(links.renewDueSessions)),
);
