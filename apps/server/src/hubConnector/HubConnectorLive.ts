import { dirname, join } from "node:path";

import { Config, Context, DateTime, Effect, Exit, Layer, Option, Scope, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { WsNodeRpcGroup } from "@ryco/contracts/node-rpc";
import { installE2eeNodeNativePrimitives } from "@ryco/shared/relayE2eeNodeCrypto";

import { AgentControlExternalTopologyService } from "../agentControl/Services/AgentControlExternalTopology.ts";
import { DEFAULT_HUB_CONNECTOR_CONFIG, ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { makeRpcByteSession } from "../ws/RpcByteSession.ts";
import { relayRpcPrincipal, type RelayChannelAuthority } from "../ws/RpcPrincipal.ts";
import {
  type RelayCompressionTurnState,
  RelayResponseCompressor,
} from "../ws/relayResponseCompression.ts";
import { NODE_LINKED_ACCESS_CHECK_FEATURE } from "@ryco/contracts/node-linked-access";
import { NODE_AUTOMATION_HOOKS_FEATURE } from "@ryco/contracts/automation-hooks";
import { NODE_LINK_RELAY_FEATURE } from "@ryco/contracts/node-link-relay";
import type { NodeLinkHubPin, NodeLinkInbound } from "@ryco/contracts/node-links";
import type { ThreadId } from "@ryco/contracts";
import type { RelayCloseReason } from "@ryco/contracts/relay";
import {
  makeLinkedAccessCodes,
  type LinkedCodeSelector,
} from "../persistence/Layers/LinkedAccessCodes.ts";
import {
  SessionCredentialService,
  type LinkedSessionSelector,
} from "../auth/Services/SessionCredentialService.ts";
import { sessionExpiresAtMs } from "../auth/Layers/SessionCredentialService.ts";
import { AuthSessionRepository } from "../persistence/Services/AuthSessions.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import { makeDeviceWsRpcLayer } from "../ws/index.ts";
import { makeGuestShareWsRpcLayer } from "../ws/guestShareRpc.ts";
import { makeServerWsRpcLayer } from "../ws.ts";
import { HubConnector } from "./HubConnector.ts";
import { hubConnectorConfigWithoutKeyCustody } from "./HubConnectorStandby.ts";
import {
  HubIdentityRuntimeError,
  type HubIdentityRuntimeShape,
  makeHubIdentityRuntime,
} from "./HubIdentityRuntime.ts";
import {
  type HubIdentityProcessLock,
  makeHubIdentityProcessLock,
} from "../hubIdentity/HubIdentityProcessLock.ts";
import { makeLocalHubIdentityStateStore } from "../hubIdentity/LocalHubIdentityState.ts";
import type { NodeE2eeAdvertisementResult } from "../hubIdentity/NodeE2eeCapabilityStatement.ts";
import type { NodeE2eeFallbackState } from "../hubIdentity/NodeE2eeFallbackCounter.ts";
import { NODE_E2EE_FAIL_CLOSED_POLICY } from "../hubIdentity/NodeE2eePolicyStore.ts";
import { makeHubRelayTransport } from "./HubRelayTransport.ts";
import {
  makeNodeE2eeChannelAdvertiser,
  nodeE2eeAdvertisementAnnouncement,
} from "./NodeE2eeChannelAdvertiser.ts";
import {
  makeNodeE2eeChannelSession,
  makeNodeE2eeHandshakeRateLimiter,
  type NodeE2eeChannelSession,
} from "./NodeE2eeChannelSession.ts";
import { makeNodeE2eeOperator } from "./NodeE2eeOperator.ts";
import {
  makeNodeE2eeRelayChannelSession,
  nodeE2eeRpcInterceptor,
  nodeE2eeRpcSink,
  nodeE2eeChannelPlaintextCeiling,
} from "./NodeE2eeRelayChannel.ts";
import { makeNodeE2eeSessionDirectory } from "./NodeE2eeSessionDirectory.ts";
import { relayChannelAuthority, relayChannelPrincipal } from "./relayChannelAuthority.ts";
import {
  makeLazyRelayFrameTunnel,
  relayFrameTunnelCanDrive,
  withRelayFrameTunnel,
} from "./relayFrameTunnelChannel.ts";
import { DeviceService } from "../device/Services/DeviceService.ts";
import { NodeLinkHub } from "../nodeLinks/NodeLinkHub.ts";
import { NodeLinkStore } from "../nodeLinks/NodeLinkStore.ts";
import { noteVerifiedHubLink } from "../nodeLinks/inboundLinkRemoval.ts";
import {
  nodeLinkChannelAdmissible,
  nodeLinkChannelAuthorization,
  nodeLinkHandshakeVerified,
  nodeLinkRelayPrincipal,
} from "./nodeLinkChannel.ts";
import {
  channelDeviceLinks,
  linkedAccessCloseReaction,
  linkedAccessOpenNarrowing,
  startLinkedAccessCheck,
  linkedAccessDevices,
  type LinkedAccessCheck,
} from "./linkedAccessCheck.ts";
import { makeLinkedAccessAsker } from "./linkedAccessCheckHttp.ts";
import { startAutomationHooksSync, type AutomationHooksSync } from "./automationHooksSync.ts";
import { deliverAutomationHook, makeAutomationHooksSyncer } from "./automationHooksSyncHttp.ts";
import { makeHubAppResultPoster, startHubAppCalls, type HubAppCalls } from "./hubAppCalls.ts";
import { hubAppsServices } from "./hubAppsServices.ts";
import { AutomationHookStore } from "../automationHooks/Services/AutomationHookStore.ts";
import { AgentControlAutomationService } from "../agentControl/Services/AgentControlAutomation.ts";
import { AgentControlAutomationRepository } from "../persistence/Services/AgentControlAutomations.ts";
import { linkedAccessRevocation } from "./linkedAccessRevocation.ts";
import type { RelayChannelSessionFactory } from "./RelayChannelRegistry.ts";
import type { ProjectionRepositoryError } from "../persistence/Errors.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { startThreadReadCacheSync } from "./ThreadReadCacheSync.ts";
import { startNodeAttentionPublisher } from "../push/attentionPublisherLive.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  nodeAutoSettleAfterDays,
  shellSettlementPolicy,
} from "../orchestration/threadSettlementInput.ts";
import { HubConnectorService, type HubConnectorServiceShape } from "./HubConnectorService.ts";
import { NodePushRegistry } from "../push/NodePushRegistry.ts";
import {
  makeNodePushRegistry,
  PUSH_REGISTRATION_FILE_NAME,
} from "../push/nodePushRegistryStore.ts";

export {
  awaitHubConnector,
  type E2eePolicyProposalInput,
  type HubConnectorE2eeOperator,
  HubConnectorReady,
  hubConnectorReadyLayer,
  HubConnectorService,
  type HubConnectorServiceShape,
} from "./HubConnectorService.ts";

/**
 * The E2EE surface of a runtime that can never serve a channel.
 *
 * Both stubs below are used in configurations where no relay channel is
 * reachable at all — the connector is switched off, or it is permanently
 * degraded — so nothing here decides a live channel's disposition. It is still
 * §12.4's fail-closed answer rather than a permissive one: a runtime that cannot
 * read its durable policy does not know what it promised, so it promises the
 * most and advertises nothing (§5.5 U2, §5.7).
 */
const e2eeOperatorUnavailable = async (): Promise<never> => {
  throw new HubIdentityRuntimeError("identity_unavailable");
};

const offlineE2eeSurface = {
  e2eePolicy: () => NODE_E2EE_FAIL_CLOSED_POLICY,
  readE2eeAdvertisement: async (): Promise<NodeE2eeAdvertisementResult> => ({
    kind: "unavailable",
    reason: "identity_unavailable",
  }),
  recordE2eeFallback: async () => undefined,
  stopE2eeInstrumentation: async () => undefined,
  readE2eeFallbackState: (): NodeE2eeFallbackState => ({
    windowStartedAt: undefined,
    classes: {
      "peer-legacy": { occurrences: 0, ringOverflows: 0, lastOccurrenceAt: undefined },
      "advertisement-unavailable": {
        occurrences: 0,
        ringOverflows: 0,
        lastOccurrenceAt: undefined,
      },
    },
    ring: [],
  }),
  // A channel that cannot exist needs no sweep registration and no Branch A
  // read. These are the shapes those seams have, answering "nothing is
  // registered" and "no record exists" — which is also §8.6 step 6's refusal.
  registerE2eeChannel: () => ({
    selectHandshake: () => ({
      establish: () => ({ kind: "entered" as const, established: () => undefined }),
    }),
    lockLegacy: () => ({ kind: "entered" as const }),
    release: () => undefined,
  }),
  e2eeClientAuthorization: {
    lookupClientAuthorization: () => undefined,
    reReadAuthorization: () => undefined,
    registerInFlightHandshake: () => ({
      establish: () => ({ kind: "refused" as const, reason: "authorization_withdrawn" as const }),
      release: () => undefined,
    }),
    // §13.2 step 3 for a runtime that holds no record set at all: there is no
    // pending slot for a record to be created in, so the decision is the one
    // that creates nothing and the commit owes nothing. The refusal reason is
    // §13.6 instrumentation for a listing this surface also cannot serve.
    evaluatePairingAdmission: () => ({
      kind: "refused" as const,
      reason: "pending_cap_global" as const,
      spentPairingWindow: undefined,
    }),
    commitPairingAdmission: async () => undefined,
  },
  // The owner commands are the one part of the E2EE surface that is NOT
  // answerable offline. A withdrawal's acknowledgement means "no channel
  // admitted under the withdrawn authority is still open" (§13.6), and a stub
  // that returned success would say exactly that about a record it never
  // committed. Refusing is the only honest answer, and it is the same answer the
  // rest of this runtime gives for an identity it cannot open.
  e2eeAuthorizationAdmin: {
    list: e2eeOperatorUnavailable,
    get: e2eeOperatorUnavailable,
    approve: e2eeOperatorUnavailable,
    narrow: e2eeOperatorUnavailable,
    revoke: e2eeOperatorUnavailable,
    purge: e2eeOperatorUnavailable,
    setDisplayLabel: e2eeOperatorUnavailable,
    openPairingWindow: e2eeOperatorUnavailable,
    closePairingWindow: e2eeOperatorUnavailable,
    clearRefusedPairingAttempts: () => undefined,
    sweepExpired: e2eeOperatorUnavailable,
  },
  crossDeviceApproval: {
    create: e2eeOperatorUnavailable,
  },
  localIntroduction: {
    descriptor: e2eeOperatorUnavailable,
    complete: e2eeOperatorUnavailable,
  },
  nativeNodeClaim: {
    prepare: e2eeOperatorUnavailable,
    sign: e2eeOperatorUnavailable,
    commit: e2eeOperatorUnavailable,
  },
  // No identity to prove; the route answers as it does for a node never enrolled.
  proveDirectRouteIdentity: async () => undefined,
  // 0 is the generation that has never been issued, which is the truthful
  // reading for a runtime that must not advertise at all (§5.7).
  e2eeGeneration: () => 0,
  applyE2eePolicy: e2eeOperatorUnavailable,
  previewE2eePolicy: () => ({
    policy: NODE_E2EE_FAIL_CLOSED_POLICY,
    withdrawal: false,
    changed: false,
    counts: { legacy: 0, nxE2ee: 0, suiteWithdrawn: 0, abortedHandshakes: 0 },
  }),
  // §5.7's recovery advances a DURABLE generation and a durable high-water mark.
  // A runtime with no identity has neither, and answering would report a jump
  // that nothing committed.
  recoverE2eeGeneration: e2eeOperatorUnavailable,
  resetE2eeFallbackState: e2eeOperatorUnavailable,
} as const satisfies Pick<
  HubIdentityRuntimeShape,
  | "e2eePolicy"
  | "readE2eeAdvertisement"
  | "recordE2eeFallback"
  | "readE2eeFallbackState"
  | "resetE2eeFallbackState"
  | "stopE2eeInstrumentation"
  | "registerE2eeChannel"
  | "e2eeClientAuthorization"
  | "e2eeAuthorizationAdmin"
  | "crossDeviceApproval"
  | "localIntroduction"
  | "nativeNodeClaim"
  | "proveDirectRouteIdentity"
  | "e2eeGeneration"
  | "applyE2eePolicy"
  | "previewE2eePolicy"
  | "recoverE2eeGeneration"
>;

/**
 * The runtime a node gets when key custody could not be constructed at all.
 *
 * Every method throws for the lifetime of the process, so `resume()` provably
 * cannot repair it. It reports `identity_store_unavailable` rather than
 * `identity_unavailable` so the panel can say "restart Ryco" and withhold a
 * Retry button that would do nothing.
 */
const unavailableIdentity = (): HubIdentityRuntimeShape => {
  const unavailable = async (): Promise<never> => {
    throw new HubIdentityRuntimeError("identity_store_unavailable");
  };
  return {
    ...offlineE2eeSurface,
    backend: "permissioned-file",
    readState: unavailable,
    readPendingEnrollment: unavailable,
    leave: unavailable,
    startEnrollment: unavailable,
    pollEnrollment: unavailable,
    cancelEnrollment: unavailable,
    createRelayAuthenticationFrame: unavailable,
    stageKeyRotation: unavailable,
    resumeKeyRotation: unavailable,
    confirmAuthenticatedKey: unavailable,
    readE2eePrekeyCertificate: unavailable,
    readStoredE2eePrekey: unavailable,
    rotateE2eePrekey: unavailable,
    withE2eePrekeySecret: unavailable,
    readE2eeContinuity: unavailable,
    breakE2eeContinuity: unavailable,
    adoptE2eeContinuityId: unavailable,
    remintE2eeContinuityId: unavailable,
  };
};

/**
 * A runtime that can answer "is this node enrolled?" and nothing else.
 *
 * Used when the connector is switched off. Constructing the full runtime would
 * open the platform credential store — a keychain prompt on every launch for
 * users who never touch Hub — but identity *presence* lives in the local state
 * file and needs no key custody to read.
 *
 * Without this, a disabled connector reports `unknown`, which callers must treat
 * as "possibly enrolled". On a fresh install that locks the Hub address field
 * and offers a Leave button, making the feature impossible to configure.
 */
const readOnlyIdentity = (options: {
  readonly statePath: string;
  readonly fileSecretRoot: string;
  readonly allowFileFallback: boolean;
  readonly makeIdentityRuntime: HubConnectorLiveDependencies["makeIdentityRuntime"];
}): HubIdentityRuntimeShape => {
  const unavailable = async (): Promise<never> => {
    throw new HubIdentityRuntimeError("identity_unavailable");
  };
  return {
    ...offlineE2eeSurface,
    backend: "permissioned-file",
    readState: async () => {
      const store = await makeLocalHubIdentityStateStore(options.statePath);
      return store.readOrCreate();
    },
    /**
     * Erasing an identity is the one operation that must still work here.
     *
     * The panel offers "Leave this Hub" precisely in this configuration —
     * enrolled, connector switched off — so a stub that throws would report a
     * fabricated "keychain is locked" and leave the key on disk with no way to
     * remove it. Opening key custody is what the operator just asked for, so the
     * full runtime is built on demand rather than on every launch.
     */
    leave: async () => {
      const runtime = await options.makeIdentityRuntime({
        statePath: options.statePath,
        fileSecretRoot: options.fileSecretRoot,
        allowFileFallback: options.allowFileFallback,
      });
      await runtime.leave();
    },
    readPendingEnrollment: unavailable,
    startEnrollment: unavailable,
    pollEnrollment: unavailable,
    cancelEnrollment: unavailable,
    createRelayAuthenticationFrame: unavailable,
    stageKeyRotation: unavailable,
    resumeKeyRotation: unavailable,
    confirmAuthenticatedKey: unavailable,
    readE2eePrekeyCertificate: unavailable,
    readStoredE2eePrekey: unavailable,
    rotateE2eePrekey: unavailable,
    withE2eePrekeySecret: unavailable,
    readE2eeContinuity: unavailable,
    breakE2eeContinuity: unavailable,
    adoptE2eeContinuityId: unavailable,
    remintE2eeContinuityId: unavailable,
  };
};

/**
 * The two things `HubConnectorLive` opens on this machine: the identity's
 * process lock and its key custody.
 *
 * Injectable so the composition that decides who may use the identity — the
 * lock taken before the runtime is built, startup deferred for a backend that
 * lost it, and every surface that writes what the owner relies on gated behind
 * it — can be tested as it is wired, without a second process or a credential
 * store.
 */
export interface HubConnectorLiveDependencies {
  readonly makeProcessLock: (path: string) => HubIdentityProcessLock;
  readonly makeIdentityRuntime: typeof makeHubIdentityRuntime;
}

const machineDependencies: HubConnectorLiveDependencies = {
  makeProcessLock: (path) => makeHubIdentityProcessLock({ path }),
  makeIdentityRuntime: makeHubIdentityRuntime,
};

/**
 * Times every channel `factory` opens as a root `relay.channel.open` span: from the factory's
 * open to the session the registry accepts the channel with, enqueueing its `channel.accept` as
 * the open resolves. The span carries the open's duration and nothing else, no channel,
 * account, key or payload data (§11.4); a failed open is timed too and rethrown unchanged.
 *
 * Once a channel's session is ready, `warm` runs detached and a macrotask later: the registry
 * sends the accept and the E2EE carrier first, so the work overlaps the client's handshake round
 * trips instead of delaying them. It never touches the channel; a failure is logged at debug.
 */
export const instrumentRelayChannelOpens = <WarmError>(
  factory: RelayChannelSessionFactory,
  options: {
    readonly run: <A>(effect: Effect.Effect<A>) => Promise<A>;
    readonly warm?: Effect.Effect<unknown, WarmError> | undefined;
  },
): RelayChannelSessionFactory => {
  const warm =
    options.warm === undefined
      ? undefined
      : Effect.yieldNow.pipe(
          Effect.andThen(options.warm),
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logDebug("relay channel open: shell warm-up failed", { cause }),
          ),
        );
  return {
    connectionReady: (input) => factory.connectionReady?.(input),
    open: async (input) => {
      const startedAt = performance.now();
      const opened = await options.run(
        Effect.promise(() =>
          factory.open(input).then(
            (session) => ({ ok: true as const, session }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
        ).pipe(
          Effect.tap(() =>
            Effect.annotateCurrentSpan(
              "relay.channel.open.durationMs",
              Math.round(performance.now() - startedAt),
            ),
          ),
          Effect.withSpan("relay.channel.open", { root: true }, { captureStackTrace: false }),
        ),
      );
      if (!opened.ok) throw opened.error;
      if (warm !== undefined) void options.run(warm);
      return opened.session;
    },
  };
};

/**
 * The running turn of a thread, read from its shell row, for the relay compressor's
 * finished-history-page rule (`RelayCompressionTurnState`). `undefined` — do not compress —
 * without a shell query, for an unknown thread, or when the read fails.
 */
export const relayCompressionTurnState = (
  query: Option.Option<Pick<ProjectionSnapshotQueryShape, "getThreadShellById">>,
  run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
): RelayCompressionTurnState | undefined => {
  const getThreadShellById = Option.getOrUndefined(query)?.getThreadShellById;
  if (getThreadShellById === undefined) return undefined;
  return {
    runningTurnOf: (threadId) =>
      run(
        getThreadShellById(threadId as ThreadId).pipe(
          Effect.map(Option.getOrUndefined),
          Effect.orElseSucceed(() => undefined),
        ),
      ).then((shell) => {
        if (shell === undefined) return undefined;
        const turn = shell.latestTurn;
        return turn === null || turn.state !== "running"
          ? null
          : { turnId: turn.turnId, requestedAt: turn.requestedAt };
      }),
  };
};

/**
 * What a relay channel open warms: the stubbed shell, the form a hosted client subscribes to
 * right after its handshake, so the node's shell memo holds it by then. Nothing without a shell
 * query that builds that form.
 */
export const relayChannelShellWarmUp = (
  query: Option.Option<Pick<ProjectionSnapshotQueryShape, "getStubbedShellSnapshot">>,
): Effect.Effect<unknown, ProjectionRepositoryError> | undefined => {
  const getStubbedShellSnapshot = Option.getOrUndefined(query)?.getStubbedShellSnapshot;
  return getStubbedShellSnapshot === undefined
    ? undefined
    : Effect.suspend(() => getStubbedShellSnapshot());
};

const makeHubConnectorService = (dependencies: HubConnectorLiveDependencies) =>
  Effect.gen(function* () {
    // Every relay E2EE operation this node performs — record sealing and
    // opening, the Noise DH, capability and certificate verification — may use
    // `node:crypto` where it passes its known-answer self-test, with the pinned
    // primitives deciding every rejection (§14.7). Idempotent and free until a
    // primitive is first used.
    installE2eeNodeNativePrimitives();
    const config = yield* ServerConfig;
    const environment = yield* ServerEnvironment;
    const descriptor = yield* environment.getDescriptor;
    const externalTopology = yield* AgentControlExternalTopologyService;
    // Optional so a connector built without the auth stack (tests) still runs;
    // the server always provides it.
    const authSessions = yield* Effect.serviceOption(SessionCredentialService);
    const authSessionRows = yield* Effect.serviceOption(AuthSessionRepository);
    // The device's unredeemed linked codes: queries that load with the connector, not at boot.
    const sqlClient = yield* Effect.serviceOption(SqlClient.SqlClient);
    const linkedCodes = Option.isNone(sqlClient)
      ? undefined
      : yield* makeLinkedAccessCodes.pipe(
          Effect.provideService(SqlClient.SqlClient, sqlClient.value),
        );
    // Hub-linked direct sessions follow their device: a revoked enrollment, a
    // withdrawn local authorization or an access the Hub withdrew or narrowed
    // ends them, like the relay lease. Its unredeemed linked codes go with them,
    // so a code issued just before cannot link it again.
    // `resweep` sweeps the sessions again a few seconds later, for a code redeemed during the
    // revocation (`linkedAccessRevocation`). Only where the device cannot legitimately link again
    // within those seconds: the second sweep would end a link it rightly got after the first.
    const revokeLinkedSessions = (
      selector: LinkedSessionSelector,
      options: { readonly resweep: boolean; readonly codes?: LinkedCodeSelector } = {
        resweep: false,
      },
    ) => {
      if (Option.isNone(authSessions)) return Promise.resolve();
      const revocation = linkedAccessRevocation({
        revokeCodes:
          linkedCodes === undefined
            ? Effect.void
            : Effect.asVoid(linkedCodes.revoke(options.codes ?? linkedCodeSelector(selector))),
        revokeSessions: Effect.asVoid(authSessions.value.revokeLinked(selector)),
      });
      const done = runPromise(revocation.now);
      if (options.resweep) void done.then(() => runPromise(revocation.resweep));
      return done;
    };
    // A device's pending codes go with its sessions, narrowed the same way (all roles).
    const linkedCodeSelector = (selector: LinkedSessionSelector): LinkedCodeSelector => {
      if ("allLinks" in selector) return selector;
      if (!("clientFingerprint" in selector)) return { enrollmentId: selector.enrollmentId };
      const { roles: _roles, ...narrowed } = selector;
      return narrowed;
    };
    // Set once the connector exists; see `linkedAccessCheck`.
    let linkedAccessCheck: LinkedAccessCheck | undefined;
    // Webhook schedules' hooks through the Hub; set once the connector exists.
    let automationHooksSync: AutomationHooksSync | undefined;
    const hookStore = yield* Effect.serviceOption(AutomationHookStore);
    const hookAutomations = yield* Effect.serviceOption(AgentControlAutomationService);
    const hookRepository = yield* Effect.serviceOption(AgentControlAutomationRepository);
    const hooksAvailable =
      Option.isSome(hookStore) && Option.isSome(hookAutomations) && Option.isSome(hookRepository);
    // Connected apps' requests (`docs/hub-apps.md`); set once the connector exists.
    let hubAppCalls: HubAppCalls | undefined;
    const hubApps = Option.getOrUndefined(yield* hubAppsServices);
    // Linked nodes (`docs/linked-nodes.md`): this node's inbound links decide what a linked-node
    // channel may do, and the links' side reaches this connector through `NodeLinkHub`.
    const nodeLinkStore = yield* Effect.serviceOption(NodeLinkStore);
    const nodeLinkHub = yield* Effect.serviceOption(NodeLinkHub);
    const readInboundLink = (linkId: NodeLinkInbound["linkId"]): NodeLinkInbound | null =>
      Option.isNone(nodeLinkStore) ? null : Effect.runSync(nodeLinkStore.value.getInbound(linkId));
    // The Hub closed a device's relay channel; see `linkedAccessCloseReaction`.
    const onHubChannelClose = (
      reason: RelayCloseReason | undefined,
      authority: RelayChannelAuthority,
    ) => {
      const device = authority.trustSource === "none" ? null : authority;
      const reaction = linkedAccessCloseReaction(reason, device);
      const revoked =
        reaction.revokeDevice && device !== null
          ? revokeLinkedSessions(channelDeviceLinks(device))
          : Promise.resolve();
      if (reaction.check) void revoked.then(() => linkedAccessCheck?.request("channel-closed"));
    };
    // A device's relay channel opened at a lower role than some of its links carry; see
    // `linkedAccessOpenNarrowing`. Its unredeemed codes above that role go too, and only those:
    // the code it may ask for on this very channel carries the lower role.
    const onDeviceChannelOpened = (authority: RelayChannelAuthority) => {
      if (authority.trustSource === "none") return;
      const narrowing = linkedAccessOpenNarrowing(authority);
      // The device links again only at its new role, below the ones swept.
      if (narrowing !== null)
        void revokeLinkedSessions(narrowing, { resweep: true, codes: narrowing });
    };
    // Push alert registrations: offered to every relay channel's RPCs, read by the publisher.
    const pushRegistry = yield* makeNodePushRegistry({
      filePath: join(dirname(config.hubIdentityStatePath), PUSH_REGISTRATION_FILE_NAME),
    });
    const pushRegistryLayer = Layer.succeed(NodePushRegistry, pushRegistry);
    // A revoked device stops getting alerts at once, not when the Hub says so next.
    const forgetPushEnrollment = (enrollmentId: string) =>
      runPromise(pushRegistry.removeEnrollments([enrollmentId]));
    const runtimeContext = yield* Effect.context<never>();
    const runPromise = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.runPromiseWith(runtimeContext as Context.Context<R>)(effect);
    const compressionTurnState = relayCompressionTurnState(
      yield* Effect.serviceOption(ProjectionSnapshotQuery),
      runPromise,
    );
    // Beside the identity it guards, so every backend sharing that identity —
    // the desktop's child and a `ryco serve` on the same state directory —
    // contends for the same file.
    const processLock = dependencies.makeProcessLock(
      join(dirname(config.hubIdentityStatePath), "hub-connector.lock"),
    );
    // Taken before the full runtime is built, because building it runs startup
    // work that writes what the identity's owner relies on. A backend that finds
    // the lock held builds the runtime with that work deferred, and its
    // connector runs it once it takes the lock over. The connector hands it back
    // as it stops, before the §12.5 flush below; releasing it here as well
    // covers a layer that failed before the connector existed.
    //
    // An unusable lock is asked once more before startup runs without it: that
    // answer lets this backend do the owner's work, so it has to mean the lock
    // cannot be used, not that one filesystem call lost a race.
    const identityClaim = config.hubConnector?.enabled
      ? yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const claim = await processLock.acquire();
            return claim === "unavailable" ? processLock.acquire() : claim;
          }).pipe(Effect.withSpan("server.startup.hub.process-lock")),
          () => Effect.promise(() => processLock.release()),
        )
      : undefined;
    const readOnly = () =>
      readOnlyIdentity({
        statePath: config.hubIdentityStatePath,
        fileSecretRoot: `${config.secretsDir}/hub-node`,
        allowFileFallback: config.hubConnector?.allowFileSecretStore ?? false,
        makeIdentityRuntime: dependencies.makeIdentityRuntime,
      });
    // Identity custody is built once the router serves (`HubConnectorDeferred`),
    // and Hub routes wait for it, so its cost (the key-store probe in
    // particular) is traced phase by phase.
    const identityPhases: Record<string, number> = {};
    const custody = config.hubConnector?.enabled
      ? yield* Effect.tryPromise({
          try: () =>
            dependencies.makeIdentityRuntime({
              statePath: config.hubIdentityStatePath,
              fileSecretRoot: `${config.secretsDir}/hub-node`,
              allowFileFallback: config.hubConnector?.allowFileSecretStore ?? false,
              // §12.4: an option no configuration source set stays unset here,
              // where it means "leave the committed value alone" — never
              // "false". The proposal is the operator's statement for this run,
              // and a narrowing one runs the full §12.6 procedure.
              e2eePolicy: {
                mode: config.hubE2eePolicy?.mode,
                requireE2EE: config.hubE2eePolicy?.requireE2EE,
                requireApprovedClientE2EE: config.hubE2eePolicy?.requireApprovedClientE2EE,
              },
              deferStartup: identityClaim === "held",
              onStartupPhase: (phase, durationMs) => {
                identityPhases[`hub.identity.${phase}Ms`] = Math.round(durationMs);
              },
            }),
          catch: () => new HubIdentityRuntimeError("identity_unavailable"),
        }).pipe(
          Effect.ensuring(Effect.suspend(() => Effect.annotateCurrentSpan(identityPhases))),
          Effect.withSpan("server.startup.hub.identity-runtime"),
          Effect.option,
        )
      : Option.none();
    const hubConfig = config.hubConnector ?? DEFAULT_HUB_CONNECTOR_CONFIG;
    const quietStandby =
      hubConfig.enabled && Option.isNone(custody)
        ? hubConnectorConfigWithoutKeyCustody(hubConfig)
        : null;
    const connectorConfig = quietStandby ?? hubConfig;
    const identity = Option.isSome(custody)
      ? custody.value
      : connectorConfig.enabled
        ? unavailableIdentity()
        : readOnly();

    /**
     * The §5.2 advertiser for this connector's origin.
     *
     * Built even when the connector is disabled or its origin is unset: it is
     * only ever driven from a live relay connection, which neither configuration
     * can reach, and giving it a placeholder origin keeps the factory below one
     * shape rather than two. The statement builder refuses a non-origin at its
     * own boundary (§7.1), so the placeholder cannot become an advertisement.
     */
    const advertiser = makeNodeE2eeChannelAdvertiser({
      hubOrigin: config.hubConnector?.origin ?? "",
      readAdvertisement: (hubOrigin) => identity.readE2eeAdvertisement(hubOrigin),
      policy: () => identity.e2eePolicy(),
      recordFallback: (occurrence) => identity.recordE2eeFallback(occurrence),
      // Node-local and never wire-visible (§5.5, §11.2). It names the condition
      // and, for U1, both figures §5.5 requires; it carries no account, channel,
      // session, key, or payload data, and no statement bytes.
      onDiagnostic: (diagnostic) => {
        void runPromise(Effect.logWarning("relay E2EE advertisement unavailable", diagnostic));
      },
    });

    /**
     * §15 / §8.6 step 1: the pre-authentication handshake-attempt bucket, per
     * Hub origin and therefore per connector rather than per channel.
     */
    const handshakeRateLimiter = makeNodeE2eeHandshakeRateLimiter();

    /**
     * §13.5's node-side reader: the sessions established right now.
     *
     * In memory and per process, because the value it carries is ephemeral
     * display state that §13.5 forbids logging or persisting, and because a
     * session that did not survive a restart has no code left to compare.
     */
    const sessionDirectory = makeNodeE2eeSessionDirectory();

    /**
     * §4.5's `plaintextCeiling`, taken once from the connection's asserted
     * limits through the single derivation `e2eeChannelSizeBudget` owns.
     *
     * A property of the connection and not of a channel, which is exactly what
     * `connectionReady` is for. `undefined` until a `ready` frame settles the
     * limits, which the registry makes unreachable — it calls `connectionReady`
     * as it is constructed, and a channel can only be opened through a
     * constructed registry.
     */
    let plaintextCeiling: number | undefined;
    let connector: HubConnector;

    const channelFactory: RelayChannelSessionFactory = {
      connectionReady: ({ limits }) => {
        plaintextCeiling = nodeE2eeChannelPlaintextCeiling(limits);
        advertiser.connectionReady({ maxDataChunkBytes: limits.maxDataChunkBytes });
      },
      open: async ({
        channelId,
        capability,
        effectiveRole,
        protocolMajor,
        protocolMinor,
        accountGrantContext,
        nodeLink,
        connection,
        send,
        admit,
        close,
      }) => {
        // A linked-node channel needs this node's own inbound link for it, with the acting node's
        // link key pinned, and is never also an account-grant channel; anything else is refused
        // before the channel opens.
        const linkInbound = nodeLink === undefined ? null : readInboundLink(nodeLink.linkId);
        if (
          nodeLink !== undefined &&
          !nodeLinkChannelAdmissible({ inbound: linkInbound, accountGrant: accountGrantContext })
        ) {
          throw new Error("No inbound link admits this linked-node channel.");
        }
        // Ahead of the announcement hook, deliberately: this reads key custody
        // and may sign, and the hook may do neither (§5.4,
        // `RelayRpcChannelSession.onAccepted`). By the time `onAccepted` runs,
        // the carrier is bytes in hand and the announcement is one `send`.
        const announcement =
          accountGrantContext === undefined
            ? await advertiser.openChannel()
            : (() => {
                const advertisement = connector.accountGrantAdvertisement(accountGrantContext[3]);
                if (advertisement === undefined) {
                  throw new Error("Account-grant statement is not available for this channel.");
                }
                return nodeE2eeAdvertisementAnnouncement(advertisement);
              })();
        const connectionIdentity = connection();
        // Set at row N3 from the handshake's own snapshot and cleared when the
        // session leaves the directory, so a request never reads a lease that
        // has ended. Read through the principal by `auth.issueLinkedDirectAccess`.
        let channelAuthority: RelayChannelAuthority = { trustSource: "none" };
        // A linked-node channel: whether its handshake authenticated the link's pinned key.
        let linkVerified = false;
        const linkChannel =
          nodeLink === undefined
            ? undefined
            : {
                hubOrigin: connectionIdentity?.hubOrigin ?? config.hubConnector?.origin ?? "",
                linkId: nodeLink.linkId,
              };
        let e2ee: NodeE2eeChannelSession;
        e2ee = makeNodeE2eeChannelSession({
          // §8.3: the node's own channel state, never a value a peer supplies.
          // The Hub origin is the one this connector is configured for and the
          // one the advertised statement was built for; a channel that opened
          // before the connection authenticated has no node id yet, and the
          // handshake's own context reconstruction refuses such a channel rather
          // than inventing one.
          channel: {
            hubOrigin: connectionIdentity?.hubOrigin ?? config.hubConnector?.origin ?? "",
            channelId,
            relayProtocolMajor: protocolMajor,
            relayProtocolMinor: protocolMinor,
            channelOpenCapability: capability,
            channelOpenEffectiveRole: effectiveRole,
            ...(accountGrantContext === undefined
              ? {}
              : {
                  accountGrantContext: {
                    relayTicketId: accountGrantContext[1],
                    deviceGrantDigest: Uint8Array.from(accountGrantContext[2]),
                    nodeCapabilityStatementDigest: Uint8Array.from(accountGrantContext[3]),
                  },
                }),
          },
          announcement,
          plaintextCeiling: plaintextCeiling ?? 0,
          send,
          admit,
          close,
          policy: () => identity.e2eePolicy(),
          registerPolicyChannel: () => identity.registerE2eeChannel(),
          // A linked-node channel is admitted by its inbound link alone (`nodeLinkChannel.ts`):
          // never by a §13.6 record, a pairing or an account grant.
          authorization:
            linkChannel === undefined
              ? identity.e2eeClientAuthorization
              : nodeLinkChannelAuthorization({
                  ...linkChannel,
                  effectiveRole,
                  inbound: () => readInboundLink(linkChannel.linkId),
                }),
          verifyAccountGrant:
            linkChannel === undefined ? (input) => connector.verifyAccountGrant(input) : undefined,
          withPrekeySecret: (prekeyId, use) =>
            identity.withE2eePrekeySecret(
              connectionIdentity?.hubOrigin ?? config.hubConnector?.origin ?? "",
              prekeyId,
              use,
            ),
          rateLimiter: handshakeRateLimiter,
          registerSession: (session) => {
            if (linkChannel !== undefined) {
              // A link is not a device: no device authority, no operator directory entry.
              const inbound = readInboundLink(linkChannel.linkId);
              linkVerified = nodeLinkHandshakeVerified(session, linkChannel, inbound);
              // A verified channel is the link in use, as a session authenticating is on the
              // direct path: it supersedes the same node's older links (`inboundLinkRemoval.ts`).
              if (
                linkVerified &&
                inbound !== null &&
                Option.isSome(nodeLinkStore) &&
                Option.isSome(authSessions)
              ) {
                Effect.runFork(
                  noteVerifiedHubLink(
                    {
                      store: nodeLinkStore.value,
                      sessions: authSessions.value,
                      hub: Option.getOrUndefined(nodeLinkHub),
                    },
                    inbound,
                  ),
                );
              }
              return () => {
                linkVerified = false;
              };
            }
            channelAuthority = relayChannelAuthority(effectiveRole, session);
            onDeviceChannelOpened(channelAuthority);
            const release = sessionDirectory.register({
              ...session,
              terminate: () => {
                void e2ee.revokeAccountGrant();
              },
            });
            return () => {
              channelAuthority = { trustSource: "none" };
              release();
            };
          },
          recordPeerLegacyFallback: () => {
            void identity
              .recordE2eeFallback({
                hubOrigin: connectionIdentity?.hubOrigin ?? config.hubConnector?.origin ?? "",
                reason: "peer-legacy",
              })
              .catch(() => undefined);
          },
          // Node-local and never wire-visible (§11.4): a §11 row and a §10.4
          // verdict, both computed here, and no payload, key, or account detail.
          onDiagnostic: (value) => {
            void runPromise(Effect.logDebug("relay E2EE channel terminated", value));
          },
        });
        // Device frame streams, and handed-off browser tabs, tunnelled through
        // this channel; the host and the device viewer load with the first
        // tunnel message.
        const frameTunnel = makeLazyRelayFrameTunnel(
          async () => {
            const [{ makeRelayFrameTunnelHost }, devices, { serveHandoffTunnelViewer }] =
              await Promise.all([
                import("./relayFrameTunnelHost.ts"),
                runPromise(Effect.serviceOption(DeviceService)),
                // Its socket close events stay off the boot path with the host.
                import("../nodeBrowser/handoffTunnelViewer.ts"),
              ]);
            // The device input RPC's rule, read from the principal this
            // channel's device RPCs use: owner sessions only.
            const owner = relayFrameTunnelCanDrive(relayRpcPrincipal(effectiveRole, channelId));
            return makeRelayFrameTunnelHost({
              emit: (bytes) => e2ee.emit(bytes),
              canDrive: owner,
              devices: Option.getOrNull(devices),
              // A handed-off desktop tab is the owner's to watch and drive, as
              // on the direct frame socket (`nodeBrowser/handoffTabs`).
              nodeBrowserFrames: { canView: owner, serve: serveHandoffTunnelViewer },
            });
          },
          {
            onError: (error) => {
              void runPromise(
                Effect.logWarning("relay frame tunnel failed", { error: String(error) }),
              );
            },
          },
        );
        const linkPrincipal =
          linkChannel === undefined || linkInbound === null
            ? undefined
            : nodeLinkRelayPrincipal({
                channelId,
                linkId: linkChannel.linkId,
                peerLabel: linkInbound.peerLabel,
                peerEnvironmentId: linkInbound.peerEnvironmentId,
                effectiveRole,
                inbound: () => readInboundLink(linkChannel.linkId),
                verified: () => linkVerified && e2ee.mode() === "e2ee",
                endToEndEncrypted: () => e2ee.mode() === "e2ee",
              });
        // Removing the inbound link ends the channel at once (`NodeLinks.removeInbound`).
        const unregisterLinkChannel =
          linkChannel === undefined || Option.isNone(nodeLinkHub)
            ? () => undefined
            : nodeLinkHub.value.registerChannel(linkChannel.linkId, () => {
                void e2ee.revokeAccountGrant();
              });
        const scope = await runPromise(Scope.make("sequential"));
        try {
          const appPrincipal =
            linkPrincipal ??
            relayChannelPrincipal(effectiveRole, channelId, e2ee, () => channelAuthority);
          const session = await runPromise(
            makeRpcByteSession(
              WsNodeRpcGroup,
              Layer.merge(
                Layer.merge(
                  makeServerWsRpcLayer(appPrincipal).pipe(Layer.provide(pushRegistryLayer)),
                  makeDeviceWsRpcLayer(
                    linkPrincipal ?? relayRpcPrincipal(effectiveRole, channelId),
                  ),
                ),
                makeGuestShareWsRpcLayer(appPrincipal),
              ),
              // A refused response is a value carrying its reason, not a defect,
              // which would kill the RPC server fiber and every request on it.
              // The byte session waits out backpressure and fails an oversized
              // response's own request; anything it cannot deliver ends the
              // channel through `onOutputFailure` below. On an `e2ee` channel
              // this is also the §4.2 send pipeline — the ceiling, the §9.3
              // admission, the pair, the AEAD, and the envelope.
              nodeE2eeRpcSink(e2ee),
              {
                queueCapacity: 64,
                // A lost response would leave its request — or, with acknowledged
                // streams, its whole subscription — waiting forever. Ending the
                // channel makes the client reconnect and resubscribe instead.
                onOutputFailure: (failure) => {
                  void runPromise(Effect.logWarning("relay RPC output failed", { failure }));
                  e2ee.abandon();
                },
                // §4.3: discrimination on the reassembled, prelude-stripped
                // payload, and the only path to the RPC parser.
                // Tunnelled frame streams are claimed here, on `e2ee` channels
                // only, before the parser and the compressor's inbound filter.
                // A linked node streams no device frames: its channel carries RPC only.
                interceptor:
                  linkChannel === undefined
                    ? withRelayFrameTunnel(nodeE2eeRpcInterceptor(e2ee), {
                        endToEndEncrypted: () => e2ee.mode() === "e2ee",
                        tunnel: frameTunnel,
                      })
                    : nodeE2eeRpcInterceptor(e2ee),
                // An interceptor verdict has already emitted its §11 record and
                // closed the E2EE session by the time this runs, which makes
                // `abandon` a no-op. A payload the session could not reassemble
                // or decode has closed nothing yet, so the channel ends here
                // instead of waiting for the peer's next frame to be refused.
                onInboundRejected: () => e2ee.abandon(),
                // Allowlisted snapshot-class responses, once this channel's client
                // advertised it can inflate. On an `e2ee` channel the frame is
                // the inner record body, so the Hub sees only its padded length.
                // Bounded by this channel's ceiling, so a compressed message and
                // its frame never claim more of the client's queue than one
                // message may (§4.6.3).
                compressor: new RelayResponseCompressor({
                  maxMessageBytes: plaintextCeiling ?? 0,
                  turnState: compressionTurnState,
                }),
              },
            ).pipe(Effect.provideService(Scope.Scope, scope)),
          );
          // The lifecycle — §10's close, §10.4's truncation input, and the §5.4
          // announcement — belongs to the binding, so the channel's only signal
          // that it is ending cannot silently bypass the authenticated close.
          const relaySession = makeNodeE2eeRelayChannelSession({
            e2ee,
            rpc: {
              receive: (bytes) => runPromise(session.receive(bytes)),
              queuedBytes: () => runPromise(session.queuedBytes),
              supportsChunkedMessages: session.supportsChunkedMessages,
              incompleteReassembly: session.incompleteReassembly,
            },
            release: () => {
              unregisterLinkChannel();
              // Lifts held touches and keys before the runtime goes.
              frameTunnel.close();
              return runPromise(Scope.close(scope, Exit.void));
            },
          });
          return {
            ...relaySession,
            // Read before the registry tears the channel down and the lease ends. A linked
            // node's channel is no device's, so its close says nothing about linked access.
            onPeerClose: (reason) =>
              linkChannel === undefined
                ? onHubChannelClose(
                    reason,
                    e2ee.mode() === "e2ee" ? channelAuthority : { trustSource: "none" },
                  )
                : undefined,
          };
        } catch (error: unknown) {
          unregisterLinkChannel();
          frameTunnel.close();
          e2ee.dispose();
          await runPromise(Scope.close(scope, Exit.void));
          throw error;
        }
      },
    };

    // Every channel open warms the shell a hosted client subscribes to right after its
    // handshake; the memo serves that build while it is still exactly the current shell.
    const shellQuery = yield* Effect.serviceOption(ProjectionSnapshotQuery);
    connector = new HubConnector({
      config: connectorConfig,
      identity,
      transport: makeHubRelayTransport(),
      channels: instrumentRelayChannelOpens(channelFactory, {
        run: runPromise,
        warm: relayChannelShellWarmUp(shellQuery),
      }),
      enrollmentMetadata: {
        label: descriptor.label,
        platformOs: descriptor.platform.os,
        platformArch: descriptor.platform.arch,
        clientVersion: descriptor.serverVersion,
      },
      onE2eeEnrollmentRevoked: async (frame) => {
        await sessionDirectory.revokeEnrollment(frame);
        // The enrollment is gone for good: nothing links under it again.
        await revokeLinkedSessions({ enrollmentId: frame.enrollmentId }, { resweep: true });
        await forgetPushEnrollment(frame.enrollmentId);
      },
      features: [
        NODE_LINKED_ACCESS_CHECK_FEATURE,
        ...(hooksAvailable ? [NODE_AUTOMATION_HOOKS_FEATURE] : []),
        // Linked-node channels only where inbound links are kept to check them against.
        ...(Option.isSome(nodeLinkStore) ? [NODE_LINK_RELAY_FEATURE] : []),
      ],
      onOnline: () => {
        linkedAccessCheck?.request("online");
        automationHooksSync?.request("online");
      },
      onLinkedAccessChanged: () => linkedAccessCheck?.request("nudge"),
      onAutomationHooksPending: () => automationHooksSync?.request("nudge"),
      ...(hubApps === undefined
        ? {}
        : {
            hubApps: {
              readPolicy: () => runPromise(hubApps.policy),
              onCall: (call) => hubAppCalls?.take(call),
            },
          }),
      // A TLS-authenticated Hub said this node is revoked: every link it issued on the Hub's
      // word ends now, and the devices link again once the node is enrolled again. Pairings the
      // owner made by hand and the owner's own sessions carry no link and stay.
      // A revoked node issues no link until it enrolls again. Its account's apps lose it too.
      onRevoked: () => {
        hubAppCalls?.cancelAll();
        void revokeLinkedSessions({ allLinks: true }, { resweep: true });
      },
      processLock,
      // Only a lock actually held: past an unusable one the connector asks
      // again each time it needs the identity.
      ownsIdentity: identityClaim === "acquired",
      // A standby connector may gain its identity in this process; external
      // integrations it left running close before this node is reachable.
      beforeConnect: () => runPromise(externalTopology.yieldToHub),
    });
    const asIdentityOwner = <A>(operation: () => Promise<A>) =>
      connector.asIdentityOwner(operation);
    // Linked nodes through the Hub: what this node's outbound links use of this connector, and
    // its identity as an acting node pins it.
    if (connectorConfig.enabled && connectorConfig.origin && Option.isSome(nodeLinkHub)) {
      const hubOrigin = connectorConfig.origin;
      const links = nodeLinkHub.value;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          links.attach({
            hubOrigin,
            proofs: { hubOrigin, identity, connector },
            readPin: async (): Promise<NodeLinkHubPin | null> => {
              const advertised = await identity.readE2eeAdvertisement(hubOrigin);
              if (advertised.kind !== "available") return null;
              const { material } = advertised.advertisement;
              return {
                hubOrigin,
                nodeId: material.nodeId as NodeLinkHubPin["nodeId"],
                identityFingerprint: base64UrlEncode(material.nodeIdentityFingerprint),
                continuityId: material.continuityId,
              };
            },
          }),
        ),
        (detach) => Effect.sync(detach),
      );
    }
    // Linked direct sessions in step with the Hub, asked over node-proof HTTPS.
    if (connectorConfig.enabled && connectorConfig.origin && Option.isSome(authSessions)) {
      const sessions = authSessions.value;
      const hubOrigin = connectorConfig.origin;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const abort = new AbortController();
          const check = startLinkedAccessCheck({
            listDevices: () =>
              runPromise(
                Effect.gen(function* () {
                  const now = yield* DateTime.now;
                  const sessionLinks = Option.isNone(authSessionRows)
                    ? []
                    : (yield* authSessionRows.value.listActive({ now })).flatMap((row) =>
                        row.link !== null && sessionExpiresAtMs(row) > now.epochMilliseconds
                          ? [row.link]
                          : [],
                      );
                  const pending = linkedCodes === undefined ? [] : yield* linkedCodes.listPending();
                  return linkedAccessDevices([...sessionLinks, ...pending]);
                }),
              ),
            ask: makeLinkedAccessAsker({ hubOrigin, identity, connector, signal: abort.signal }),
            // Withdrawn access can't link again, and a narrowed device links again only below
            // the roles swept.
            revoke: (device, roles) =>
              revokeLinkedSessions(
                {
                  clientFingerprint: device.clientFingerprint,
                  trustSource: device.trustSource,
                  enrollmentId: device.enrollmentId,
                  accountId: device.accountId,
                  ...(roles === undefined ? {} : { roles }),
                },
                { resweep: true },
              ),
            isOnline: () => connector.status().state === "online",
            now: Date.now,
            random: Math.random,
            setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
            clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
            onError: (error) => {
              void runPromise(
                Effect.logWarning("Hub linked access check failed", { error: String(error) }),
              );
            },
          });
          linkedAccessCheck = check;
          return { check, abort };
        }),
        ({ check, abort }) =>
          Effect.sync(() => {
            linkedAccessCheck = undefined;
            check.stop();
            abort.abort();
          }),
      );
    }
    // Webhook requests the Hub holds for this node's hooks, collected over node-proof HTTPS.
    if (
      connectorConfig.enabled &&
      connectorConfig.origin &&
      Option.isSome(hookStore) &&
      Option.isSome(hookAutomations) &&
      Option.isSome(hookRepository)
    ) {
      const store = hookStore.value;
      const hubOrigin = connectorConfig.origin;
      const requestDeps = {
        store,
        automations: hookAutomations.value,
        repository: hookRepository.value,
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const abort = new AbortController();
          const sync = startAutomationHooksSync({
            listHookIds: () => runPromise(store.enabledHookIds),
            hubRegistered: () => runPromise(store.hubRegistered),
            setHubRegistered: (hookIds) => runPromise(store.setHubRegistered(hookIds)),
            sync: makeAutomationHooksSyncer({
              hubOrigin,
              identity,
              connector,
              signal: abort.signal,
            }),
            deliver: deliverAutomationHook(runPromise, (request) =>
              Effect.promise(() => import("../automationHooks/automationHookRequest.ts")).pipe(
                Effect.flatMap((pipeline) =>
                  pipeline.takeAutomationHookRequest(
                    pipeline.automationHookRequestDeps(requestDeps),
                    request,
                  ),
                ),
              ),
            ),
            onState: (state) => store.setHubSyncState(state),
            isOnline: () => connector.status().state === "online",
            random: Math.random,
            setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
            clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
            onError: (error) => {
              void runPromise(
                Effect.logWarning("Hub automation hooks sync failed", { error: String(error) }),
              );
            },
          });
          const unsubscribe = store.onChange(() => sync.request("changed"));
          automationHooksSync = sync;
          return { sync, abort, unsubscribe };
        }),
        ({ sync, abort, unsubscribe }) =>
          Effect.sync(() => {
            automationHooksSync = undefined;
            unsubscribe();
            sync.stop();
            abort.abort();
          }),
      );
    }
    if (connectorConfig.enabled && connectorConfig.origin && hubApps !== undefined) {
      const hubOrigin = connectorConfig.origin;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const calls = startHubAppCalls({
            run: (call, signal) =>
              Effect.runPromiseWith(runtimeContext)(hubApps.handle(call), { signal }),
            post: makeHubAppResultPoster({ hubOrigin }),
            now: Date.now,
            setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
            clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
            onWarning: (message) => void runPromise(Effect.logWarning(message)),
          });
          hubAppCalls = calls;
          return calls;
        }),
        (calls) =>
          Effect.sync(() => {
            hubAppCalls = undefined;
            calls.stop();
          }),
      );
      // The Hub hears of a changed ceiling at once; one that stayed the same is not sent again.
      yield* hubApps.settingsChanges.pipe(
        Stream.runForEach(() => Effect.sync(() => connector.refreshHubAppsPolicy())),
        Effect.forkScoped,
      );
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        void connector.start();
        return connector;
      }),
      // The connector first, then §12.5's clean-shutdown flush: an occurrence
      // recorded by a channel the teardown closes must be in the commit, not
      // behind it.
      (active) =>
        Effect.promise(async () => {
          await active.stop();
          await identity.stopE2eeInstrumentation();
        }),
    );
    // Push alerts: the node decides, seals per device, and signals its Hub.
    if (connectorConfig.enabled && connectorConfig.origin) {
      yield* startNodeAttentionPublisher({
        hubOrigin: connectorConfig.origin,
        identity,
        connector,
        registry: pushRegistry,
      });
    }
    const cloudHistoryEnabled = yield* Config.Boolean("RYCO_HUB_THREAD_CACHE_ENABLED").pipe(
      Config.withDefault(false),
    );
    if (cloudHistoryEnabled && connectorConfig.enabled && connectorConfig.origin) {
      if (Option.isSome(shellQuery)) {
        const settings = yield* Effect.serviceOption(ServerSettingsService);
        const sync = yield* Effect.acquireRelease(
          Effect.sync(() =>
            startThreadReadCacheSync({
              hubOrigin: connectorConfig.origin!,
              identity,
              connector,
              query: shellQuery.value,
              ...(Option.isSome(settings)
                ? {
                    readSettlementPolicy: () =>
                      runPromise(
                        settings.value.getSettings.pipe(
                          Effect.map(shellSettlementPolicy),
                          Effect.orElseSucceed(() => undefined),
                        ),
                      ),
                  }
                : {}),
              reportFailure: () => {
                void runPromise(
                  Effect.logWarning("Cloud thread history synchronization is retrying."),
                );
              },
            }),
          ),
          (stop) => Effect.promise(stop),
        );
        const engine = yield* Effect.serviceOption(OrchestrationEngineService);
        if (Option.isSome(engine)) {
          const changes = yield* engine.value.subscribeDomainEvents;
          yield* changes.pipe(
            Stream.runForEach((event) => Effect.sync(() => sync.notifyChanged(event))),
            Effect.forkScoped,
          );
        }
        if (Option.isSome(settings)) {
          // A settings change moves no shell sequence, so the rule's own change
          // republishes the cloud index; other settings leave it alone.
          let publishedRule = yield* settings.value.getSettings.pipe(
            Effect.map(nodeAutoSettleAfterDays),
            Effect.option,
          );
          yield* settings.value.streamChanges.pipe(
            Stream.map(nodeAutoSettleAfterDays),
            Stream.runForEach((rule) =>
              Effect.sync(() => {
                if (Option.isSome(publishedRule) && publishedRule.value === rule) return;
                publishedRule = Option.some(rule);
                sync.notifySettlementPolicyChanged();
              }),
            ),
            Effect.forkScoped,
          );
        }
      }
    }
    return {
      connectorEnabled: connectorConfig.enabled,
      status: () => connector.status(),
      pause: () => connector.pause(),
      resume: () => connector.resume(),
      enroll: () => connector.enroll(),
      readEnrollment: () => connector.readEnrollment(),
      identitySummary: (options) => connector.identitySummary(options),
      // Registrations are Hub-scoped, like the approved-client records: leaving erases them.
      leave: async () => {
        const status = await connector.leave();
        hubAppCalls?.cancelAll();
        // Every link the Hub vouched for ends with the identity, as when the Hub revokes this
        // node: nothing can check them against the Hub any more, so they would otherwise stand
        // until they expire. Pairings the owner made by hand and the owner's own sessions stay.
        await revokeLinkedSessions({ allLinks: true }, { resweep: true });
        await runPromise(pushRegistry.clear);
        return status;
      },
      cancelEnrollment: () => connector.cancelEnrollment(),
      stop: () => connector.stop(),
      // Both commit what the identity's owner relies on — an approved client,
      // an active node — so neither runs while another local process owns it.
      localIntroduction: {
        descriptor: () => asIdentityOwner(() => identity.localIntroduction.descriptor()),
        complete: (input) => asIdentityOwner(() => identity.localIntroduction.complete(input)),
      },
      nativeNodeClaim: {
        prepare: (hubOrigin) => asIdentityOwner(() => identity.nativeNodeClaim.prepare(hubOrigin)),
        sign: (input) => asIdentityOwner(() => identity.nativeNodeClaim.sign(input)),
        commit: (input) => asIdentityOwner(() => identity.nativeNodeClaim.commit(input)),
      },
      // Only the process that already owns the identity speaks for it, and an
      // unauthenticated proof never claims the identity lock or starts its
      // repairs; a standby backend answers as a node without one.
      proveDirectRouteIdentity: (input) =>
        connectorConfig.enabled
          ? connector.ifIdentityOwner(() => identity.proveDirectRouteIdentity(input))
          : Promise.resolve(undefined),
      e2ee: makeNodeE2eeOperator({
        identity,
        sessions: sessionDirectory,
        onClientAuthorizationWithdrawn: (fingerprint) =>
          revokeLinkedSessions({ clientFingerprint: base64UrlEncode(fingerprint) }),
        asIdentityOwner,
        // §12.5 Display: the live §5.5 U1 pair, read from the connection the
        // advertiser is on right now. It is not in the durable counter and must
        // not be — §12.5 says the pair is not retained in the ring.
        undersizedConnection: () => advertiser.undersizedConnection(),
        // Read per call rather than captured: the configured origin is what the
        // prekey and lineage records are keyed by, and a connector that is
        // reconfigured between two operator commands must not answer the second
        // one about the first one's origin.
        hubOrigin: () => config.hubConnector?.origin ?? "",
        onAdvertisementChanged: () => connector.refreshE2eeState(),
      }),
    } satisfies HubConnectorServiceShape;
  });

export const makeHubConnectorLive = (
  dependencies: HubConnectorLiveDependencies = machineDependencies,
) => Layer.effect(HubConnectorService, makeHubConnectorService(dependencies));

export const HubConnectorLive = makeHubConnectorLive();
