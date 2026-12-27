/** A relay socket the test plays the Hub on, and an enrolled node identity that proves itself. */
import type { RelayFrame, RelayNodeAuthHandshake } from "@ryco/contracts/relay";
import { encodeRelayFrame } from "@ryco/shared/relayCodec";

import { NODE_E2EE_FAIL_CLOSED_POLICY } from "../../hubIdentity/NodeE2eePolicyStore.ts";
import type { HubIdentityRuntimeShape } from "../HubIdentityRuntime.ts";
import type { HubRelaySocket, HubRelaySocketEventMap } from "../HubRelayTransport.ts";
import {
  stubCrossDeviceApprovalService,
  stubIdentityE2eeAdmin,
  stubNativeNodeClaimService,
} from "./e2eeOperatorStub.ts";

export class FakeSocket implements HubRelaySocket {
  bufferedAmount = 0;
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  readonly listeners = new Map<string, Set<(event: never) => void>>();
  closeCalls = 0;

  send(bytes: Uint8Array): void {
    this.sent.push(Uint8Array.from(bytes));
  }
  close(): void {
    this.closeCalls += 1;
  }
  addEventListener<K extends keyof HubRelaySocketEventMap>(
    type: K,
    listener: (event: HubRelaySocketEventMap[K]) => void,
  ): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener as (event: never) => void);
    this.listeners.set(type, set);
  }
  removeEventListener<K extends keyof HubRelaySocketEventMap>(
    type: K,
    listener: (event: HubRelaySocketEventMap[K]) => void,
  ): void {
    this.listeners.get(type)?.delete(listener as (event: never) => void);
  }
  emit<K extends keyof HubRelaySocketEventMap>(type: K, event: HubRelaySocketEventMap[K]): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}

export function encoded(frame: RelayFrame): Uint8Array {
  const result = encodeRelayFrame(frame);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

export function identity(
  overrides: Partial<HubIdentityRuntimeShape> = {},
): HubIdentityRuntimeShape {
  return {
    backend: "keytar",
    localIntroduction: {
      descriptor: async () => {
        throw new Error("unused");
      },
      complete: async () => {
        throw new Error("unused");
      },
    },
    nativeNodeClaim: stubNativeNodeClaimService(),
    proveDirectRouteIdentity: async () => undefined,
    crossDeviceApproval: stubCrossDeviceApprovalService(),
    readPendingEnrollment: async () => null,
    leave: async () => undefined,
    readState: async () => ({
      version: 1,
      revision: 1,
      environmentId: `env_${"E".repeat(22)}`,
      protectedStoreBackend: "os" as const,
      pendingEnrollment: null,
      activeNode: {
        hubOrigin: "https://relay.example",
        nodeId: `node_${"N".repeat(22)}`,
        activeKeyId: `nkey_${"K".repeat(22)}`,
        activeKeySecretName: "node-key.fixture",
        cleanupPollingSecretName: null,
        enrolledAt: 1,
      },
      stagedRotation: null,
      pendingTeardown: null,
    }),
    startEnrollment: async () => {
      throw new Error("unused");
    },
    pollEnrollment: async () => {
      throw new Error("unused");
    },
    cancelEnrollment: async () => undefined,
    createRelayAuthenticationFrame: async () =>
      ({
        type: "auth",
        peer: "node",
        protocolMajor: 1,
        protocolMinor: 2,
        nodeId: `node_${"N".repeat(22)}`,
        nonce: new Uint8Array(32).fill(1),
        signature: new Uint8Array(64).fill(2),
      }) as RelayNodeAuthHandshake,
    stageKeyRotation: async () => ({ status: "awaiting_owner" }),
    resumeKeyRotation: async () => ({ status: "awaiting_owner" }),
    confirmAuthenticatedKey: async () => ({ continuityBreak: null }),
    readE2eePrekeyCertificate: async () => {
      throw new Error("unused");
    },
    readStoredE2eePrekey: async () => null,
    rotateE2eePrekey: async () => {
      throw new Error("unused");
    },
    withE2eePrekeySecret: async () => {
      throw new Error("unused");
    },
    readE2eeContinuity: async () => {
      throw new Error("unused");
    },
    breakE2eeContinuity: async () => undefined,
    adoptE2eeContinuityId: async () => {
      throw new Error("unused");
    },
    remintE2eeContinuityId: async () => {
      throw new Error("unused");
    },
    e2eePolicy: () => NODE_E2EE_FAIL_CLOSED_POLICY,
    e2eeAuthorizationAdmin: stubIdentityE2eeAdmin(),
    e2eeGeneration: () => 0,
    applyE2eePolicy: async () => {
      throw new Error("unused");
    },
    previewE2eePolicy: () => ({
      policy: NODE_E2EE_FAIL_CLOSED_POLICY,
      withdrawal: false,
      changed: false,
      counts: { legacy: 0, nxE2ee: 0, suiteWithdrawn: 0, abortedHandshakes: 0 },
    }),
    recoverE2eeGeneration: async () => {
      throw new Error("unused");
    },
    resetE2eeFallbackState: async () => {
      throw new Error("unused");
    },
    readE2eeAdvertisement: async () => ({
      kind: "unavailable" as const,
      reason: "identity_unavailable" as const,
    }),
    recordE2eeFallback: async () => undefined,
    stopE2eeInstrumentation: async () => undefined,
    readE2eeFallbackState: () => ({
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
      // No record set, so §13.2 step 3 has no slot to admit one into.
      evaluatePairingAdmission: () => ({
        kind: "refused" as const,
        reason: "pending_cap_global" as const,
        spentPairingWindow: undefined,
      }),
      commitPairingAdmission: async () => undefined,
    },
    ...overrides,
  };
}
