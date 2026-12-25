import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hoisted = vi.hoisted(() => ({
  issueRelayTicket: vi.fn(async () => ({ ticket: "legacy-ticket", expiresAt: 2_000 })),
  resolveTrust: vi.fn(),
  classify: vi.fn(async () => ({
    class: "unexpected",
    clause: "i",
    record: "unpinned",
    scope: { kind: "fresh" },
  })),
  record: null as unknown,
  resolveRecord: vi.fn((_selection: { readonly nodeId: string }) => hoisted.record),
  localProvider: vi.fn(),
  localPrepare: vi.fn(async (_target?: unknown) => undefined),
  localResolve: vi.fn((_target?: unknown) => hoisted.localProvider),
  begin: vi.fn(),
  dispose: vi.fn(),
  invalidateEnrollment: vi.fn(async () => undefined),
}));

vi.mock("@ryco/client-runtime/authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ryco/client-runtime/authorization")>();
  return {
    ...actual,
    getHostedHubApi: () => ({ issueRelayTicket: hoisted.issueRelayTicket }),
  };
});
vi.mock("@ryco/client-runtime/authorization/e2ee", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ryco/client-runtime/authorization/e2ee")>()),
  createNativeE2eeTrustResolver: () => hoisted.resolveTrust,
}));
vi.mock("../platform/nativeE2ee.ts", () => ({
  mobileNativeE2eePlatform: {
    withAgreementSecret: async (use: (secret: Uint8Array) => unknown) =>
      use(new Uint8Array(32).fill(8)),
  },
}));
vi.mock("../platform/e2eeTrustStore.ts", () => ({
  mobileE2eeTrustStore: {
    resolve: hoisted.resolveRecord,
    classify: hoisted.classify,
    marker: () => ({ kind: "unset" }),
  },
}));
vi.mock("./e2eeAttempt.ts", () => ({
  prepareMobileRelayE2eeAttempt: hoisted.localPrepare,
  resolveMobileRelayE2eeProvider: hoisted.localResolve,
}));
vi.mock("./e2eeSession.ts", async (importOriginal) => ({
  mobileE2eeLocalRecordContext: (await importOriginal<typeof import("./e2eeSession.ts")>())
    .mobileE2eeLocalRecordContext,
  beginMobileE2eeChannel: hoisted.begin,
  beginMobileE2eeChannelAttempt: vi.fn(),
  lockMobileE2eeChannelMode: vi.fn(),
  observeMobileAccountE2eeStatement: vi.fn(),
  recordMobileE2eeInitiatorDiagnostic: vi.fn(),
}));
vi.mock("../platform/e2eeRelayProvider.ts", () => ({
  makeMobileRelayE2eeProvider: () => vi.fn(),
}));
vi.mock("./runtimeConfig.ts", () => ({
  getMobileHostedConfig: () => ({ hubOrigin: "https://hub.example.test" }),
}));

import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { HostedRelayPreparationError } from "@ryco/client-runtime/relay";
import {
  disposeMobileRelaySocketContext,
  issueMobileRelayAttempt,
  MOBILE_ENROLLMENT_GATE_WAIT_MS,
  prepareMobileRelaySocketContext,
  providerForMobileRelaySocketContext,
  resetMobileAccountE2eeAttemptForTests,
} from "./accountE2eeAttempt.ts";
import { setMobileNativeE2eeEnrollmentCoordinator } from "./e2eeEnrollment.ts";
import type { MobileE2eeAttemptTarget } from "./e2eeAttempt.ts";

const READY = {
  namespace: { hubOrigin: "https://hub.example.test", accountId: `acct_${"a".repeat(22)}` },
  enrollment: {
    enrollmentId: `enr_${"e".repeat(22)}`,
    enrollmentRevision: 3,
    accountAuthEpoch: 1,
    deviceAuthEpoch: 1,
    status: "active",
  },
  identity: {
    publicKey: new Uint8Array(65),
    fingerprint: new Uint8Array(32),
    backing: "secure-enclave",
  },
  prekey: {
    agreementPublicKey: new Uint8Array(32),
    agreementFingerprint: new Uint8Array(32),
    transcript: new Uint8Array([1]),
    signature: new Uint8Array(64),
    certificate: new Uint8Array([2]),
    certificateDigest: new Uint8Array(32),
    expiresAt: 5_000,
  },
} as const;

const authorizedResolution = () => ({
  kind: "authorized" as const,
  trustSource: "account-enrolled" as const,
  suiteId: 2 as const,
  ticket: "account-ticket",
  expiresAt: 2_000,
  grant: { claims: { nodePolicyGeneration: 9 } },
  effectiveRole: "operator" as const,
  capability: "ryco.rpc" as const,
  nodeCapabilityStatement: new Uint8Array([3]),
  dispose: hoisted.dispose,
});

beforeEach(() => {
  vi.clearAllMocks();
  resetMobileAccountE2eeAttemptForTests();
  hoisted.record = null;
  hostedHubStore.setState({
    accountStatus: "authenticated",
    account: { id: READY.namespace.accountId },
    selectedNode: {
      id: `node_${"n".repeat(22)}`,
      label: "Studio",
      environmentId: "env-1",
    },
    generation: 7,
  } as never);
  setMobileNativeE2eeEnrollmentCoordinator({
    getState: () => ({ status: "ready", generation: 4, ready: READY, errorCode: null }),
    subscribe: () => () => undefined,
    invalidate: hoisted.invalidateEnrollment,
  } as never);
  hoisted.resolveTrust.mockResolvedValue(authorizedResolution());
});

describe("mobile account E2EE relay attempt", () => {
  it("uses an atomic suite-0x02 ticket and grant for a fresh authenticated install", async () => {
    const prepared = await prepareMobileRelaySocketContext();
    expect(prepared.kind).toBe("account");
    const issued = await issueMobileRelayAttempt({
      nodeId: `node_${"n".repeat(22)}`,
      preparedSocketContext: prepared,
    });

    expect(issued).toMatchObject({ ticket: "account-ticket", expiresAt: 2_000 });
    expect(hoisted.issueRelayTicket).not.toHaveBeenCalled();
    expect(hoisted.resolveTrust).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "ryco.rpc",
        localTrustedIntroduction: false,
        verifiedPin: null,
      }),
    );
    expect(hoisted.begin).toHaveBeenCalledWith(
      expect.objectContaining({ trustSource: "account-enrolled", legacyPermitted: false }),
    );
    expect(providerForMobileRelaySocketContext(issued.preparedSocketContext)).toBeTypeOf(
      "function",
    );
    disposeMobileRelaySocketContext(issued.preparedSocketContext);
    disposeMobileRelaySocketContext(issued.preparedSocketContext);
    expect(hoisted.dispose).toHaveBeenCalledOnce();
  });

  it("keeps a locally verified pin on suite 0x01 ahead of account enrollment", async () => {
    hoisted.record = {
      state: "verified",
      index: { localNodeHandle: "local-1" },
    };
    const prepared = await prepareMobileRelaySocketContext();
    const issued = await issueMobileRelayAttempt({
      nodeId: `node_${"n".repeat(22)}`,
      preparedSocketContext: prepared,
    });

    expect(prepared.kind).toBe("local");
    expect(hoisted.localPrepare).toHaveBeenCalledOnce();
    expect(issued.ticket).toBe("legacy-ticket");
    expect(hoisted.resolveTrust).not.toHaveBeenCalled();
  });

  it("sends Request approval's pairing hello over suite 0x01, never the account grant", async () => {
    // `beginPairing` leaves exactly this record; the local attempt it resolves
    // to is pairing-only (§13.2 step 2), so the node sees one authenticated
    // 0x01 hello it can list for approval, and no application payload.
    hoisted.record = {
      state: "unverified",
      index: { localNodeHandle: "local-pairing" },
    };
    const prepared = await prepareMobileRelaySocketContext();
    const issued = await issueMobileRelayAttempt({
      nodeId: `node_${"n".repeat(22)}`,
      preparedSocketContext: prepared,
    });

    expect(prepared.kind).toBe("local");
    expect(hoisted.localPrepare).toHaveBeenCalledOnce();
    expect(hoisted.issueRelayTicket).toHaveBeenCalledOnce();
    expect(issued.ticket).toBe("legacy-ticket");
    expect(providerForMobileRelaySocketContext(issued.preparedSocketContext)).toBe(
      hoisted.localProvider,
    );
    expect(hoisted.resolveTrust).not.toHaveBeenCalled();
    expect(hoisted.begin).not.toHaveBeenCalled();
  });

  it("publishes a legacy consent's record as no-pin, never as a pending request", async () => {
    // §12.1.1's no-pin record carries a handle but never sent a pairing hello,
    // and it takes the account grant. The selection says which record it is so
    // the verification screen does not claim an approval request it never made.
    hoisted.record = {
      state: "none",
      index: { localNodeHandle: "local-legacy" },
    };
    const prepared = await prepareMobileRelaySocketContext();
    expect(prepared.kind).toBe("account");
    await issueMobileRelayAttempt({
      nodeId: `node_${"n".repeat(22)}`,
      preparedSocketContext: prepared,
    });

    expect(hoisted.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: expect.objectContaining({
          localNodeHandle: "local-legacy",
          localRecordState: "unpinned",
        }),
      }),
    );
  });

  it("opens no data attempt before enrollment is ready", async () => {
    vi.useFakeTimers();
    try {
      setMobileNativeE2eeEnrollmentCoordinator({
        getState: () => ({ status: "securing", generation: 5, ready: null, errorCode: null }),
        subscribe: () => () => undefined,
      } as never);
      const prepared = prepareMobileRelaySocketContext();
      const rejected = expect(prepared).rejects.toThrow("Native E2EE enrollment is not ready.");
      await vi.advanceTimersByTimeAsync(MOBILE_ENROLLMENT_GATE_WAIT_MS);
      await rejected;
      expect(hoisted.issueRelayTicket).not.toHaveBeenCalled();
      expect(hoisted.resolveTrust).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for an enrollment in progress instead of failing into the reconnect backoff", async () => {
    let state: { status: string; generation: number; ready: unknown; errorCode: null } = {
      status: "securing",
      generation: 5,
      ready: null,
      errorCode: null,
    };
    const listeners = new Set<() => void>();
    setMobileNativeE2eeEnrollmentCoordinator({
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      invalidate: hoisted.invalidateEnrollment,
    } as never);
    const prepared = prepareMobileRelaySocketContext();
    await Promise.resolve();
    expect(hoisted.resolveTrust).not.toHaveBeenCalled();
    state = { status: "ready", generation: 6, ready: READY, errorCode: null };
    for (const listener of listeners) listener();
    await expect(prepared).resolves.toMatchObject({ kind: "account" });
    // Only the module's own subscription remains: the wait released its listener.
    expect(listeners.size).toBe(1);
  });

  it("fails at once when the enrollment settles unavailable", async () => {
    let state = {
      status: "retrying",
      generation: 5,
      ready: null,
      errorCode: null as string | null,
    };
    const listeners = new Set<() => void>();
    setMobileNativeE2eeEnrollmentCoordinator({
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as never);
    const prepared = prepareMobileRelaySocketContext();
    state = {
      status: "unavailable",
      generation: 6,
      ready: null,
      errorCode: "enrollment_unavailable",
    };
    for (const listener of listeners) listener();
    await expect(prepared).rejects.toThrow("Native E2EE enrollment is not ready.");
  });

  it("surfaces an unsupported node as incompatible without native plaintext fallback", async () => {
    hoisted.resolveTrust.mockResolvedValueOnce({
      kind: "blocked",
      reason: "node-update-required",
    });
    const prepared = await prepareMobileRelaySocketContext();

    await expect(
      issueMobileRelayAttempt({
        nodeId: `node_${"n".repeat(22)}`,
        preparedSocketContext: prepared,
      }),
    ).rejects.toMatchObject({
      failure: { kind: "incompatible", retryable: false },
    });
    expect(hoisted.issueRelayTicket).not.toHaveBeenCalled();
    expect(hoisted.begin).not.toHaveBeenCalled();
  });

  it.each(["policy-rollback", "account-authorization-invalid", "verified-pin-conflict"])(
    "says that %s is a verdict on the machine, not a failed attempt",
    async (reason) => {
      hoisted.resolveTrust.mockResolvedValueOnce({ kind: "blocked", reason });
      const prepared = await prepareMobileRelaySocketContext();
      await expect(
        issueMobileRelayAttempt({
          nodeId: `node_${"n".repeat(22)}`,
          preparedSocketContext: prepared,
        }),
      ).rejects.toMatchObject({
        failure: { kind: "protocol", retryable: false, securityVerdict: true },
      });
    },
  );

  it("carries Hub retry guidance into the relay reconnect policy", async () => {
    hoisted.resolveTrust.mockResolvedValueOnce({
      kind: "recovery-required",
      reason: "account-authorization-unavailable",
      retryAfterMs: 42_000,
    });
    const prepared = await prepareMobileRelaySocketContext();

    await expect(
      issueMobileRelayAttempt({
        nodeId: `node_${"n".repeat(22)}`,
        preparedSocketContext: prepared,
      }),
    ).rejects.toMatchObject({
      failure: { kind: "network", retryable: true, retryAfterMs: 42_000 },
    });
    expect(hoisted.issueRelayTicket).not.toHaveBeenCalled();
  });

  it("erases and rejects an account grant that resolves after an account switch", async () => {
    let resolveGrant!: (value: ReturnType<typeof authorizedResolution>) => void;
    hoisted.resolveTrust.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGrant = resolve;
        }),
    );
    const prepared = await prepareMobileRelaySocketContext();
    const issuing = issueMobileRelayAttempt({
      nodeId: `node_${"n".repeat(22)}`,
      preparedSocketContext: prepared,
    });

    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: { id: `acct_${"b".repeat(22)}` },
      selectedNode: {
        id: `node_${"n".repeat(22)}`,
        label: "Studio",
        environmentId: "env-1",
      },
      generation: 8,
    } as never);
    resolveGrant(authorizedResolution());

    const failure = await issuing.then(
      () => null,
      (error: HostedRelayPreparationError) => error.failure,
    );
    expect(failure).toMatchObject({ kind: "protocol", retryable: false });
    // The selection moved on, which says nothing about the machine.
    expect(failure).not.toHaveProperty("securityVerdict");
    expect(hoisted.dispose).toHaveBeenCalledOnce();
    expect(hoisted.begin).not.toHaveBeenCalled();
  });

  it("invalidates native enrollment immediately when the Hub reports revocation", async () => {
    hoisted.resolveTrust.mockResolvedValueOnce({
      kind: "blocked",
      reason: "enrollment-revoked",
    });
    const prepared = await prepareMobileRelaySocketContext();

    await expect(
      issueMobileRelayAttempt({
        nodeId: `node_${"n".repeat(22)}`,
        preparedSocketContext: prepared,
      }),
    ).rejects.toMatchObject({ failure: { kind: "revoked", retryable: false } });
    expect(hoisted.invalidateEnrollment).toHaveBeenCalledWith("revoked");
    expect(hoisted.begin).not.toHaveBeenCalled();
  });

  describe("with a channel target", () => {
    const TARGET_NODE = `node_${"t".repeat(22)}`;

    function target(): {
      readonly target: MobileE2eeAttemptTarget;
      readonly supersede: () => void;
    } {
      let current = true;
      return {
        target: {
          nodeId: TARGET_NODE,
          nodeLabel: "Workshop",
          environmentId: "env-target" as MobileE2eeAttemptTarget["environmentId"],
          generation: 42,
          isCurrent: () => current,
        },
        supersede: () => {
          current = false;
        },
      };
    }

    it.each([
      ["verified pin", "verified"],
      ["pairing", "unverified"],
    ])(
      "prepares the local %s branch for the target's node and generation, not the selection's",
      async (_name, state) => {
        hoisted.record = { state, index: { localNodeHandle: "local-target" } };
        const { target: channelTarget } = target();

        const prepared = await prepareMobileRelaySocketContext(channelTarget);

        expect(prepared).toMatchObject({
          kind: "local",
          target: channelTarget,
          selection: {
            nodeId: TARGET_NODE,
            nodeLabel: "Workshop",
            environmentId: "env-target",
            generation: 42,
          },
        });
        expect(hoisted.resolveRecord).toHaveBeenCalledWith(
          expect.objectContaining({ nodeId: TARGET_NODE }),
        );
        expect(hoisted.localPrepare).toHaveBeenCalledWith(channelTarget);
        expect(hoisted.localResolve).toHaveBeenCalledWith(channelTarget);

        // The selected node is a different one; the ticket is for the target.
        const issued = await issueMobileRelayAttempt({
          nodeId: TARGET_NODE,
          preparedSocketContext: prepared,
        });
        expect(hoisted.issueRelayTicket).toHaveBeenCalledWith(TARGET_NODE);
        expect(providerForMobileRelaySocketContext(issued.preparedSocketContext)).toBe(
          hoisted.localProvider,
        );
      },
    );

    it("still prepares when nothing is selected", async () => {
      hostedHubStore.setState({ selectedNode: null } as never);
      hoisted.record = { state: "verified", index: { localNodeHandle: "local-target" } };

      await expect(prepareMobileRelaySocketContext(target().target)).resolves.toMatchObject({
        kind: "local",
        selection: { nodeId: TARGET_NODE },
      });
    });

    it("throws selection changed when the target is superseded during the enrollment wait", async () => {
      let state: { status: string; generation: number; ready: unknown; errorCode: null } = {
        status: "securing",
        generation: 5,
        ready: null,
        errorCode: null,
      };
      const listeners = new Set<() => void>();
      setMobileNativeE2eeEnrollmentCoordinator({
        getState: () => state,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      } as never);
      hoisted.record = { state: "verified", index: { localNodeHandle: "local-target" } };
      const channel = target();

      const prepared = prepareMobileRelaySocketContext(channel.target);
      channel.supersede();
      state = { status: "ready", generation: 6, ready: READY, errorCode: null };
      for (const listener of listeners) listener();

      await expect(prepared).rejects.toThrow("Hosted node selection changed.");
      expect(hoisted.localPrepare).not.toHaveBeenCalled();
    });

    it("refuses to issue an account grant for a target superseded after preparation", async () => {
      const channel = target();
      const prepared = await prepareMobileRelaySocketContext(channel.target);
      expect(prepared).toMatchObject({ kind: "account", selection: { nodeId: TARGET_NODE } });

      channel.supersede();

      await expect(
        issueMobileRelayAttempt({ nodeId: TARGET_NODE, preparedSocketContext: prepared }),
      ).rejects.toThrow("Hosted node selection changed.");
      expect(hoisted.resolveTrust).not.toHaveBeenCalled();
    });

    it("keeps a target's account grant when the selection moves", async () => {
      const prepared = await prepareMobileRelaySocketContext(target().target);
      hostedHubStore.setState({ selectedNode: null, generation: 99 } as never);

      const issued = await issueMobileRelayAttempt({
        nodeId: TARGET_NODE,
        preparedSocketContext: prepared,
      });

      expect(issued.ticket).toBe("account-ticket");
      expect(hoisted.resolveTrust).toHaveBeenCalledWith(
        expect.objectContaining({ node: { nodeId: TARGET_NODE, accountGrantAllowed: true } }),
      );
      expect(hoisted.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          selection: expect.objectContaining({ nodeId: TARGET_NODE, environmentId: "env-target" }),
        }),
      );
    });
  });
});
