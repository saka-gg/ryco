import { retireComputerTurn, bindComputerTurn } from "../../computer/computerTurnLifecycle.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Effect, Layer, Option, Redacted } from "effect";

import {
  AgentControlBootstrapError,
  AgentControlMcpAuthError,
  AgentControlTurnAuthorityError,
} from "../Errors.ts";
import {
  AgentControlSessionRegistry,
  type AgentControlInFlightRequest,
  type AgentControlLeaseRevocationReason,
  type AgentControlMcpEndpoint,
  type AgentControlSessionRecord,
  type AgentControlSessionRegistryShape,
  type AgentControlTurnAuthority,
} from "../Services/AgentControlSessionRegistry.ts";
import { AgentControlPolicy } from "../Services/AgentControlPolicy.ts";
import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlCapability,
  type RuntimeSessionId,
  type ThreadId,
  type TurnId,
} from "@ryco/contracts";
import * as SqlClient from "effect/sql/SqlClient";

import { readStartedOverLink } from "../../persistence/threadLinkOriginQueries.ts";

/**
 * Internal provider-session bearer format: a recognizable prefix plus 32
 * random bytes, base64url. The prefix lets the authenticator reject
 * foreign credential shapes (hub/browser session tokens, cookies, DPoP
 * proofs) as `malformed` before any lookup happens.
 */
const CREDENTIAL_PREFIX = "rycoac_";
const CREDENTIAL_PATTERN = /^rycoac_[A-Za-z0-9_-]{43}$/;
const BOOTSTRAP_PREFIX = "rycoacb_";
const BOOTSTRAP_PATTERN = /^rycoacb_[A-Za-z0-9_-]{43}$/;
export const AGENT_CONTROL_BOOTSTRAP_TTL_MS = 30_000;
const BEARER_PATTERN = /^Bearer ([^\s]+)$/;
/** Threads remembered as having missed Agent Control (`missedAgentControl`). */
const MISSED_RUNTIME_LIMIT = 4096;
/** Revocations that cut a runtime off Agent Control it did not give back itself. */
const ACCESS_LOST_REASONS: ReadonlySet<AgentControlLeaseRevocationReason> = new Set([
  "feature-disabled",
  "listener-stopped",
]);

const digestCredential = (credential: string): string =>
  createHash("sha256").update(credential, "utf8").digest("hex");

interface RegistrySession {
  readonly digest: string;
  readonly record: AgentControlSessionRecord;
  readonly inFlight: Set<AgentControlInFlightRequest>;
  turnAuthority: AgentControlTurnAuthority | null;
  /** The newest user-opened turn; a provider turn carries on its task. */
  lastUserTurnId: TurnId | null;
}

interface RegistryBootstrap {
  readonly sessionId: string;
  readonly endpointUrl: string;
  readonly credential: Redacted.Redacted<string>;
  readonly expiresAt: number;
}

const abortRequests = (
  session: RegistrySession,
  predicate: (request: AgentControlInFlightRequest) => boolean,
): void => {
  // Snapshot first: abort callbacks may unregister entries re-entrantly.
  const requests = Array.from(session.inFlight);
  for (const request of requests) {
    if (!predicate(request)) continue;
    session.inFlight.delete(request);
    try {
      request.abort();
    } catch {
      // An abort callback must never take the registry down with it.
    }
  }
};

const makeAgentControlSessionRegistry = Effect.gen(function* () {
  const policy = yield* AgentControlPolicy;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);

  // All state is per-process memory. A server restart therefore revokes
  // every previously issued credential wholesale, and a stale provider
  // process holding an old bearer cannot regain authority: the digest map
  // is empty and the listener port is freshly ephemeral.
  const sessionsByDigest = new Map<string, RegistrySession>();
  const sessionsById = new Map<string, RegistrySession>();
  const digestsByThread = new Map<string, Set<string>>();
  const bootstrapsByDigest = new Map<string, RegistryBootstrap>();
  let endpoint: AgentControlMcpEndpoint | null = null;
  /**
   * The newest runtime of each thread that runs without Agent Control it could have
   * (`missedAgentControl`). Bounded, oldest first out: an evicted thread gets Agent Control at
   * its next restart instead of its next turn.
   */
  const missedRuntimes = new Map<string, RuntimeSessionId>();

  const markMissed = (threadId: ThreadId, runtimeSessionId: RuntimeSessionId): void => {
    missedRuntimes.delete(threadId);
    missedRuntimes.set(threadId, runtimeSessionId);
    if (missedRuntimes.size <= MISSED_RUNTIME_LIMIT) return;
    const oldest = missedRuntimes.keys().next();
    if (!oldest.done) missedRuntimes.delete(oldest.value);
  };

  const dropSession = (session: RegistrySession): void => {
    if (session.turnAuthority)
      retireComputerTurn(session.record.threadId, session.turnAuthority.turnId);
    abortRequests(session, () => true);
    session.turnAuthority = null;
    sessionsByDigest.delete(session.digest);
    sessionsById.delete(session.record.sessionId);
    for (const [digest, bootstrap] of bootstrapsByDigest) {
      if (bootstrap.sessionId === session.record.sessionId) bootstrapsByDigest.delete(digest);
    }
    const threadDigests = digestsByThread.get(session.record.threadId);
    if (threadDigests) {
      threadDigests.delete(session.digest);
      if (threadDigests.size === 0) digestsByThread.delete(session.record.threadId);
    }
  };

  const revokeMatching = (predicate: (session: RegistrySession) => boolean): void => {
    // Snapshot first: dropSession mutates the map during iteration.
    const sessions = Array.from(sessionsByDigest.values());
    for (const session of sessions) {
      if (predicate(session)) dropSession(session);
    }
  };

  /**
   * A thread at the person's delegation depth limit gets no delegation tools at all, so it is
   * never offered one it cannot use. Fails closed: an unreadable lineage withholds them too.
   */
  const withoutDelegationPastLimit = (
    threadId: ThreadId,
    capabilities: ReadonlyArray<AgentControlCapability>,
  ) =>
    Effect.gen(function* () {
      if (!capabilities.includes(AGENT_CONTROL_CAPABILITIES.createThreads)) return capabilities;
      const limits = yield* policy.delegationLimits;
      if (limits.maxDepth === null) return capabilities;
      const mayDelegate = Option.isNone(sql)
        ? false
        : yield* Effect.promise(() => import("../delegationLimitCheck.ts")).pipe(
            Effect.flatMap((check) => check.readMayDelegate(sql.value, limits, threadId)),
            Effect.catch(() => Effect.succeed(false)),
          );
      return mayDelegate
        ? capabilities
        : capabilities.filter(
            (capability) => capability !== AGENT_CONTROL_CAPABILITIES.createThreads,
          );
    });

  /**
   * A thread that received work over a node link (a turn started or steered from a linked node,
   * queued messages included, or descending from such a thread) may read linked nodes but never
   * change threads there (`LINKED_ORIGIN_WRITE_REFUSAL`), so it is not granted `nodes.control`.
   * A turn start is in the event log before the provider session it starts, so that lease sees
   * it; work that reaches a session already running (a steer, a later turn) comes after its
   * lease, and the validator, which refuses such writes again on every request, catches it.
   * Fails closed: an unreadable origin withholds it too.
   */
  const withoutNodeControlOverLink = (
    threadId: ThreadId,
    capabilities: ReadonlyArray<AgentControlCapability>,
  ) =>
    Effect.gen(function* () {
      if (!capabilities.includes(AGENT_CONTROL_CAPABILITIES.controlNodes) || Option.isNone(sql))
        return capabilities;
      const startedOverLink = yield* readStartedOverLink(sql.value, threadId).pipe(
        Effect.catch(() => Effect.succeed(true)),
      );
      return startedOverLink
        ? capabilities.filter(
            (capability) => capability !== AGENT_CONTROL_CAPABILITIES.controlNodes,
          )
        : capabilities;
    });

  const leaseCapabilities = (
    input: Parameters<AgentControlSessionRegistryShape["issueLease"]>[0],
  ) =>
    withoutDelegationPastLimit(input.threadId, input.capabilities).pipe(
      Effect.flatMap((capabilities) => withoutNodeControlOverLink(input.threadId, capabilities)),
    );

  const issueLease: AgentControlSessionRegistryShape["issueLease"] = (input) =>
    Effect.all([policy.isEnabled, leaseCapabilities(input)]).pipe(
      Effect.map(([enabled, capabilities]) => {
        if (!enabled || endpoint === null) {
          markMissed(input.threadId, input.runtimeSessionId);
          return Option.none();
        }
        missedRuntimes.delete(input.threadId);

        // One runtime per thread: a new lease supersedes any prior epoch.
        // Snapshot first: dropSession mutates the digest set during iteration.
        const priorDigests = Array.from(digestsByThread.get(input.threadId) ?? []);
        for (const digest of priorDigests) {
          const prior = sessionsByDigest.get(digest);
          if (prior) dropSession(prior);
        }

        const credential = `${CREDENTIAL_PREFIX}${randomBytes(32).toString("base64url")}`;
        const digest = digestCredential(credential);
        const session: RegistrySession = {
          digest,
          record: {
            sessionId: randomUUID(),
            threadId: input.threadId,
            providerInstanceId: input.providerInstanceId,
            runtimeSessionId: input.runtimeSessionId,
            grantedCapabilities: [...capabilities],
            issuedAt: new Date().toISOString(),
            injectionMode: input.injectionMode,
          },
          inFlight: new Set(),
          turnAuthority: null,
          lastUserTurnId: null,
        };
        sessionsByDigest.set(digest, session);
        sessionsById.set(session.record.sessionId, session);
        const threadDigests = digestsByThread.get(input.threadId) ?? new Set<string>();
        threadDigests.add(digest);
        digestsByThread.set(input.threadId, threadDigests);

        return Option.some({
          sessionId: session.record.sessionId,
          endpointUrl: endpoint.url,
          credential: Redacted.make(credential),
        });
      }),
    );

  const issueStdioBootstrap: AgentControlSessionRegistryShape["issueStdioBootstrap"] = (input) =>
    issueLease(input).pipe(
      Effect.map(
        Option.map((lease) => {
          const token = `${BOOTSTRAP_PREFIX}${randomBytes(32).toString("base64url")}`;
          const expiresAt = Date.now() + AGENT_CONTROL_BOOTSTRAP_TTL_MS;
          bootstrapsByDigest.set(digestCredential(token), {
            sessionId: lease.sessionId,
            endpointUrl: lease.endpointUrl,
            credential: lease.credential,
            expiresAt,
          });
          return {
            sessionId: lease.sessionId,
            endpointUrl: lease.endpointUrl,
            bootstrapToken: Redacted.make(token),
            expiresAt,
          };
        }),
      ),
    );

  const exchangeStdioBootstrap: AgentControlSessionRegistryShape["exchangeStdioBootstrap"] = (
    bootstrapToken,
  ) =>
    Effect.suspend(() => {
      if (!BOOTSTRAP_PATTERN.test(bootstrapToken)) {
        return Effect.fail(new AgentControlBootstrapError({ reason: "malformed" }));
      }
      const digest = digestCredential(bootstrapToken);
      const bootstrap = bootstrapsByDigest.get(digest);
      // Delete before any check or return: every well-formed lookup is one-shot,
      // including an expired token raced by two proxy processes.
      bootstrapsByDigest.delete(digest);
      if (bootstrap === undefined || !sessionsById.has(bootstrap.sessionId)) {
        return Effect.fail(new AgentControlBootstrapError({ reason: "unknown" }));
      }
      if (Date.now() >= bootstrap.expiresAt) {
        const session = sessionsById.get(bootstrap.sessionId);
        if (session) dropSession(session);
        return Effect.fail(new AgentControlBootstrapError({ reason: "expired" }));
      }
      return Effect.succeed({
        sessionId: bootstrap.sessionId,
        endpointUrl: bootstrap.endpointUrl,
        credential: bootstrap.credential,
      });
    });

  const authenticate: AgentControlSessionRegistryShape["authenticate"] = (authorizationHeader) =>
    Effect.suspend(() => {
      if (authorizationHeader === undefined || authorizationHeader.length === 0) {
        return Effect.fail(new AgentControlMcpAuthError({ reason: "missing" }));
      }
      const bearer = BEARER_PATTERN.exec(authorizationHeader);
      const credential = bearer?.[1];
      if (credential === undefined || !CREDENTIAL_PATTERN.test(credential)) {
        return Effect.fail(new AgentControlMcpAuthError({ reason: "malformed" }));
      }
      const session = sessionsByDigest.get(digestCredential(credential));
      if (session === undefined) {
        return Effect.fail(new AgentControlMcpAuthError({ reason: "unknown" }));
      }
      return Effect.succeed(session.record);
    });

  const revokeLease: AgentControlSessionRegistryShape["revokeLease"] = (input) =>
    Effect.sync(() => {
      const session = sessionsById.get(input.sessionId);
      if (session !== undefined) dropSession(session);
    });

  const revokeLeases: AgentControlSessionRegistryShape["revokeLeases"] = (input) =>
    Effect.sync(() => {
      revokeMatching(
        (session) =>
          session.record.threadId === input.threadId &&
          (input.runtimeSessionId === undefined ||
            session.record.runtimeSessionId === input.runtimeSessionId),
      );
    });

  const revokeAll: AgentControlSessionRegistryShape["revokeAll"] = (reason) =>
    Effect.sync(() => {
      const accessLost = ACCESS_LOST_REASONS.has(reason);
      revokeMatching((session) => {
        if (accessLost) markMissed(session.record.threadId, session.record.runtimeSessionId);
        return true;
      });
    });

  const missedAgentControl: AgentControlSessionRegistryShape["missedAgentControl"] = (input) =>
    Effect.suspend(() =>
      missedRuntimes.get(input.threadId) === input.runtimeSessionId && endpoint !== null
        ? policy.isEnabled
        : Effect.succeed(false),
    );

  const registerInFlight: AgentControlSessionRegistryShape["registerInFlight"] = (
    sessionId,
    request,
  ) =>
    Effect.suspend(() => {
      const session = sessionsById.get(sessionId);
      if (session === undefined) {
        return Effect.fail(new AgentControlTurnAuthorityError({ reason: "session-unknown" }));
      }
      if (request.turnId !== undefined) {
        if (session.turnAuthority === null) {
          return Effect.fail(new AgentControlTurnAuthorityError({ reason: "authority-retired" }));
        }
        if (session.turnAuthority.turnId !== request.turnId) {
          return Effect.fail(new AgentControlTurnAuthorityError({ reason: "turn-mismatch" }));
        }
      }
      session.inFlight.add(request);
      return Effect.succeed(() => {
        session.inFlight.delete(request);
      });
    });

  const bindTurnAuthority: AgentControlSessionRegistryShape["bindTurnAuthority"] = (input) =>
    Effect.suspend(() => {
      const session = sessionsById.get(input.sessionId);
      if (session === undefined) {
        return Effect.fail(new AgentControlTurnAuthorityError({ reason: "session-unknown" }));
      }
      const openedBy = input.openedBy ?? "user";
      const authority: AgentControlTurnAuthority = {
        sessionId: session.record.sessionId,
        threadId: session.record.threadId,
        turnId: input.turnId,
        boundAt: new Date().toISOString(),
        openedBy,
        taskTurnId:
          openedBy === "provider" ? (session.lastUserTurnId ?? input.turnId) : input.turnId,
      };
      const previous = session.turnAuthority;
      session.turnAuthority = authority;
      if (openedBy === "user") {
        session.lastUserTurnId = input.turnId;
        // Only a user turn may carry the user's staged Computer Use request.
        bindComputerTurn(session.record.threadId, input.turnId);
      }
      if (previous !== null && previous.turnId !== authority.turnId) {
        retireComputerTurn(session.record.threadId, previous.turnId);
        abortRequests(session, (request) => request.turnId === previous.turnId);
      }
      return Effect.succeed(authority);
    });

  const retireTurnAuthority: AgentControlSessionRegistryShape["retireTurnAuthority"] = (input) =>
    Effect.sync(() => {
      for (const session of sessionsByDigest.values()) {
        if (session.record.threadId !== input.threadId) continue;
        const authority = session.turnAuthority;
        if (authority === null) continue;
        if (input.turnId !== undefined && authority.turnId !== input.turnId) continue;
        session.turnAuthority = null;
        retireComputerTurn(session.record.threadId, authority.turnId);
        abortRequests(session, (request) => request.turnId === authority.turnId);
      }
    });

  const getTurnAuthority: AgentControlSessionRegistryShape["getTurnAuthority"] = (sessionId) =>
    Effect.sync(() => Option.fromNullishOr(sessionsById.get(sessionId)?.turnAuthority));

  const publishEndpoint: AgentControlSessionRegistryShape["publishEndpoint"] = (next) =>
    Effect.sync(() => {
      endpoint = next;
    });

  const clearEndpoint: AgentControlSessionRegistryShape["clearEndpoint"] = Effect.sync(() => {
    endpoint = null;
  });

  const currentEndpoint: AgentControlSessionRegistryShape["currentEndpoint"] = Effect.sync(() =>
    Option.fromNullishOr(endpoint),
  );

  const activeSessionCount: AgentControlSessionRegistryShape["activeSessionCount"] = Effect.sync(
    () => sessionsByDigest.size,
  );

  // Server shutdown: no credential outlives the process's runtime scope.
  yield* Effect.addFinalizer(() => revokeAll("server-shutdown"));

  return {
    issueLease,
    missedAgentControl,
    issueStdioBootstrap,
    exchangeStdioBootstrap,
    authenticate,
    revokeLease,
    revokeLeases,
    revokeAll,
    activeSessionCount,
    registerInFlight,
    bindTurnAuthority,
    retireTurnAuthority,
    getTurnAuthority,
    publishEndpoint,
    clearEndpoint,
    currentEndpoint,
  } satisfies AgentControlSessionRegistryShape;
});

export const AgentControlSessionRegistryLive = Layer.effect(
  AgentControlSessionRegistry,
  makeAgentControlSessionRegistry,
);
