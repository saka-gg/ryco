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
 * @module NodeLinks
 */
import type { EnvironmentId } from "@ryco/contracts";
import {
  NODE_LINK_INVITE_TTL_MINUTES,
  NODE_LINK_MAX_PER_DIRECTION,
  type NodeLinkAddOutboundInput,
  type NodeLinkEndpoint,
  type NodeLinkId,
  type NodeLinkInbound,
  type NodeLinkInvite,
  type NodeLinkList,
  type NodeLinkOutbound,
  type NodeLinkPrepareInboundInput,
  NodeLinkRpcError,
  type NodeLinkUpdateOutboundInput,
  nodeLinkSessionSubject,
} from "@ryco/contracts/node-links";
import {
  Cause,
  Context,
  Data,
  DateTime,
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

import { linkedDirectAccessEndpoints } from "../auth/linkedDirectAccess.ts";
import { BootstrapCredentialService } from "../auth/Services/BootstrapCredentialService.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import type { CliRemoteRpcClient } from "../cliRemote/remotes.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { AdvertisedEndpointRegistry } from "../remote/Services/AdvertisedEndpointRegistry.ts";
import {
  NodeLinkStore,
  type NodeLinkStoreError,
  type StoredOutboundLink,
} from "./NodeLinkStore.ts";

/** The RPC client a link lends: the target's whole application API, at the link's role. */
export type NodeLinkRpcClient = CliRemoteRpcClient;

/** A link's session is renewed when it is older than this (sessions last 30 days). */
export const NODE_LINK_SESSION_RENEW_AFTER = Duration.days(7);
/** A pooled connection nobody used for this long is closed. */
export const NODE_LINK_IDLE_CLOSE_AFTER = Duration.minutes(1);
/** How long one address may take to answer before the next is tried. */
const ENDPOINT_TIMEOUT = Duration.seconds(8);

export interface NodeLinksShape {
  readonly list: Effect.Effect<NodeLinkList>;
  readonly prepareInbound: (
    input: NodeLinkPrepareInboundInput,
  ) => Effect.Effect<NodeLinkInvite, NodeLinkRpcError>;
  readonly addOutbound: (
    input: NodeLinkAddOutboundInput,
  ) => Effect.Effect<NodeLinkOutbound, NodeLinkRpcError>;
  readonly updateOutbound: (
    input: NodeLinkUpdateOutboundInput,
  ) => Effect.Effect<NodeLinkOutbound, NodeLinkRpcError>;
  readonly removeOutbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkRpcError>;
  readonly removeInbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkRpcError>;
  /** The outbound link to a node, by environment id. */
  readonly outboundFor: (
    peerEnvironmentId: EnvironmentId,
  ) => Effect.Effect<NodeLinkOutbound | null>;
  /**
   * Runs `use` with an RPC client for the link's target. The connection is shared, opened on
   * first use and closed when idle; a call that fails on a broken socket closes it, so the next
   * call connects again.
   */
  readonly withPeer: <A, E, R>(
    linkId: NodeLinkId,
    use: (client: NodeLinkRpcClient) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | NodeLinkRpcError, R>;
}

export class NodeLinks extends Context.Service<NodeLinks, NodeLinksShape>()(
  "ryco/nodeLinks/NodeLinks",
) {}

const linkError = (reason: NodeLinkRpcError["reason"], message: string) =>
  new NodeLinkRpcError({ reason, message });

const storageFailure = (error: NodeLinkStoreError) => linkError("storage", error.detail);

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const toView = (link: StoredOutboundLink): NodeLinkOutbound => {
  const { endpoints: _endpoints, sessionRenewedAt: _renewed, ...view } = link;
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
 * The remote client (client-runtime's connection module and the RPC client) loads with the
 * first link call, never on the `serve` path: most nodes have no links.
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

const loadRemotes = Effect.promise(() => import("../cliRemote/remotes.ts"));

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

interface PooledConnection {
  readonly client: NodeLinkRpcClient;
  readonly scope: Scope.Closeable;
  readonly users: number;
  readonly lastUsedMs: number;
}

export const makeNodeLinks = Effect.gen(function* () {
  const store = yield* NodeLinkStore;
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

  const prepareInbound: NodeLinksShape["prepareInbound"] = (input) =>
    Effect.gen(function* () {
      const descriptor = yield* environment.getDescriptor;
      if (input.peerEnvironmentId === descriptor.environmentId) {
        return yield* linkError("self", "A node cannot be linked to itself.");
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
        createdAt: yield* nowIso,
      };
      yield* store.putInbound(inbound).pipe(Effect.mapError(storageFailure));
      const issued = yield* bootstrapCredentials
        .issueOneTimeToken({
          ttl: Duration.minutes(NODE_LINK_INVITE_TTL_MINUTES),
          role: "client",
          subject: nodeLinkSessionSubject(input.linkId),
          label: `Linked node: ${input.peerLabel}`.slice(0, 120),
        })
        .pipe(Effect.mapError((error) => linkError("storage", error.message)));
      const advertised = linkedDirectAccessEndpoints(yield* endpointsRegistry.list);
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
        expiresAt: DateTime.formatIso(issued.expiresAt),
      } satisfies NodeLinkInvite;
    });

  const removeInbound: NodeLinksShape["removeInbound"] = (linkId) =>
    Effect.gen(function* () {
      // The record goes first, so a session presented in between is already refused.
      const removed = yield* store.removeInbound(linkId).pipe(Effect.mapError(storageFailure));
      yield* revokeLinkSessions(linkId);
      return removed;
    });

  /** The first address that answers as the invite's node; fails when none does. */
  const findEndpoint = (
    invite: NodeLinkInvite,
    candidates: ReadonlyArray<NodeLinkEndpoint>,
  ): Effect.Effect<NodeLinkEndpoint, NodeLinkRpcError> =>
    Effect.gen(function* () {
      const problems: Array<string> = [];
      for (const endpoint of candidates) {
        const descriptor = yield* tryPromise(async () =>
          (await remoteApi(endpoint.httpBaseUrl)).fetchRemoteEnvironmentDescriptor({
            httpBaseUrl: endpoint.httpBaseUrl,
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
      const endpoint = yield* findEndpoint(invite, candidates);
      const session = yield* tryPromise(async () =>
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
      );
      const now = yield* nowIso;
      const link: StoredOutboundLink = {
        linkId: invite.linkId,
        peerEnvironmentId: invite.environmentId,
        peerLabel: invite.label,
        role: invite.role,
        agentWrites: input.agentWrites,
        endpoint,
        createdAt: now,
        lastConnectedAt: now,
        endpoints: [endpoint, ...candidates.filter((entry) => !sameEndpoint(entry, endpoint))],
        sessionRenewedAt: now,
      };
      // One link per target: the new one replaces an older link to the same node.
      for (const old of others.filter(
        (entry) => entry.peerEnvironmentId === invite.environmentId,
      )) {
        yield* removeOutbound(old.linkId);
      }
      yield* closePooled(invite.linkId);
      yield* store.putOutbound(link, session.sessionToken).pipe(Effect.mapError(storageFailure));
      return toView(link);
    });

  const updateOutbound: NodeLinksShape["updateOutbound"] = (input) =>
    store
      .updateOutbound(input.linkId, (link) => ({ ...link, agentWrites: input.agentWrites }))
      .pipe(
        Effect.mapError(storageFailure),
        Effect.flatMap((link) =>
          link === null
            ? Effect.fail(linkError("not-found", "There is no such link on this node."))
            : Effect.succeed(toView(link)),
        ),
      );

  // ── Connections ────────────────────────────────────────────────────────────────────────────

  const pool = yield* Ref.make(new Map<NodeLinkId, PooledConnection>());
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

  const closeConnection = (connection: PooledConnection) =>
    Scope.close(connection.scope, Exit.void);

  const closePooled = (linkId: NodeLinkId) =>
    Ref.modify(pool, (current) => {
      const connection = current.get(linkId);
      if (connection === undefined) return [null, current] as const;
      const next = new Map(current);
      next.delete(linkId);
      return [connection, next] as const;
    }).pipe(
      Effect.flatMap((connection) => (connection ? closeConnection(connection) : Effect.void)),
    );

  const removeOutbound: NodeLinksShape["removeOutbound"] = (linkId) =>
    closePooled(linkId).pipe(
      Effect.andThen(store.removeOutbound(linkId)),
      Effect.mapError(storageFailure),
    );

  const recordFailure = (linkId: NodeLinkId, message: string) =>
    store
      .updateOutbound(linkId, (link) => ({ ...link, lastError: message.slice(0, 500) }))
      .pipe(Effect.ignore);

  /** Renews the link's session when it is due; answers the token to connect with. */
  const currentToken = (link: StoredOutboundLink, endpoint: NodeLinkEndpoint) =>
    Effect.gen(function* () {
      const token = yield* store
        .readOutboundToken(link.linkId)
        .pipe(Effect.mapError(storageFailure));
      if (token === null) {
        return yield* linkError("not-found", `The link to ${link.peerLabel} has no session.`);
      }
      const renewedAtMs = Date.parse(link.sessionRenewedAt);
      const due =
        !Number.isFinite(renewedAtMs) ||
        Date.now() - renewedAtMs > Duration.toMillis(NODE_LINK_SESSION_RENEW_AFTER);
      if (!due) return token;
      const renewed = yield* tryPromise(async () =>
        (await remoteApi(endpoint.httpBaseUrl)).rotateRemoteBearerSession({
          httpBaseUrl: endpoint.httpBaseUrl,
          bearerToken: token,
        }),
      ).pipe(Effect.option);
      if (renewed._tag === "None") return token;
      yield* store
        .writeOutboundToken(link.linkId, renewed.value.sessionToken)
        .pipe(Effect.mapError(storageFailure));
      const now = yield* nowIso;
      yield* store
        .updateOutbound(link.linkId, (current) => ({ ...current, sessionRenewedAt: now }))
        .pipe(Effect.mapError(storageFailure));
      return renewed.value.sessionToken;
    });

  const openConnection = (linkId: NodeLinkId) =>
    Effect.gen(function* () {
      const link = yield* store.getOutbound(linkId);
      if (link === null) {
        return yield* linkError("not-found", "There is no such link on this node.");
      }
      const candidates = uniqueEndpoints([
        ...(link.endpoint === undefined ? [] : [link.endpoint]),
        ...link.endpoints,
      ]);
      const problems: Array<string> = [];
      for (const endpoint of candidates) {
        const token = yield* currentToken(link, endpoint).pipe(
          Effect.catch((error) => {
            problems.push(error.message);
            return Effect.succeed(null);
          }),
        );
        if (token === null) continue;
        const scope = yield* Scope.make();
        const { connectCliRemote } = yield* loadRemotes;
        const client = yield* connectCliRemote({ ...endpoint, token }).pipe(
          Scope.provide(scope),
          Effect.timeoutOrElse({
            duration: ENDPOINT_TIMEOUT,
            orElse: () => Effect.fail(new NodeLinkRequestError({ message: "timed out" })),
          }),
          Effect.catch((cause) => {
            problems.push(`${endpoint.httpBaseUrl}: ${describeCause(cause)}`);
            return Scope.close(scope, Exit.void).pipe(Effect.as(null));
          }),
        );
        if (client === null) continue;
        const now = yield* nowIso;
        yield* store
          .updateOutbound(linkId, (current) => {
            const { lastError: _cleared, ...rest } = current;
            return { ...rest, endpoint, lastConnectedAt: now };
          })
          .pipe(Effect.ignore);
        return { client, scope, users: 0, lastUsedMs: Date.now() } satisfies PooledConnection;
      }
      const message = `Cannot reach ${link.peerLabel}${
        problems.length > 0 ? `: ${problems.join("; ")}` : "."
      }`.slice(0, 900);
      yield* recordFailure(linkId, message);
      return yield* linkError("unreachable", message);
    });

  const acquire = (linkId: NodeLinkId) =>
    Effect.flatMap(openingFor(linkId), (opening) =>
      opening.withPermits(1)(
        Effect.gen(function* () {
          const pooled = (yield* Ref.get(pool)).get(linkId);
          const connection = pooled ?? (yield* openConnection(linkId));
          yield* Ref.update(pool, (current) =>
            new Map(current).set(linkId, {
              ...connection,
              users: connection.users + 1,
              lastUsedMs: Date.now(),
            }),
          );
          return connection.client;
        }),
      ),
    );

  const release = (linkId: NodeLinkId, client: NodeLinkRpcClient, broken: boolean) =>
    Ref.modify(pool, (current) => {
      const connection = current.get(linkId);
      if (connection === undefined || connection.client !== client) {
        return [null, current] as const;
      }
      const next = new Map(current);
      if (broken) {
        next.delete(linkId);
        return [connection, next] as const;
      }
      next.set(linkId, { ...connection, users: connection.users - 1, lastUsedMs: Date.now() });
      return [null, next] as const;
    }).pipe(Effect.flatMap((closed) => (closed ? closeConnection(closed) : Effect.void)));

  const withPeer: NodeLinksShape["withPeer"] = (linkId, use) =>
    Effect.acquireUseRelease(acquire(linkId), use, (client, exit) =>
      // A socket that broke fails its calls with an RPC client error: drop the connection.
      release(linkId, client, Exit.isFailure(exit) && isBrokenSocket(exit.cause)),
    );

  const reapIdle = Ref.modify(pool, (current) => {
    const nowMs = Date.now();
    const idleMs = Duration.toMillis(NODE_LINK_IDLE_CLOSE_AFTER);
    const closing: Array<PooledConnection> = [];
    const next = new Map<NodeLinkId, PooledConnection>();
    for (const [linkId, connection] of current) {
      if (connection.users <= 0 && nowMs - connection.lastUsedMs > idleMs) closing.push(connection);
      else next.set(linkId, connection);
    }
    return [closing, closing.length === 0 ? current : next] as const;
  }).pipe(Effect.flatMap((closing) => Effect.forEach(closing, closeConnection, { discard: true })));

  const reaper = yield* reapIdle.pipe(
    Effect.repeat(Schedule.spaced(Duration.seconds(20))),
    Effect.forkDetach,
  );
  yield* Effect.addFinalizer(() =>
    Fiber.interrupt(reaper).pipe(
      Effect.andThen(Ref.getAndSet(pool, new Map())),
      Effect.flatMap((connections) =>
        Effect.forEach(connections.values(), closeConnection, { discard: true }),
      ),
    ),
  );

  return NodeLinks.of({
    list,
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

export const NodeLinksLive = Layer.effect(NodeLinks, makeNodeLinks);
