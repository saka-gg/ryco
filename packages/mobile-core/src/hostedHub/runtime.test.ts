import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../test/support/eventually.ts";
const hoisted = vi.hoisted(() => ({
  readMobileHostedConfig: vi.fn(),
  createMobileDpopSigner: vi.fn(),
  nativeAuthorization: {
    callbackUri: () => "ryco-dev://hosted/complete",
    deviceLabel: () => "Ryco mobile",
    randomBytes: async (length: number) => new Uint8Array(length),
    sha256: async () => new Uint8Array(32),
    openSystemBrowser: async () => ({ type: "cancel" as const }),
  },
  hydrate: vi.fn(async () => {}),
  bootstrap: vi.fn(async () => {}),
  calls: [] as string[],
  bearerToken: "token" as string | null,
  profileRaw: null as string | null,
  trustRevision: 0,
  trustListeners: new Set<() => void>(),
  prepareCalls: 0,
  preparedTargets: [] as unknown[],
  disposeCalls: 0,
  disposedEnvironments: [] as string[],
  resetSessionCalls: 0,
  resetEnvironments: [] as (string | undefined)[],
  environmentConnection: { kind: "primary" },
  createHostedEnvironmentConnection: vi.fn(),
}));

vi.mock("../platform/dpopSigner.ts", () => ({
  createMobileDpopSigner: hoisted.createMobileDpopSigner,
}));
vi.mock("../platform/nativeAuthorization.ts", () => ({
  mobileNativeAuthorization: hoisted.nativeAuthorization,
}));
vi.mock("../platform/e2eeTrustStore.ts", () => ({
  mobileE2eeTrustStore: {
    hydrate: async () => {
      hoisted.calls.push("trust-hydrate");
    },
    // The §4.4 attempt is re-resolved on every committed trust decision, so the
    // runtime subscribes to the document as well as to the selection.
    revision: () => hoisted.trustRevision,
    subscribe: (listener: () => void) => {
      hoisted.trustListeners.add(listener);
      return () => hoisted.trustListeners.delete(listener);
    },
  },
}));
vi.mock("./e2eeAttempt.ts", () => ({
  disposeMobileRelayE2eeAttempt: () => {
    hoisted.disposeCalls += 1;
  },
  disposeMobileRelayE2eeAttemptFor: (environmentId: string) => {
    hoisted.disposedEnvironments.push(environmentId);
  },
  prepareMobileRelayE2eeAttempt: (target?: unknown) => {
    hoisted.prepareCalls += 1;
    hoisted.preparedTargets.push(target);
    return Promise.resolve();
  },
  resolveMobileRelayE2eeProvider: () => undefined,
}));
// The relay connection itself is covered in primaryConnection.test.ts; here only
// its installation on the connection seam matters.
vi.mock("./primaryConnection.ts", () => ({
  createHostedEnvironmentConnection: hoisted.createHostedEnvironmentConnection,
}));
vi.mock("./e2eeSession.ts", () => ({
  getMobileE2eeSessionState: () => ({ event: null }),
  resetMobileE2eeSession: (environmentId?: string) => {
    hoisted.resetSessionCalls += 1;
    hoisted.resetEnvironments.push(environmentId);
  },
  subscribeMobileE2eeSession: () => () => undefined,
}));
vi.mock("../platform/sessionCredentials.ts", () => ({
  hydrateMobileHostedSessionToken: async () => {
    hoisted.calls.push("hydrate");
    await hoisted.hydrate();
  },
  mobileSessionCredentials: {
    mode: "bearer",
    readCsrfToken: () => null,
    writeCsrfToken: () => {},
    readBearerToken: () => hoisted.bearerToken,
    writeBearerToken: () => {},
  },
}));
// The node lifecycle reaches the whole connection registry; the wiring under
// test only needs it to be the right shape.
vi.mock("./nodeLifecycle.ts", () => ({
  mobileHostedNodeLifecycle: {
    activate: async () => undefined,
    suspend: async () => undefined,
    deactivate: async () => undefined,
    clearNodeScopedState: () => undefined,
    writePrimaryEnvironmentDescriptor: () => undefined,
    connectPrimaryEnvironment: () => undefined,
    disconnectPrimaryEnvironment: async () => undefined,
    setActiveEnvironmentId: () => undefined,
    connectEnvironment: () => undefined,
    releaseEnvironment: async () => undefined,
    suspendEnvironment: async () => undefined,
    requestEnvironmentReconcile: () => undefined,
  },
}));

vi.mock("@ryco/client-runtime/authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ryco/client-runtime/authorization")>();
  return {
    ...actual,
    // Installing the runtime (and with it the relay socket factory) is where a
    // channel first becomes possible, so that is what the ordering marker records.
    configureHostedRuntime: vi.fn(
      (...[configuration, api]: Parameters<typeof actual.configureHostedRuntime>) => {
        hoisted.calls.push("configure");
        return actual.configureHostedRuntime(configuration, api);
      },
    ),
    configureHostedEnvironmentSessions: vi.fn(actual.configureHostedEnvironmentSessions),
  };
});
vi.mock("@ryco/client-runtime/authorization/e2ee", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ryco/client-runtime/authorization/e2ee")>();
  return {
    ...actual,
    createNativeE2eeEnrollmentCoordinator: vi.fn(actual.createNativeE2eeEnrollmentCoordinator),
  };
});

import { installFakeHubHost } from "../../test/support/fakeHubHost.ts";
import { hubNode } from "../../test/support/hubFixtures.ts";
import {
  configureHostedEnvironmentSessions,
  configureHostedRuntime,
  getHostedEnvironmentSessions,
  getHostedRuntimeConfiguration,
  hostedHubController,
  hostedHubStore,
  resetHostedEnvironmentSessionsForTests,
  subscribeHostedAccountEnded,
  type HostedHubNode,
} from "@ryco/client-runtime/authorization";
import { createNativeE2eeEnrollmentCoordinator } from "@ryco/client-runtime/authorization/e2ee";
import type { EnvironmentId } from "@ryco/contracts";

import {
  configureMobileHostedRuntime,
  ensureMobileHostedDeviceKey,
  ensureMobileHostedSession,
  invalidateMobileHostedRuntime,
  isMobileHostedModeAvailable,
  resetMobileHostedRuntimeForTests,
} from "./runtime.ts";
import {
  createHubProfile,
  resetMobileHubProfileCacheForTests,
  serializeHubProfile,
} from "./hubProfile.ts";
import { getCachedHubNodeRoster } from "./nodeRoster.ts";
import { installHubRosterMirror } from "./rosterMirror.ts";
import { resetMobileHostedRuntimeConfigForTests } from "./runtimeConfig.ts";
import { getMobileHostedUnavailableReason } from "./runtimeAvailability.ts";
import {
  createHostedEnvironmentConnectionIfLoaded,
  createHostedPrimaryConnectionIfLoaded,
} from "./primaryConnectionFactory.ts";

const HOSTED_CONFIG = {
  hubOrigin: "https://hub.example.test",
  appUrl: "https://app.ryco.space/",
  relyingParty: "app.ryco.space",
};

const signer = { sign: async () => "proof" };

/** The ordering markers, without the signer creation that overlaps them. */
function orderedCalls(): string[] {
  return hoisted.calls.filter((entry) => entry !== "signer");
}

beforeEach(() => {
  resetMobileHubProfileCacheForTests();
  resetMobileHostedRuntimeForTests();
  resetMobileHostedRuntimeConfigForTests();
  hoisted.calls.length = 0;
  hoisted.bearerToken = "token";
  hoisted.profileRaw = null;
  hoisted.trustRevision = 0;
  hoisted.trustListeners.clear();
  hoisted.prepareCalls = 0;
  hoisted.preparedTargets.length = 0;
  hoisted.disposeCalls = 0;
  hoisted.disposedEnvironments.length = 0;
  hoisted.resetSessionCalls = 0;
  hoisted.resetEnvironments.length = 0;
  resetHostedEnvironmentSessionsForTests();
  vi.clearAllMocks();
  hoisted.hydrate.mockResolvedValue(undefined);
  hoisted.readMobileHostedConfig.mockReturnValue(HOSTED_CONFIG);
  installFakeHubHost({
    kv: () => ({
      getItem: async () => hoisted.profileRaw,
      setItem: async () => {},
      removeItem: async () => {},
    }),
    build: () => ({
      platform: "ios",
      variant: "production",
      appVersion: "1.0.0",
      deviceLabel: "Test phone",
      hosted: hoisted.readMobileHostedConfig(),
    }),
  });
  // Signer creation overlaps the keychain reads, so it is recorded separately
  // and left out of the ordering assertions below.
  hoisted.createMobileDpopSigner.mockImplementation(async () => {
    hoisted.calls.push("signer");
    return signer;
  });
  vi.spyOn(hostedHubController, "bootstrap").mockImplementation(async () => {
    hoisted.calls.push("bootstrap");
  });
});

describe("hosted runtime configuration", () => {
  it("supplies every field the runtime contract requires", async () => {
    await expect(configureMobileHostedRuntime()).resolves.toBe(true);

    expect(createNativeE2eeEnrollmentCoordinator).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedMaximumRole: "owner",
        requestedCapabilities: ["ryco.rpc"],
      }),
    );
    const configuration = getHostedRuntimeConfiguration();
    expect(typeof configuration.endpoint.origin).toBe("function");
    expect(typeof configuration.httpClient.fetch).toBe("function");
    expect(typeof configuration.passkeyCeremony.authenticate).toBe("function");
    expect(typeof configuration.passkeyCeremony.register).toBe("function");
    expect(configuration.sessionCredentials.mode).toBe("bearer");
    expect(configuration.dpopSigner).toBe(signer);
    expect(configuration.nativeAuthorization).toBe(hoisted.nativeAuthorization);
    // Another attempt has to fit in the 30 seconds a session has to get ready.
    expect(configuration.relayAttemptRequestDeadlineMs).toBe(10_000);
    expect(configuration.environmentSessions).toBe("retained");
    expect(typeof configuration.nodeLifecycle.connectEnvironment).toBe("function");
    expect(typeof configuration.nodeLifecycle.releaseEnvironment).toBe("function");
    expect(typeof configuration.nodeLifecycle.suspendEnvironment).toBe("function");
    expect(typeof configuration.nodeLifecycle.requestEnvironmentReconcile).toBe("function");
    expect(typeof configuration.isForeground).toBe("function");
    expect(typeof configuration.subscribeForeground).toBe("function");
    expect(typeof configuration.hasPendingRelayRequests).toBe("function");
    expect(configuration.demandDrivenDirectoryRefresh).toBe(true);
    expect(typeof configuration.resetRelayAttemptFactory).toBe("function");
    expect(typeof configuration.relayUrl).toBe("function");
    expect(typeof configuration.createRelaySocket).toBe("function");
  });

  it("hands enrollment recovery to the shared coordinator on the runtime's own lifecycle", async () => {
    await configureMobileHostedRuntime();
    const { timers, subscribeForeground } = getHostedRuntimeConfiguration();

    // One retry policy, in client-runtime: this app supplies the same bound
    // timers and once-per-transition foreground signal the runtime uses.
    expect(createNativeE2eeEnrollmentCoordinator).toHaveBeenCalledWith(
      expect.objectContaining({
        recovery: expect.objectContaining({ timers, subscribeForeground }),
      }),
    );
  });

  it("installs the environment relay connection on the seam as soon as it loads", () => {
    // The connection code on the launch path never imports the relay
    // connection; this lazily loaded module installs it before any session can
    // exist.
    hoisted.createHostedEnvironmentConnection.mockReturnValue(hoisted.environmentConnection);
    const input = {} as Parameters<typeof createHostedEnvironmentConnectionIfLoaded>[0];

    expect(createHostedEnvironmentConnectionIfLoaded(input)).toBe(hoisted.environmentConnection);
    expect(hoisted.createHostedEnvironmentConnection).toHaveBeenCalledWith(input);
  });

  it("never builds the driver's selection-following primary connection", async () => {
    // Every hosted connection goes through the controller's bounded connect
    // path; a primary built by the driver would bypass its cap and fencing.
    await configureMobileHostedRuntime();
    const deps = {} as Parameters<typeof createHostedPrimaryConnectionIfLoaded>[0];

    expect(createHostedPrimaryConnectionIfLoaded(deps)).toBeNull();
    expect(hoisted.createHostedEnvironmentConnection).not.toHaveBeenCalled();
  });

  it("gives the environment session registry the runtime's bound timers first", async () => {
    await configureMobileHostedRuntime();
    const { timers } = getHostedRuntimeConfiguration();
    const ports = vi.mocked(configureHostedEnvironmentSessions).mock.calls[0]![0];

    // Before the runtime is configured, so no session deadline is ever armed
    // on another clock.
    expect(vi.mocked(configureHostedEnvironmentSessions).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(configureHostedRuntime).mock.invocationCallOrder[0]!,
    );
    expect(ports.now).toBe(timers.now);
    const handle = ports.setTimeout(() => undefined, 0);
    ports.clearTimeout(handle);
  });

  it("targets the Hub public origin, which is what the proof signs into htu", async () => {
    await configureMobileHostedRuntime();
    expect(getHostedRuntimeConfiguration().endpoint.origin()).toBe(HOSTED_CONFIG.hubOrigin);
  });

  it("passes bound timer wrappers, never raw platform methods", async () => {
    await configureMobileHostedRuntime();
    const { timers } = getHostedRuntimeConfiguration();

    // Unbound platform methods throw "Illegal invocation" under React Native.
    expect(timers.setTimeout).not.toBe(globalThis.setTimeout);
    expect(timers.clearTimeout).not.toBe(globalThis.clearTimeout);
    expect(timers.queueMicrotask).not.toBe(globalThis.queueMicrotask);
    expect(timers.now).not.toBe(Date.now);

    expect(typeof timers.now()).toBe("number");
    const handle = timers.setTimeout(() => {}, 0);
    timers.clearTimeout(handle);
    await new Promise<void>((resolve) => timers.queueMicrotask(resolve));
  });

  it("is idempotent across repeated calls", async () => {
    await configureMobileHostedRuntime();
    const first = getHostedRuntimeConfiguration();
    await configureMobileHostedRuntime();
    await configureMobileHostedRuntime();

    expect(getHostedRuntimeConfiguration()).toBe(first);
    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(1);
  });

  it.each(["invalidate", "test-reset"] as const)(
    "revokes the warm attempt on hosted runtime %s",
    async (terminal) => {
      await configureMobileHostedRuntime();
      const disposals = hoisted.disposeCalls;

      if (terminal === "invalidate") invalidateMobileHostedRuntime();
      else resetMobileHostedRuntimeForTests();

      // Production disposal revokes a pending borrow's lifetime; the attempt
      // suite holds an actual read open across both disposal and test reset.
      expect(hoisted.disposeCalls).toBe(disposals + 1);
      expect(hoisted.resetSessionCalls).toBeGreaterThan(0);
    },
  );

  it("drops an account left waiting on the previous Hub when the profile changes", async () => {
    await configureMobileHostedRuntime();
    const clearAccount = vi.spyOn(hostedHubController, "clearAccount");
    hostedHubStore.setState({ accountStatus: "unavailable", account: null } as never);

    invalidateMobileHostedRuntime();

    // Its access retry would otherwise bootstrap through the previous Hub's API.
    expect(clearAccount).toHaveBeenCalledWith("signed-out");
    expect(hostedHubStore.getState().accountStatus).toBe("signed-out");
  });

  // The steps of Settings > Hub address for an account it cannot sign out at the old Hub.
  it.each(["unavailable", "session-expired"] as const)(
    "leaves nothing of the old Hub's machines when its address changes while %s",
    async (accountStatus) => {
      await configureMobileHostedRuntime();
      const forgotten: string[] = [];
      const machine = hubNode("old");
      hostedHubStore.setState({
        accountStatus: "authenticated",
        directoryStatus: "ready",
        nodes: [machine],
      });
      const stop = installHubRosterMirror({
        store: hostedHubStore,
        subscribeAccountEnded: subscribeHostedAccountEnded,
        now: () => 1,
        hasDirectEnvironment: () => false,
        forgetEnvironment: (environmentId) => forgotten.push(environmentId),
      });
      hostedHubStore.setState({ accountStatus, directoryStatus: "idle", nodes: [] });

      await hostedHubController.expireSession();
      expect(forgotten).toEqual([]);
      invalidateMobileHostedRuntime();

      expect(forgotten).toEqual([machine.environmentId]);
      expect(getCachedHubNodeRoster()).toEqual([]);
      stop();
    },
  );

  it("leaves an authenticated account to the profile-change flow", async () => {
    await configureMobileHostedRuntime();
    const clearAccount = vi.spyOn(hostedHubController, "clearAccount").mockResolvedValue();
    hostedHubStore.setState({ accountStatus: "authenticated" } as never);

    invalidateMobileHostedRuntime();

    expect(clearAccount).not.toHaveBeenCalled();
  });

  it("does not prepare an application channel before native enrollment is ready", async () => {
    hostedHubStore.setState({
      accountStatus: "signed-out",
      account: null,
      selectedNode: null,
      generation: 0,
    } as never);
    await configureMobileHostedRuntime();
    const prepareAtStart = hoisted.prepareCalls;

    const account = (id: string) => ({ id }) as never;
    const node = (id: string) =>
      ({
        id,
        environmentId: `env_${id}`,
        presence: { online: true, lastHeartbeatAt: null },
      }) as never;
    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: account("a\u0000b"),
      selectedNode: node("c"),
      generation: 1,
    } as never);
    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: account("a"),
      selectedNode: node("b\u0000c"),
      generation: 1,
    } as never);
    expect(hoisted.prepareCalls).toBe(prepareAtStart);

    // A repeated notification for the same primitive snapshot is deduplicated.
    hostedHubStore.setState({ accountStatus: "authenticated" } as never);
    expect(hoisted.prepareCalls).toBe(prepareAtStart);

    hostedHubStore.setState({ generation: 2 } as never);
    expect(hoisted.prepareCalls).toBe(prepareAtStart);

    hoisted.trustRevision += 1;
    for (const listener of hoisted.trustListeners) listener();
    expect(hoisted.prepareCalls).toBe(prepareAtStart);

    hostedHubStore.setState({
      accountStatus: "signed-out",
      account: null,
      selectedNode: null,
    } as never);
    const disposals = hoisted.disposeCalls;
    hostedHubStore.setState({ account: account("") } as never);
    expect(hoisted.disposeCalls).toBe(disposals + 1);
  });
});

describe("the §4.4 attempt watcher", () => {
  const ACCOUNT_ID = "acct_watch";

  afterEach(() => {
    hostedHubStore.setState({
      accountStatus: "signed-out",
      account: null,
      selectedNode: null,
    } as never);
  });

  /** An enrollment that is already ready, so the watcher primes channels. */
  function readyEnrollment(): void {
    vi.mocked(createNativeE2eeEnrollmentCoordinator).mockReturnValueOnce({
      getState: () => ({
        status: "ready",
        generation: 1,
        ready: { namespace: { hubOrigin: HOSTED_CONFIG.hubOrigin, accountId: ACCOUNT_ID } },
        errorCode: null,
      }),
      subscribe: () => () => undefined,
      ensure: async () => undefined,
      invalidate: async () => undefined,
    } as never);
  }

  function node(id: string, environmentId: string): HostedHubNode {
    return {
      id,
      environmentId: environmentId as EnvironmentId,
      label: `Label ${id}`,
      platformOs: "darwin",
      platformArch: "arm64",
      clientVersion: "1",
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: null,
      revokedAt: null,
      revocationReasonCode: null,
      grant: { id: `grant_${id}`, role: "owner" },
      effectiveRole: "owner",
      presence: { online: true, lastHeartbeatAt: null },
    };
  }

  function signIn(selected: HostedHubNode | null): void {
    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: { id: ACCOUNT_ID } as never,
      selectedNode: selected,
      generation: 1,
    } as never);
  }

  /** A record with a connection requested, as the controller leaves it. */
  function connect(entry: HostedHubNode): number {
    const sessions = getHostedEnvironmentSessions();
    const record = sessions.ensureRecord(entry);
    sessions.markConnectRequested(record.environmentId, record.generation);
    return record.generation;
  }

  function targets(): { nodeId: string; environmentId: string; generation: number }[] {
    return (
      hoisted.preparedTargets as (
        | { nodeId: string; environmentId: string; generation: number }
        | undefined
      )[]
    )
      .filter((target) => target !== undefined)
      .map(({ nodeId, environmentId, generation }) => ({ nodeId, environmentId, generation }));
  }

  describe("with retained environment sessions", () => {
    beforeEach(async () => {
      readyEnrollment();
      signIn(node("node_a", "env_a"));
      await configureMobileHostedRuntime();
    });

    it("primes every connected record for its own node and record generation", () => {
      const generationA = connect(node("node_a", "env_a"));
      const generationB = connect(node("node_b", "env_b"));

      expect(targets()).toEqual([
        { nodeId: "node_a", environmentId: "env_a", generation: generationA },
        { nodeId: "node_b", environmentId: "env_b", generation: generationB },
      ]);
      // Never the selection-following form.
      expect(hoisted.preparedTargets).not.toContain(undefined);
    });

    it("fences each target by its record generation", () => {
      connect(node("node_b", "env_b"));
      const [target] = hoisted.preparedTargets as { isCurrent: () => boolean }[];
      expect(target!.isCurrent()).toBe(true);

      getHostedEnvironmentSessions().renew("env_b" as never);

      expect(target!.isCurrent()).toBe(false);
    });

    it("resets nothing when the selection is cleared", () => {
      connect(node("node_a", "env_a"));
      connect(node("node_b", "env_b"));
      const prepares = hoisted.prepareCalls;

      hostedHubStore.setState({ selectedNode: null } as never);

      expect(hoisted.disposeCalls).toBe(0);
      expect(hoisted.disposedEnvironments).toEqual([]);
      expect(hoisted.resetEnvironments).toEqual([]);
      expect(hoisted.prepareCalls).toBe(prepares);
    });

    it("resets only a removed record's environment", () => {
      connect(node("node_a", "env_a"));
      connect(node("node_b", "env_b"));

      getHostedEnvironmentSessions().release("env_b" as never);

      expect(hoisted.disposedEnvironments).toEqual(["env_b"]);
      expect(hoisted.resetEnvironments).toEqual(["env_b"]);
      expect(hoisted.disposeCalls).toBe(0);
    });

    it("resets a renewed record's environment and primes its new generation", () => {
      connect(node("node_a", "env_a"));
      connect(node("node_b", "env_b"));
      hoisted.preparedTargets.length = 0;

      const renewed = getHostedEnvironmentSessions().renew("env_b" as never)!;
      expect(hoisted.disposedEnvironments).toEqual(["env_b"]);
      expect(hoisted.resetEnvironments).toEqual(["env_b"]);
      // Renewed, but nothing is requested for the new generation yet.
      expect(targets()).toEqual([]);

      getHostedEnvironmentSessions().markConnectRequested(
        renewed.environmentId,
        renewed.generation,
      );
      expect(targets()).toEqual([
        { nodeId: "node_b", environmentId: "env_b", generation: renewed.generation },
      ]);
    });

    it("re-primes every connected record when the trust document changes", () => {
      connect(node("node_a", "env_a"));
      connect(node("node_b", "env_b"));
      hoisted.preparedTargets.length = 0;

      hoisted.trustRevision += 1;
      for (const listener of hoisted.trustListeners) listener();

      // Records are listed most recently accessed first; the order is not the point.
      expect(
        targets()
          .map((target) => target.environmentId)
          .toSorted(),
      ).toEqual(["env_a", "env_b"]);
    });

    it("revokes every attempt and projection on sign-out", () => {
      connect(node("node_a", "env_a"));
      connect(node("node_b", "env_b"));

      hostedHubStore.setState({
        accountStatus: "signed-out",
        account: null,
        selectedNode: null,
      } as never);

      expect(hoisted.disposeCalls).toBe(1);
      expect(hoisted.resetEnvironments).toEqual([undefined]);
    });
  });

  it("prepares nothing for a selected node until a connection is requested for it", async () => {
    readyEnrollment();
    signIn(node("node_a", "env_a"));
    await configureMobileHostedRuntime();

    // The selection is only a cursor: no selection-following attempt.
    expect(hoisted.preparedTargets).toEqual([]);

    const generation = connect(node("node_a", "env_a"));
    expect(targets()).toEqual([{ nodeId: "node_a", environmentId: "env_a", generation }]);
  });
});

describe("fail-closed configuration", () => {
  it("does not configure when hosted mode is unconfigured", async () => {
    hoisted.readMobileHostedConfig.mockReturnValue(null);

    await expect(configureMobileHostedRuntime()).resolves.toBe(false);
    expect(isMobileHostedModeAvailable()).toBe(false);
    expect(hoisted.createMobileDpopSigner).not.toHaveBeenCalled();
  });

  it("does not configure when no hardware device key is available", async () => {
    // Hardware-backed key or no hosted session at all: there is no software
    // fallback, because that would reduce DPoP to bare bearer assurance.
    hoisted.createMobileDpopSigner.mockRejectedValue(new Error("no enclave"));

    await expect(configureMobileHostedRuntime()).resolves.toBe(false);
    expect(isMobileHostedModeAvailable()).toBe(false);
  });

  it("resolves ensureMobileHostedSession without bootstrapping when unavailable", async () => {
    hoisted.readMobileHostedConfig.mockReturnValue(null);

    await expect(ensureMobileHostedSession()).resolves.toBeUndefined();
    expect(hoisted.calls).not.toContain("bootstrap");
  });

  it("retries hardware key access after an unavailable session setup", async () => {
    hoisted.createMobileDpopSigner.mockRejectedValueOnce(new Error("locked"));
    await ensureMobileHostedSession();
    expect(isMobileHostedModeAvailable()).toBe(false);
    expect(hoisted.calls).not.toContain("bootstrap");

    await ensureMobileHostedSession();
    expect(isMobileHostedModeAvailable()).toBe(true);
    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(2);
    expect(hoisted.calls.filter((entry) => entry === "bootstrap")).toHaveLength(1);
  });

  it("keeps a locked saved session retryable without bootstrapping as signed out", async () => {
    hoisted.hydrate.mockRejectedValueOnce(new Error("locked"));
    await ensureMobileHostedSession();
    expect(getMobileHostedUnavailableReason()).toBe("credential-storage");
    expect(hoisted.calls).not.toContain("bootstrap");

    await ensureMobileHostedSession();
    expect(getMobileHostedUnavailableReason()).toBeNull();
    expect(isMobileHostedModeAvailable()).toBe(true);
  });

  it("makes a compatible saved Hub profile authoritative", async () => {
    hoisted.profileRaw = serializeHubProfile(
      createHubProfile({
        origin: "https://self-hosted.ryco.dev",
        compatibility: {
          status: "compatible",
          checkedAt: 1234,
          protocolVersion: 1,
          handoffVersion: 1,
          relyingPartyId: "self-hosted.ryco.dev",
        },
      })!,
    );

    await ensureMobileHostedSession();

    expect(isMobileHostedModeAvailable()).toBe(true);
    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(1);
    expect(orderedCalls()).toEqual(["hydrate", "trust-hydrate", "configure", "bootstrap"]);
    expect(getHostedRuntimeConfiguration().endpoint.origin()).toBe("https://self-hosted.ryco.dev");
  });

  it("does not send a credential to an unchecked saved Hub", async () => {
    hoisted.profileRaw = serializeHubProfile(
      createHubProfile({ origin: "https://unchecked.ryco.dev" })!,
    );

    await ensureMobileHostedSession();

    expect(isMobileHostedModeAvailable()).toBe(false);
    expect(hoisted.createMobileDpopSigner).not.toHaveBeenCalled();
    expect(hoisted.calls).not.toContain("hydrate");
    expect(hoisted.calls).not.toContain("bootstrap");
  });
});

describe("session bootstrap ordering", () => {
  it("hydrates the bearer token before bootstrap runs", async () => {
    // `readBearerToken()` is synchronous, so a bootstrap that ran first would
    // read null, fail `restoreSession` with a 401, and drop an authenticated
    // user to the bootstrap-availability probe.
    await ensureMobileHostedSession();

    expect(orderedCalls()).toEqual(["hydrate", "trust-hydrate", "configure", "bootstrap"]);
  });

  it("hydrates the §13 trust store before any channel can exist", async () => {
    // docs/relay-e2ee-protocol.md §4.4 requires every latch and pin guard to be
    // evaluable at `channel.accept` from client-anchored state alone, and §13.1.1
    // makes an unread store UNEXPECTED rather than legacy-eligible. The load must
    // therefore precede `configureMobileHostedRuntime`, which is what installs
    // the relay socket factory.
    await ensureMobileHostedSession();

    expect(hoisted.calls.indexOf("trust-hydrate")).toBeGreaterThanOrEqual(0);
    expect(hoisted.calls.indexOf("trust-hydrate")).toBeLessThan(hoisted.calls.indexOf("configure"));
    expect(hoisted.calls.indexOf("trust-hydrate")).toBeLessThan(hoisted.calls.indexOf("bootstrap"));
  });

  it("loads the hardware key for a stored session before configuration completes", async () => {
    let releaseSigner: () => void = () => undefined;
    hoisted.createMobileDpopSigner.mockImplementationOnce(async () => {
      hoisted.calls.push("signer");
      await new Promise<void>((resolve) => (releaseSigner = resolve));
      return signer;
    });
    const session = ensureMobileHostedSession();
    await eventually(() => expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(1));

    // The stored token was found, so the key load started; configuration and
    // the access check wait for it, because restoring the session signs.
    expect(hoisted.calls).not.toContain("configure");

    releaseSigner();
    await session;
    expect(orderedCalls()).toEqual(["hydrate", "trust-hydrate", "configure", "bootstrap"]);
    expect(getHostedRuntimeConfiguration().dpopSigner).toBe(signer);
    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(1);
  });

  it("overlaps the stored session's key load with the trust read", async () => {
    let trustHydrated = false;
    let signerStartedBeforeTrust = false;
    const { mobileE2eeTrustStore } = await import("../platform/e2eeTrustStore.ts");
    const hydrateTrust = vi
      .spyOn(mobileE2eeTrustStore, "hydrate")
      .mockImplementationOnce(async () => {
        await eventually(() => expect(hoisted.createMobileDpopSigner).toHaveBeenCalled());
        signerStartedBeforeTrust = !trustHydrated;
        trustHydrated = true;
      });

    await ensureMobileHostedSession();

    expect(hydrateTrust).toHaveBeenCalledTimes(1);
    expect(signerStartedBeforeTrust).toBe(true);
    expect(isMobileHostedModeAvailable()).toBe(true);
  });

  it("does not run the Hub access check when no session is stored", async () => {
    // Nothing to restore: the check would fail locally on the missing token and
    // then spend a proof and a Hub round trip on the availability probe.
    hoisted.bearerToken = null;
    const bootstrap = vi.spyOn(hostedHubController, "bootstrap");

    await ensureMobileHostedSession();

    expect(isMobileHostedModeAvailable()).toBe(true);
    expect(bootstrap).not.toHaveBeenCalled();
    expect(orderedCalls()).toEqual(["hydrate", "trust-hydrate", "configure"]);
    expect(hostedHubStore.getState().accountStatus).toBe("signed-out");
  });
  it("asks the Hub nothing once the session is not wanted any more", async () => {
    let wanted = true;
    hoisted.hydrate.mockImplementation(async () => {
      wanted = false;
    });
    await ensureMobileHostedSession(() => wanted);
    expect(hoisted.calls).toContain("trust-hydrate");
    expect(hoisted.calls).not.toContain("configure");
    expect(hoisted.calls).not.toContain("bootstrap");
  });

  it("goes on with a setup that somebody else joined and still wants", async () => {
    let wanted = true;
    const first = ensureMobileHostedSession(() => wanted);
    const second = ensureMobileHostedSession();
    wanted = false;
    await Promise.all([first, second]);
    expect(hoisted.calls).toContain("bootstrap");
  });

  it("runs the session bootstrap once across repeated calls", async () => {
    await Promise.all([ensureMobileHostedSession(), ensureMobileHostedSession()]);
    await ensureMobileHostedSession();

    expect(hoisted.calls.filter((entry) => entry === "bootstrap")).toHaveLength(1);
  });
});

describe("deferred hardware key", () => {
  beforeEach(() => {
    hoisted.bearerToken = null;
  });

  it("does not load the hardware key at launch when no session is stored", async () => {
    await ensureMobileHostedSession();

    // Nothing signs without a stored session, so the Secure Enclave round trip
    // is left to first hosted use.
    expect(hoisted.createMobileDpopSigner).not.toHaveBeenCalled();
    expect(hoisted.calls).toContain("configure");
    expect(isMobileHostedModeAvailable()).toBe(true);
  });

  it("loads the key on the first proof and signs with the hardware signer", async () => {
    await ensureMobileHostedSession();
    const dpopSigner = getHostedRuntimeConfiguration().dpopSigner!;

    await expect(
      dpopSigner.sign({ method: "GET", url: "https://hub.example.test/x" } as never),
    ).resolves.toBe("proof");
    await dpopSigner.sign({ method: "GET", url: "https://hub.example.test/y" } as never);

    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(2);
    expect(isMobileHostedModeAvailable()).toBe(true);
  });

  it("fails the proof closed and reports device security when no hardware key exists", async () => {
    await ensureMobileHostedSession();
    hoisted.createMobileDpopSigner.mockRejectedValueOnce(new Error("no enclave"));

    await expect(
      getHostedRuntimeConfiguration().dpopSigner!.sign({
        method: "POST",
        url: "https://hub.example.test/x",
      } as never),
    ).rejects.toThrow("no enclave");

    expect(isMobileHostedModeAvailable()).toBe(false);
    expect(getMobileHostedUnavailableReason()).toBe("device-security");
  });

  it("settles availability when a hosted surface asks for the key", async () => {
    hoisted.createMobileDpopSigner.mockRejectedValueOnce(new Error("locked"));

    await expect(ensureMobileHostedDeviceKey()).resolves.toBe(false);
    expect(getMobileHostedUnavailableReason()).toBe("device-security");
    expect(hoisted.calls).not.toContain("bootstrap");

    // A failed load is not memoized: the next surface retries it.
    await expect(ensureMobileHostedDeviceKey()).resolves.toBe(true);
    expect(isMobileHostedModeAvailable()).toBe(true);
    expect(getMobileHostedUnavailableReason()).toBeNull();
    expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(2);
  });

  it("reports unavailable without loading a key when hosted mode is unconfigured", async () => {
    hoisted.readMobileHostedConfig.mockReturnValue(null);

    await expect(ensureMobileHostedDeviceKey()).resolves.toBe(false);
    expect(hoisted.createMobileDpopSigner).not.toHaveBeenCalled();
  });

  it("does not publish availability for a runtime invalidated while the key loads", async () => {
    await ensureMobileHostedSession();
    let releaseSigner: () => void = () => undefined;
    hoisted.createMobileDpopSigner.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (releaseSigner = resolve));
      return signer;
    });
    const probe = ensureMobileHostedDeviceKey();
    await eventually(() => expect(hoisted.createMobileDpopSigner).toHaveBeenCalledTimes(1));

    invalidateMobileHostedRuntime();
    releaseSigner();
    await probe;

    expect(isMobileHostedModeAvailable()).toBe(false);
  });
});
