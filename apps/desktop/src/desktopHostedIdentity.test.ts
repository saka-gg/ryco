import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

import type { HostedHubApi } from "@ryco/client-runtime/authorization";
import { HostedHubApiError } from "@ryco/client-runtime/authorization";
import type { NativeE2eeEnrollmentRecovery } from "@ryco/client-runtime/authorization/e2ee";
import type { NativeE2eePlatformService } from "@ryco/client-runtime/platform";
import { derSignatureToRaw } from "@ryco/client-runtime/relay";
import {
  e2eeKeyFingerprint,
  e2eeSha256,
  generateE2eeAgreementKeyPair,
} from "@ryco/shared/relayE2eeKeys";
import {
  encodeClientE2eePrekeyCertificateCarrier,
  encodeClientE2eePrekeyTranscript,
} from "@ryco/shared/relayE2eeTranscripts";

import { desktopComputerJoinState } from "./desktopComputerJoin.ts";
import { DesktopHubControlError, type DesktopHubControlClient } from "./desktopHubControl.ts";
import {
  DEFAULT_DESKTOP_SETTINGS,
  desktopHubAllowsBackgroundNodeClaim,
  desktopHubLaunchNeedsRestart,
  resolveDesktopHubConnectorLaunch,
  setDesktopHubPreference,
  type DesktopSettings,
} from "./desktopSettings.ts";
import {
  DesktopHostedIdentityCoordinator,
  shouldEnableDesktopHubConnectorForAccountSetup,
} from "./desktopHostedIdentity.ts";
import type { DesktopHostedSessionCredentials } from "./hostedCredentials.ts";
import type { DesktopLocalIntroductionSecurity } from "./localTrustedIntroduction.ts";
import type { DesktopProtectedRecordStore } from "./protectedRecordStore.ts";
import type { DesktopE2eeTrustStore } from "./desktopE2eeTrust.ts";
import { describe, expect, it, vi } from "vite-plus/test";

function coordinator(input: {
  readonly api: Partial<HostedHubApi>;
  readonly credentials?: Partial<DesktopHostedSessionCredentials>;
  readonly setup?: ConstructorParameters<typeof DesktopHostedIdentityCoordinator>[0]["setup"];
  readonly trust?: Partial<DesktopE2eeTrustStore>;
  readonly control?: Partial<DesktopHubControlClient>;
  readonly nativeE2eePlatform?: NativeE2eePlatformService;
  readonly custody?: DesktopLocalIntroductionSecurity["custody"];
  readonly allowsBackgroundNodeClaim?: () => boolean;
  readonly beforeInteractiveNodeClaim?: () => void | Promise<void>;
  readonly nativeE2eeRecovery?: NativeE2eeEnrollmentRecovery;
}) {
  // Assigned, not spread: some tests change what a getter of theirs answers.
  const api = Object.assign(input.api, {
    signOut: input.api.signOut ?? vi.fn(async () => undefined),
  }) as HostedHubApi;
  return new DesktopHostedIdentityCoordinator({
    origin: "https://hub.example.test",
    installationId: `install_${"A".repeat(22)}`,
    api,
    credentials: {
      hydrate: vi.fn().mockResolvedValue(undefined),
      flush: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
      ...input.credentials,
    } as DesktopHostedSessionCredentials,
    control: (input.control ?? {}) as DesktopHubControlClient,
    security: { custody: input.custody ?? "secure-enclave" } as DesktopLocalIntroductionSecurity,
    records: {} as DesktopProtectedRecordStore,
    ...(input.trust === undefined ? {} : { trust: input.trust as DesktopE2eeTrustStore }),
    ...(input.setup === undefined ? {} : { setup: input.setup }),
    ...(input.allowsBackgroundNodeClaim === undefined
      ? {}
      : { allowsBackgroundNodeClaim: input.allowsBackgroundNodeClaim }),
    ...(input.beforeInteractiveNodeClaim === undefined
      ? {}
      : { beforeInteractiveNodeClaim: input.beforeInteractiveNodeClaim }),
    ...(input.nativeE2eePlatform === undefined
      ? {}
      : { nativeE2eePlatform: input.nativeE2eePlatform }),
    ...(input.nativeE2eeRecovery === undefined
      ? {}
      : { nativeE2eeRecovery: input.nativeE2eeRecovery }),
  });
}

function activeEnrollmentSummary(
  request: Parameters<HostedHubApi["upsertE2eeDeviceEnrollment"]>[0],
): Awaited<ReturnType<HostedHubApi["upsertE2eeDeviceEnrollment"]>> {
  return {
    enrollmentId: request.enrollmentId,
    enrollmentRevision: 1,
    accountAuthEpoch: 1,
    deviceAuthEpoch: 1,
    platform: request.platform,
    appVersion: request.appVersion,
    reportedKeyBacking: request.reportedKeyBacking,
    deviceLabel: request.deviceLabel,
    identityFingerprint: request.identityFingerprint,
    agreementFingerprint: request.agreementFingerprint,
    clientPrekeyCertificateDigest: request.clientPrekeyCertificateDigest,
    certificateExpiresAt: request.certificateExpiresAt,
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastUsedAt: null,
    revokedAt: null,
  } as Awaited<ReturnType<HostedHubApi["upsertE2eeDeviceEnrollment"]>>;
}

function rawP256(key: KeyObject): Uint8Array {
  const jwk = key.export({ format: "jwk" });
  return Uint8Array.from([
    0x04,
    ...Buffer.from(jwk.x!, "base64url"),
    ...Buffer.from(jwk.y!, "base64url"),
  ]);
}

function enrollmentPlatform(
  clearEnrollment: NativeE2eePlatformService["clearEnrollment"],
): NativeE2eePlatformService {
  const identity = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const identityPublic = rawP256(identity.publicKey);
  const agreement = generateE2eeAgreementKeyPair();
  return {
    platform: "darwin",
    appVersion: "1.2.3",
    deviceLabel: () => "Studio Mac",
    randomBytes: async (length) => new Uint8Array(length).fill(9),
    ensureIdentity: async () => ({
      publicKey: identityPublic,
      fingerprint: e2eeKeyFingerprint("client-identity", identityPublic),
      backing: "secure-enclave",
    }),
    ensureClientPrekey: async ({ hubOrigin, accountId }) => {
      const createdAt = Date.now() - 1_000;
      const expiresAt = Date.now() + 120_000;
      const transcript = encodeClientE2eePrekeyTranscript({
        hubOrigin,
        accountId,
        identityPublicKey: identityPublic,
        agreementPublicKey: agreement.publicKey,
        createdAt,
        expiresAt,
      });
      const signature = derSignatureToRaw(
        Uint8Array.from(sign("sha256", transcript, identity.privateKey)),
      );
      const certificate = encodeClientE2eePrekeyCertificateCarrier(transcript, signature);
      return {
        agreementPublicKey: agreement.publicKey,
        agreementFingerprint: e2eeKeyFingerprint("agreement", agreement.publicKey),
        transcript,
        signature,
        certificate,
        certificateDigest: e2eeSha256(certificate),
        expiresAt,
      };
    },
    getOrCreateEnrollmentId: async () => `enr_${"e".repeat(22)}`,
    clearEnrollment,
    withAgreementSecret: async (use) => use(Uint8Array.from(agreement.secretKey)),
    readAccountTrustedNode: async () => null,
    writeAccountTrustedNode: async () => undefined,
  };
}

describe("Desktop hosted identity coordinator", () => {
  it("repairs a disabled connector after interactive account sign-in", () => {
    expect(
      shouldEnableDesktopHubConnectorForAccountSetup({
        hubOrigin: "https://hub.example.test",
        connectorEnabled: false,
        hasSessionMaterial: true,
      }),
    ).toBe(true);
    expect(
      shouldEnableDesktopHubConnectorForAccountSetup({
        hubOrigin: "https://hub.example.test",
        connectorEnabled: false,
        hasSessionMaterial: false,
      }),
    ).toBe(false);
    expect(
      shouldEnableDesktopHubConnectorForAccountSetup({
        hubOrigin: null,
        connectorEnabled: false,
        hasSessionMaterial: true,
      }),
    ).toBe(false);
  });

  it("does not open the browser during a background resume without a session", async () => {
    const signIn = vi.fn();
    const setup = vi.fn();
    const identity = coordinator({
      api: { hasSessionMaterial: false, signIn },
      setup,
    });

    await expect(identity.resume()).resolves.toEqual({ status: "signed-out" });
    expect(signIn).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  it("exposes retained session material when sign-in succeeds before node setup", async () => {
    let hasSessionMaterial = false;
    const api = {
      get hasSessionMaterial() {
        return hasSessionMaterial;
      },
      signIn: vi.fn().mockImplementation(async () => {
        hasSessionMaterial = true;
        return { account: { id: "account-1" } };
      }),
    };
    const identity = coordinator({
      api,
      setup: vi.fn().mockRejectedValue(new Error("node connector disabled")),
    });

    await expect(identity.connect()).resolves.toEqual({
      status: "ready",
      accountId: "account-1",
      nodeId: null,
      localNodeHandle: null,
      // Signed in, and this computer's own part of the setup is what failed.
      computerProblem: "not-ready",
    });
    expect(identity.hasSessionMaterial).toBe(true);
  });

  it("requires durable credentials before restoring node setup and allows a retry", async () => {
    const setup = vi.fn().mockResolvedValue({ nodeId: "node-local", localNodeHandle: "local" });
    const flush = vi.fn().mockRejectedValueOnce(new Error("locked")).mockResolvedValue(undefined);
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      },
      credentials: { flush },
      setup,
    });
    await expect(identity.resume()).resolves.toEqual({ status: "unavailable" });
    expect(setup).not.toHaveBeenCalled();
    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      nodeId: "node-local",
    });
    expect(setup).toHaveBeenCalledTimes(1);
  });

  it("resumes the client from retained local trust while the node plane is unavailable", async () => {
    const list = vi.fn().mockResolvedValue([
      {
        hubOrigin: "https://hub.example.test",
        accountId: "account-1",
        nodeId: "node-local",
        environmentId: "env-local",
        localNodeHandle: "L".repeat(22),
        verificationMethod: "local-trusted-introduction-v1",
      },
    ]);
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      },
      control: {
        nodeClaimDescriptor: vi.fn().mockRejectedValue(new Error("node connector disabled")),
      } as unknown as DesktopHubControlClient,
      trust: { list } as unknown as DesktopE2eeTrustStore,
    });

    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId: "account-1",
      nodeId: "node-local",
      localNodeHandle: "L".repeat(22),
    });
    expect(list).toHaveBeenCalledWith("https://hub.example.test", "account-1");
  });

  it("automatically enrolls after restore, rotates account scope, and clears on sign-out", async () => {
    const firstAccountId = `acct_${"a".repeat(22)}`;
    const secondAccountId = `acct_${"b".repeat(22)}`;
    const clearEnrollment = vi.fn<NativeE2eePlatformService["clearEnrollment"]>(
      async () => undefined,
    );
    let enrollmentRevision = 0;
    const upsertE2eeDeviceEnrollment = vi.fn<HostedHubApi["upsertE2eeDeviceEnrollment"]>(
      async (request) =>
        ({
          enrollmentId: request.enrollmentId,
          enrollmentRevision: ++enrollmentRevision,
          accountAuthEpoch: 1,
          deviceAuthEpoch: 1,
          platform: request.platform,
          appVersion: request.appVersion,
          reportedKeyBacking: request.reportedKeyBacking,
          deviceLabel: request.deviceLabel,
          identityFingerprint: request.identityFingerprint,
          agreementFingerprint: request.agreementFingerprint,
          clientPrekeyCertificateDigest: request.clientPrekeyCertificateDigest,
          certificateExpiresAt: request.certificateExpiresAt,
          status: "active",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          lastUsedAt: null,
          revokedAt: null,
        }) as Awaited<ReturnType<HostedHubApi["upsertE2eeDeviceEnrollment"]>>,
    );
    const restoreSession = vi
      .fn()
      .mockResolvedValueOnce({ account: { id: firstAccountId } })
      .mockResolvedValueOnce({ account: { id: secondAccountId } });
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession,
        upsertE2eeDeviceEnrollment,
        listNodes: vi.fn().mockResolvedValue([]),
        clearSessionMaterial: vi.fn(),
      },
      setup: vi.fn(async ({ accountId }) => ({
        nodeId: `node-${accountId}`,
        localNodeHandle: `handle-${accountId}`,
      })),
      nativeE2eePlatform: enrollmentPlatform(clearEnrollment),
    });

    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId: firstAccountId,
      accountE2eeReady: true,
    });
    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId: secondAccountId,
      accountE2eeReady: true,
    });
    expect(upsertE2eeDeviceEnrollment).toHaveBeenCalledTimes(2);
    expect(clearEnrollment).toHaveBeenCalledWith({
      hubOrigin: "https://hub.example.test",
      accountId: firstAccountId,
    });

    await identity.disconnect();
    expect(clearEnrollment).toHaveBeenLastCalledWith({
      hubOrigin: "https://hub.example.test",
      accountId: secondAccountId,
    });
  });

  it("ends the session at the Hub when it signs out, and here also without the Hub", async () => {
    const clear = vi.fn(async () => undefined);
    for (const signOut of [
      vi.fn(async (_signal?: AbortSignal) => undefined),
      vi.fn(async (_signal?: AbortSignal) => {
        throw new Error("offline");
      }),
    ]) {
      const clearSessionMaterial = vi.fn();
      clear.mockClear();
      const identity = coordinator({
        api: { hasSessionMaterial: true, signOut, clearSessionMaterial },
        credentials: { clear },
      });
      await identity.disconnect();
      expect(signOut).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
      expect(clearSessionMaterial).toHaveBeenCalledOnce();
      expect(clear).toHaveBeenCalledOnce();
    }
    // Nothing to end at the Hub.
    const signOut = vi.fn();
    await coordinator({
      api: { hasSessionMaterial: false, signOut, clearSessionMaterial: vi.fn() },
      credentials: { clear },
    }).disconnect();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("leaves the account too when it signs out a key that no chip holds", async () => {
    const accountId = `acct_${"a".repeat(22)}`;
    const signedOut = async (custody: "windows" | "tpm") => {
      const calls: unknown[] = [];
      const upsertE2eeDeviceEnrollment = vi.fn(async (request) => activeEnrollmentSummary(request));
      const identity = coordinator({
        api: {
          hasSessionMaterial: true,
          restoreSession: vi.fn().mockResolvedValue({ account: { id: accountId } }),
          upsertE2eeDeviceEnrollment,
          revokeE2eeDevice: vi.fn(async (enrollmentId, request) => {
            calls.push([enrollmentId, request]);
            throw new Error("offline");
          }),
          signOut: vi.fn(async () => void calls.push("signOut")),
          clearSessionMaterial: vi.fn(),
          listNodes: vi.fn().mockResolvedValue([]),
        },
        custody,
        setup: vi.fn().mockResolvedValue({ nodeId: "node-local", localNodeHandle: null }),
        nativeE2eePlatform: enrollmentPlatform(vi.fn(async () => undefined)),
      });
      await identity.resume();
      await identity.disconnect();
      return { calls, enrollmentId: upsertE2eeDeviceEnrollment.mock.calls[0]![0].enrollmentId };
    };
    const without = await signedOut("windows");
    expect(without.calls).toEqual([
      [without.enrollmentId, { expectedEnrollmentRevision: 1, reasonCode: "device_signed_out" }],
      "signOut",
    ]);
    expect((await signedOut("tpm")).calls).toEqual(["signOut"]);
  });

  it("keeps local account trust ready when account-grant enrollment is unavailable", async () => {
    const accountId = `acct_${"a".repeat(22)}`;
    const setup = vi.fn().mockResolvedValue({
      nodeId: "node-local",
      localNodeHandle: "local-node-handle",
    });
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: accountId } }),
        upsertE2eeDeviceEnrollment: vi
          .fn()
          .mockRejectedValue(new HostedHubApiError("not_found", 404)),
        listNodes: vi.fn().mockResolvedValue([]),
      },
      setup,
      nativeE2eePlatform: enrollmentPlatform(vi.fn(async () => undefined)),
    });

    const status = await identity.resume();

    expect(status).toEqual({
      status: "ready",
      accountId,
      nodeId: "node-local",
      localNodeHandle: "local-node-handle",
    });
    expect(setup).toHaveBeenCalledWith({ accountId, interactive: false });
    expect(identity.nativeE2eeEnrollmentState).toMatchObject({
      status: "unavailable",
      errorCode: "enrollment_unavailable",
    });
  });

  it("retries a failed enrollment on its own and publishes the live account trust", async () => {
    const accountId = `acct_${"a".repeat(22)}`;
    const upsertE2eeDeviceEnrollment = vi
      .fn<HostedHubApi["upsertE2eeDeviceEnrollment"]>()
      .mockRejectedValueOnce(new HostedHubApiError("hub_unavailable", 503))
      .mockImplementation(async (request) => activeEnrollmentSummary(request));
    const scheduled: Array<() => void> = [];
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: accountId } }),
        upsertE2eeDeviceEnrollment,
        listNodes: vi.fn().mockResolvedValue([]),
      },
      setup: vi.fn().mockResolvedValue({ nodeId: "node-local", localNodeHandle: "local" }),
      nativeE2eePlatform: enrollmentPlatform(vi.fn(async () => undefined)),
      nativeE2eeRecovery: {
        timers: {
          setTimeout: (callback) => {
            scheduled.push(callback);
            return scheduled.length as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimeout: () => undefined,
        },
        isForeground: () => true,
        subscribeForeground: () => () => undefined,
      },
    });
    const changes = vi.fn();
    identity.subscribeNativeE2eeEnrollment(changes);

    const status = await identity.resume();
    expect(status).not.toHaveProperty("accountE2eeReady");
    expect(identity.accountE2eeState(accountId)).toBe("unavailable");
    expect(scheduled).toHaveLength(1);

    scheduled[0]!();
    expect(identity.accountE2eeState(accountId)).toBe("securing");
    await vi.waitFor(() => expect(identity.accountE2eeState(accountId)).toBe("ready"));
    expect(identity.accountE2eeState(`acct_${"b".repeat(22)}`)).toBe("securing");
    expect(changes).toHaveBeenCalled();
    // Owners manage their other machines' settings; the Hub caps this at the
    // account's real role on each node.
    expect(upsertE2eeDeviceEnrollment).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestedMaximumRole: "owner" }),
    );
  });

  it("upgrades a concurrent background resume when the user chooses Connect", async () => {
    let releaseFirstHydrate!: () => void;
    const firstHydrate = new Promise<void>((resolve) => {
      releaseFirstHydrate = resolve;
    });
    const hydrate = vi
      .fn<DesktopHostedSessionCredentials["hydrate"]>()
      .mockImplementationOnce(async () => await firstHydrate)
      .mockResolvedValue(undefined);
    const signIn = vi.fn().mockResolvedValue({ account: { id: "account-1" } });
    const setup = vi.fn().mockResolvedValue({
      nodeId: "node-1",
      localNodeHandle: "local-node-1",
    });
    const identity = coordinator({
      api: { hasSessionMaterial: false, signIn },
      credentials: { hydrate },
      setup,
    });

    const resumed = identity.resume();
    const connected = identity.connect();
    releaseFirstHydrate();

    await expect(resumed).resolves.toEqual({ status: "signed-out" });
    await expect(connected).resolves.toEqual({
      status: "ready",
      accountId: "account-1",
      nodeId: "node-1",
      localNodeHandle: "local-node-1",
    });
    expect(hydrate).toHaveBeenCalledTimes(2);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(setup).toHaveBeenCalledWith({ accountId: "account-1", interactive: true });
  });

  it("never claims the node in a background resume unless the connector was turned on", async () => {
    // A legacy desktop whose operator left the Hub and turned the connector off
    // still holds an account session; standby runs its identity-less connector,
    // and startup resumes that session without anyone asking for a claim.
    const nodeClaimDescriptor = vi.fn().mockRejectedValue(new Error("claim attempted"));
    const control = { nodeClaimDescriptor } as unknown as DesktopHubControlClient;
    const trust = { list: vi.fn().mockResolvedValue([]) } as unknown as DesktopE2eeTrustStore;
    const api = {
      hasSessionMaterial: true,
      restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
    };
    let explicitlyEnabled = false;
    const identity = coordinator({
      api,
      control,
      trust,
      allowsBackgroundNodeClaim: () => explicitlyEnabled,
    });

    await expect(identity.resume()).resolves.toEqual({
      status: "ready",
      accountId: "account-1",
      nodeId: null,
      localNodeHandle: null,
    });
    expect(nodeClaimDescriptor).not.toHaveBeenCalled();

    // The user's own Connect is what claims a standby node.
    await identity.connect();
    expect(nodeClaimDescriptor).toHaveBeenCalledTimes(1);

    // An operator-enabled connector resumes its claim after a relaunch.
    explicitlyEnabled = true;
    await identity.resume();
    expect(nodeClaimDescriptor).toHaveBeenCalledTimes(2);
  });

  it("knows this computer when it was added with a code, which the Hub does not turn into a claim", async () => {
    const local = {
      hubOrigin: "https://hub.example.test",
      environmentId: "env_pc",
      nodeId: "node_pc",
    };
    const node = {
      id: "node_pc",
      environmentId: "env_pc",
      effectiveRole: "owner",
      revokedAt: null,
    };
    const signIn = async (nodes: readonly unknown[], descriptor: object = local) => {
      const status = await coordinator({
        api: {
          hasSessionMaterial: true,
          restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
          listNodes: vi.fn().mockResolvedValue(nodes),
        },
        control: {
          nodeClaimDescriptor: vi.fn().mockRejectedValue(new Error("refused")),
          localIntroductionDescriptor: vi.fn().mockResolvedValue(descriptor),
        },
        trust: { list: vi.fn().mockResolvedValue([]) },
      }).connect();
      return status.status === "ready" ? status.nodeId : status.status;
    };

    await expect(signIn([{ ...node, id: "node_mac" }, node])).resolves.toBe("node_pc");
    // Nobody else's node, and nothing the backend of another Hub says.
    await expect(signIn([{ ...node, effectiveRole: "viewer" }])).resolves.toBeNull();
    await expect(signIn([{ ...node, environmentId: "env_mac" }])).resolves.toBeNull();
    await expect(signIn([{ ...node, revokedAt: 1 }])).resolves.toBeNull();
    await expect(
      signIn([node], { ...local, hubOrigin: "https://other.example.test" }),
    ).resolves.toBeNull();
  });

  describe("a claim the Hub refuses", () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    const descriptor = {
      protocolVersion: 1,
      state: "prepared",
      hubOrigin: "https://hub.example.test",
      environmentId: `env_${"B".repeat(22)}`,
      label: "Ada's Mac",
      platformOs: "darwin",
      platformArch: "arm64",
      clientVersion: "0.1.8",
      algorithm: "ed25519",
      publicKey: "A".repeat(43),
      fingerprint,
    } as const;
    const claim = {
      protocolVersion: 1,
      transcriptVersion: 1,
      claimId: `nclaim_${"C".repeat(22)}`,
      challenge: "A".repeat(43),
      accountId: "account-1",
      spaceId: `space_${"E".repeat(22)}`,
      sessionId: `sess_${"F".repeat(22)}`,
      dpopKeyThumbprint: "A".repeat(43),
      installationId: `install_${"A".repeat(22)}`,
      environmentId: descriptor.environmentId,
      nodeFingerprint: fingerprint,
      issuedAt: 1_800_000_000_000,
      expiresAt: 1_800_000_300_000,
    } as const;
    const node = {
      id: `node_${"G".repeat(22)}`,
      activeKeyId: `nkey_${"H".repeat(22)}`,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      fingerprint,
      effectiveRole: "owner",
      revokedAt: null,
    } as const;
    const result = { status: "claimed", disposition: "created", node } as const;
    const refusal = (reason: string | null) =>
      Object.assign(new Error("Hub request failed."), {
        code: "node_claim_rejected",
        status: 409,
        nodeClaimReason: reason,
      });
    /**
     * A computer whose claim the Hub answers with `answers` in turn. Once a
     * claim went through, its own backend names the node, as after a commit.
     */
    const computer = (
      answers: ReadonlyArray<Error | typeof result>,
      options: {
        readonly reset?: () => Promise<unknown>;
        readonly pins?: ReadonlyArray<object>;
        readonly enrolled?: boolean;
        /** What the backend answers when asked for the node to claim. */
        readonly prepare?: () => Promise<typeof descriptor>;
        readonly allowsBackgroundNodeClaim?: () => boolean;
        readonly beforeInteractiveNodeClaim?: () => void;
      } = {},
    ) => {
      let call = 0;
      let committed = options.enrolled === true;
      // Untyped mocks: the fixtures are plain values, not the contracts' branded ones.
      const finishNativeNodeClaim = vi.fn().mockImplementation(async () => {
        const answer = answers[Math.min(call, answers.length - 1)]!;
        call += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      });
      const resetNodeClaim = vi
        .fn()
        .mockImplementation(
          options.reset ?? (async () => ({ protocolVersion: 1, status: "reset" })),
        );
      const identity = coordinator({
        api: {
          hasSessionMaterial: true,
          restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
          startNativeNodeClaim: vi.fn().mockResolvedValue(claim),
          finishNativeNodeClaim,
          listNodes: vi.fn().mockImplementation(async () => (committed ? [node] : [])),
        },
        control: {
          nodeClaimDescriptor: vi
            .fn()
            .mockImplementation(options.prepare ?? (async () => descriptor)),
          signNodeClaim: vi.fn().mockResolvedValue({
            protocolVersion: 1,
            signature: "A".repeat(86),
          }),
          commitNodeClaim: vi.fn().mockImplementation(async () => {
            committed = true;
            return { protocolVersion: 1, status: "active", result };
          }),
          resetNodeClaim,
          localIntroductionDescriptor: vi.fn().mockImplementation(async () => {
            if (!committed) throw new Error("no node");
            return {
              hubOrigin: descriptor.hubOrigin,
              environmentId: descriptor.environmentId,
              nodeId: node.id,
            };
          }),
        },
        trust: { list: vi.fn().mockResolvedValue(options.pins ?? []) },
        allowsBackgroundNodeClaim: options.allowsBackgroundNodeClaim ?? (() => true),
        ...(options.beforeInteractiveNodeClaim === undefined
          ? {}
          : { beforeInteractiveNodeClaim: options.beforeInteractiveNodeClaim }),
      });
      return { identity, finishNativeNodeClaim, resetNodeClaim };
    };

    it("forgets a removed node's identity on the person's own sign-in and joins as a new one", async () => {
      for (const [reason, remedy] of [
        ["node_removed", "identity"],
        ["environment_taken", "identity"],
      ] as const) {
        const test = computer([refusal(reason), result]);
        const status = await test.identity.connect();
        expect(status).toMatchObject({ status: "ready", nodeId: node.id });
        expect(status).not.toHaveProperty("computerProblem");
        expect(test.resetNodeClaim.mock.calls).toEqual([[remedy]]);
        expect(test.finishNativeNodeClaim).toHaveBeenCalledTimes(2);
      }
    });

    it("never changes what this computer is in a background resume", async () => {
      const removed = computer([refusal("node_removed")]);
      await expect(removed.identity.resume()).resolves.toMatchObject({
        status: "ready",
        nodeId: null,
        computerProblem: "removed",
      });
      expect(removed.resetNodeClaim).not.toHaveBeenCalled();
      expect(removed.finishNativeNodeClaim).toHaveBeenCalledTimes(1);

      const taken = computer([refusal("environment_taken")]);
      await expect(taken.identity.resume()).resolves.toMatchObject({
        nodeId: null,
        computerProblem: "environment-taken",
      });
      expect(taken.resetNodeClaim).not.toHaveBeenCalled();
    });

    it("tries the remedy once, and then says what is wrong", async () => {
      const test = computer([refusal("environment_taken")]);
      await expect(test.identity.connect()).resolves.toMatchObject({
        status: "ready",
        nodeId: null,
        computerProblem: "environment-taken",
      });
      expect(test.resetNodeClaim).toHaveBeenCalledTimes(1);
      expect(test.finishNativeNodeClaim).toHaveBeenCalledTimes(2);

      // A remedy that fails leaves the first answer standing, and claims no second time.
      const stuck = computer([refusal("node_removed")], {
        reset: async () => {
          throw new Error("identity in use");
        },
      });
      await expect(stuck.identity.connect()).resolves.toMatchObject({
        nodeId: null,
        computerProblem: "removed",
      });
      expect(stuck.finishNativeNodeClaim).toHaveBeenCalledTimes(1);
    });

    it("turns the connection on again when a person who turned it off signs in, and joins after the restart", async () => {
      // "Turn off", then a restart: the backend runs without its Hub connection.
      let settings: DesktopSettings = {
        ...DEFAULT_DESKTOP_SETTINGS,
        hubConnectorEnabled: false,
        hubConnectorDisabledByUser: true,
      };
      let running = resolveDesktopHubConnectorLaunch(settings);
      expect(running.enabled).toBe(false);
      const backend = () =>
        running.enabled
          ? Promise.resolve(descriptor)
          : Promise.reject(
              new DesktopHubControlError("local_control_unavailable", "connection-off"),
            );
      const app = () =>
        computer([result], {
          prepare: backend,
          allowsBackgroundNodeClaim: () => desktopHubAllowsBackgroundNodeClaim(settings),
          beforeInteractiveNodeClaim: () => {
            settings = setDesktopHubPreference(settings, { enabled: true });
          },
        });
      const told = (status: Awaited<ReturnType<DesktopHostedIdentityCoordinator["resume"]>>) =>
        desktopComputerJoinState({
          status,
          connectionTurnedOff: settings.hubConnectorDisabledByUser && !settings.hubConnectorEnabled,
          restartRequired: desktopHubLaunchNeedsRestart(
            resolveDesktopHubConnectorLaunch(settings),
            running,
            null,
          ),
        });

      // Signed in from before: nothing is claimed against the person's choice, and it says so.
      const first = app();
      expect(told(await first.identity.resume())).toBe("connection-off");
      expect(first.finishNativeNodeClaim).not.toHaveBeenCalled();

      // Their own press saves the enable. This backend cannot serve it: a restart is due.
      const pressed = await first.identity.connect();
      expect(settings).toMatchObject({
        hubConnectorEnabled: true,
        hubConnectorDisabledByUser: false,
      });
      expect(pressed).toMatchObject({ nodeId: null, computerProblem: "connection-off" });
      expect(told(pressed)).toBe("restart-needed");

      // After the relaunch the computer joins with nobody pressing anything.
      running = resolveDesktopHubConnectorLaunch(settings);
      expect(running).toMatchObject({ enabled: true, standby: false });
      const relaunched = app();
      const joined = await relaunched.identity.resume();
      expect(joined).toMatchObject({ status: "ready", nodeId: node.id });
      expect(told(joined)).toBeUndefined();
      expect(relaunched.finishNativeNodeClaim).toHaveBeenCalledTimes(1);
    });

    it("joins from the default state with the one sign-in, and stays joined at the next launch", async () => {
      // A fresh install: no choice recorded, so the backend runs its connection in standby.
      let settings: DesktopSettings = DEFAULT_DESKTOP_SETTINGS;
      const running = resolveDesktopHubConnectorLaunch(settings);
      expect(running).toMatchObject({ enabled: true, standby: true });
      const order: string[] = [];
      const app = () =>
        computer([result], {
          prepare: async () => {
            order.push("claim");
            return descriptor;
          },
          allowsBackgroundNodeClaim: () => desktopHubAllowsBackgroundNodeClaim(settings),
          beforeInteractiveNodeClaim: () => {
            order.push("save");
            settings = setDesktopHubPreference(settings, { enabled: true });
          },
        });

      // Nothing joins before the person signs in.
      const first = app();
      const idle = await first.identity.resume();
      expect(idle).toMatchObject({ nodeId: null });
      expect(idle).not.toHaveProperty("computerProblem");
      expect(order).toEqual([]);

      const joined = await first.identity.connect();
      expect(joined).toMatchObject({ status: "ready", nodeId: node.id });
      // Saved first: a standby launch turns a computer that has an identity off.
      expect(order.slice(0, 2)).toEqual(["save", "claim"]);
      expect(
        desktopHubLaunchNeedsRestart(resolveDesktopHubConnectorLaunch(settings), running, true),
      ).toBe(false);

      // The next launch asks for the connection outright and claims without a press.
      expect(resolveDesktopHubConnectorLaunch(settings)).toMatchObject({
        enabled: true,
        standby: false,
      });
      order.length = 0;
      await expect(app().identity.resume()).resolves.toMatchObject({ nodeId: node.id });
      expect(order).toContain("claim");
      expect(order).not.toContain("save");
    });

    it("joins in place when the connection was turned off in this same launch", async () => {
      // The backend was started with its connection and only paused it, so the
      // claim is served where it runs and its commit turns the connection on.
      const running = resolveDesktopHubConnectorLaunch(DEFAULT_DESKTOP_SETTINGS);
      expect(running.enabled).toBe(true);
      let settings = setDesktopHubPreference(DEFAULT_DESKTOP_SETTINGS, { enabled: false });
      expect(settings.hubConnectorDisabledByUser).toBe(true);
      const test = computer([result], {
        allowsBackgroundNodeClaim: () => desktopHubAllowsBackgroundNodeClaim(settings),
        beforeInteractiveNodeClaim: () => {
          settings = setDesktopHubPreference(settings, { enabled: true });
        },
      });

      const joined = await test.identity.connect();
      expect(joined).toMatchObject({ status: "ready", nodeId: node.id });
      expect(joined).not.toHaveProperty("computerProblem");
      expect(settings.hubConnectorEnabled).toBe(true);
      // Nothing restarts: the backend that runs is the one the saved settings ask for.
      expect(
        desktopHubLaunchNeedsRestart(resolveDesktopHubConnectorLaunch(settings), running, true),
      ).toBe(false);
    });

    it("cancels a code that still waits for approval, on the person's own sign-in only", async () => {
      const waiting = () => {
        let cancelled = false;
        const test = computer([result], {
          prepare: async () => {
            if (!cancelled) throw new DesktopHubControlError("native_node_claim_conflict");
            return descriptor;
          },
          reset: async () => {
            cancelled = true;
          },
        });
        return test;
      };

      const background = waiting();
      await expect(background.identity.resume()).resolves.toMatchObject({
        nodeId: null,
        computerProblem: "other-setup",
      });
      expect(background.resetNodeClaim).not.toHaveBeenCalled();

      const pressed = waiting();
      await expect(pressed.identity.connect()).resolves.toMatchObject({ nodeId: node.id });
      expect(pressed.resetNodeClaim.mock.calls).toEqual([["pending-enrollment"]]);
    });

    it("does not take an identity the Hub named as the problem for this computer", async () => {
      // What was kept from before is the node the Hub just called removed.
      const pin = {
        nodeId: "node_removed",
        localNodeHandle: "handle",
        verificationMethod: "local-trusted-introduction-v1",
      };
      const test = computer([refusal("node_removed")], { pins: [pin], enrolled: true });
      await expect(test.identity.resume()).resolves.toMatchObject({
        nodeId: null,
        localNodeHandle: null,
        computerProblem: "removed",
      });
    });

    it("still knows a computer added with a code when the Hub gives no reason", async () => {
      const pin = {
        nodeId: node.id,
        localNodeHandle: "handle-of-this-node",
        verificationMethod: "local-trusted-introduction-v1",
      };
      const other = { ...pin, nodeId: "node_earlier", localNodeHandle: "handle-of-earlier" };
      const test = computer([refusal(null)], { enrolled: true, pins: [other, pin] });
      const status = await test.identity.connect();
      // Two pins say nothing alone; the backend names the node, and its pin is the one.
      expect(status).toMatchObject({
        status: "ready",
        nodeId: node.id,
        localNodeHandle: "handle-of-this-node",
      });
      expect(status).not.toHaveProperty("computerProblem");
      expect(test.resetNodeClaim).not.toHaveBeenCalled();

      const unknown = computer([refusal(null)]);
      await expect(unknown.identity.connect()).resolves.toMatchObject({
        nodeId: null,
        computerProblem: "refused",
      });
      expect(unknown.resetNodeClaim).not.toHaveBeenCalled();
    });
  });

  it("records the connector enable before an interactive claim, and skips the claim without it", async () => {
    // A claim that outlived an unrecorded enable came back disabled at the next
    // launch, because standby turns any existing identity off.
    const order: string[] = [];
    const nodeClaimDescriptor = vi.fn(async () => {
      order.push("claim");
      throw new Error("claim stops here");
    });
    let failRecord = false;
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      },
      control: { nodeClaimDescriptor } as unknown as DesktopHubControlClient,
      trust: { list: vi.fn().mockResolvedValue([]) } as unknown as DesktopE2eeTrustStore,
      allowsBackgroundNodeClaim: () => true,
      beforeInteractiveNodeClaim: () => {
        order.push("record");
        if (failRecord) throw new Error("settings write failed");
      },
    });

    await identity.connect();
    expect(order).toEqual(["record", "claim"]);

    // A background resume has nothing to record.
    await identity.resume();
    expect(order).toEqual(["record", "claim", "claim"]);

    failRecord = true;
    await expect(identity.connect()).resolves.toMatchObject({ status: "ready", nodeId: null });
    expect(order).toEqual(["record", "claim", "claim", "record"]);
  });

  it("defaults to no background claim", async () => {
    const nodeClaimDescriptor = vi.fn().mockRejectedValue(new Error("claim attempted"));
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      },
      control: { nodeClaimDescriptor } as unknown as DesktopHubControlClient,
      trust: { list: vi.fn().mockResolvedValue([]) } as unknown as DesktopE2eeTrustStore,
    });
    await identity.resume();
    expect(nodeClaimDescriptor).not.toHaveBeenCalled();
  });

  it("lets Connect claim a node a concurrent background resume left unclaimed", async () => {
    let releaseFirstHydrate!: () => void;
    const firstHydrate = new Promise<void>((resolve) => {
      releaseFirstHydrate = resolve;
    });
    const hydrate = vi
      .fn<DesktopHostedSessionCredentials["hydrate"]>()
      .mockImplementationOnce(async () => await firstHydrate)
      .mockResolvedValue(undefined);
    const setup = vi.fn<NonNullable<Parameters<typeof coordinator>[0]["setup"]>>(
      async ({ interactive }) => {
        if (!interactive) throw new Error("background claim refused");
        return { nodeId: "node-1", localNodeHandle: "local-node-1" };
      },
    );
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      },
      credentials: { hydrate },
      setup,
    });

    const resumed = identity.resume();
    const connected = identity.connect();
    releaseFirstHydrate();

    await expect(resumed).resolves.toMatchObject({ status: "ready", nodeId: null });
    await expect(connected).resolves.toMatchObject({ status: "ready", nodeId: "node-1" });
    expect(setup).toHaveBeenLastCalledWith({ accountId: "account-1", interactive: true });
  });

  it("does not let an in-flight setup restore credentials after disconnect", async () => {
    let releaseSetup!: () => void;
    const setupWait = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const clearSessionMaterial = vi.fn();
    const clear = vi.fn().mockResolvedValue(undefined);
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
        clearSessionMaterial,
      },
      credentials: { clear },
      setup: async () => {
        await setupWait;
        return { nodeId: "node-1", localNodeHandle: "local-node-1" };
      },
    });

    const connected = identity.connect();
    const disconnected = identity.disconnect();
    expect(clearSessionMaterial).not.toHaveBeenCalled();
    releaseSetup();

    await expect(connected).resolves.toMatchObject({ status: "ready" });
    await disconnected;
    expect(clearSessionMaterial).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
  });

  it("adopts a session restore prepared before the backend was ready", async () => {
    const restoreSession = vi.fn().mockResolvedValue({ account: { id: "account-1" } });
    const hydrate = vi.fn().mockResolvedValue(undefined);
    const setup = vi.fn().mockResolvedValue({ nodeId: "node-1", localNodeHandle: "local-1" });
    const identity = coordinator({
      api: { hasSessionMaterial: true, restoreSession },
      credentials: { hydrate },
      setup,
    });

    identity.prepareResume();
    identity.prepareResume();
    // The restore runs without waiting for the backend; setup does not.
    await vi.waitFor(() => expect(restoreSession).toHaveBeenCalledOnce());
    expect(setup).not.toHaveBeenCalled();

    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId: "account-1",
      nodeId: "node-1",
    });
    expect(restoreSession).toHaveBeenCalledOnce();
    expect(setup).toHaveBeenCalledOnce();
  });

  it("starts the account-only resume work before the backend is ready, and only once", async () => {
    const accountId = `acct_${"a".repeat(22)}`;
    const flush = vi.fn().mockResolvedValue(undefined);
    const upsertE2eeDeviceEnrollment = vi.fn<HostedHubApi["upsertE2eeDeviceEnrollment"]>(
      async (request) => activeEnrollmentSummary(request),
    );
    const getAccountSecurity = vi.fn().mockResolvedValue({
      passwordConfigured: true,
      totpEnrolled: false,
      emailDeliveryConfigured: false,
      email: null,
      externalIdentities: [],
    });
    const getExternalIdentityConfiguration = vi.fn().mockResolvedValue({
      version: 1,
      providers: [{ provider: "github", login: true, signup: true, link: true }],
    });
    const setup = vi.fn().mockResolvedValue({ nodeId: "node-1", localNodeHandle: "local-1" });
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: accountId } }),
        upsertE2eeDeviceEnrollment,
        listNodes: vi.fn().mockResolvedValue([]),
        getAccountSecurity,
        getExternalIdentityConfiguration,
      },
      credentials: { flush },
      setup,
      nativeE2eePlatform: enrollmentPlatform(async () => undefined),
    });

    identity.prepareResume();
    // Everything that needs only the account session runs while the backend
    // starts; the node setup, which needs the backend, does not.
    await vi.waitFor(() => {
      expect(flush).toHaveBeenCalledOnce();
      expect(upsertE2eeDeviceEnrollment).toHaveBeenCalledOnce();
      expect(getAccountSecurity).toHaveBeenCalledOnce();
    });
    expect(setup).not.toHaveBeenCalled();

    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId,
      nodeId: "node-1",
      accountE2eeReady: true,
      github: { linkAvailable: true, identity: null },
    });
    expect(setup).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
    expect(upsertE2eeDeviceEnrollment).toHaveBeenCalledOnce();
    expect(getAccountSecurity).toHaveBeenCalledOnce();
    expect(getExternalIdentityConfiguration).toHaveBeenCalledOnce();
  });

  it("starts the prepared enrollment upsert only after the credential flush succeeded", async () => {
    const accountId = `acct_${"b".repeat(22)}`;
    let failFlush!: (cause: Error) => void;
    const flush = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFlush = reject;
          }),
      )
      .mockResolvedValue(undefined);
    const upsertE2eeDeviceEnrollment = vi.fn<HostedHubApi["upsertE2eeDeviceEnrollment"]>(
      async (request) => activeEnrollmentSummary(request),
    );
    const setup = vi.fn().mockResolvedValue({ nodeId: "node-1", localNodeHandle: "local-1" });
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: accountId } }),
        upsertE2eeDeviceEnrollment,
        listNodes: vi.fn().mockResolvedValue([]),
        getAccountSecurity: vi.fn().mockRejectedValue(new Error("offline")),
        getExternalIdentityConfiguration: vi.fn().mockRejectedValue(new Error("offline")),
      },
      credentials: { flush },
      setup,
      nativeE2eePlatform: enrollmentPlatform(async () => undefined),
    });

    identity.prepareResume();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    // Give a concurrently started enrollment every chance to reach the Hub.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((r) => setTimeout(r, 0));
    expect(upsertE2eeDeviceEnrollment).not.toHaveBeenCalled();

    // The flush fails, so the resume reports unavailable and the Hub upsert
    // never runs for it.
    failFlush(new Error("keychain locked"));
    await expect(identity.resume()).resolves.toEqual({ status: "unavailable" });
    for (let turn = 0; turn < 20; turn += 1) await new Promise((r) => setTimeout(r, 0));
    expect(upsertE2eeDeviceEnrollment).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();

    // The next resume flushes successfully and enrolls once.
    await expect(identity.resume()).resolves.toMatchObject({
      status: "ready",
      accountId,
      accountE2eeReady: true,
    });
    expect(flush).toHaveBeenCalledTimes(2);
    expect(upsertE2eeDeviceEnrollment).toHaveBeenCalledOnce();
  });

  it("drops prepared account work when the account is disconnected first", async () => {
    let finishFlush!: () => void;
    const flush = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFlush = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const api = {
      hasSessionMaterial: true,
      restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      clearSessionMaterial: vi.fn(() => {
        api.hasSessionMaterial = false;
      }),
    };
    const clear = vi.fn().mockResolvedValue(undefined);
    const identity = coordinator({ api, credentials: { flush, clear } });

    identity.prepareResume();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    const disconnecting = identity.disconnect();
    await Promise.resolve();
    // The disconnect waits for the prepared work before it clears anything.
    expect(clear).not.toHaveBeenCalled();
    finishFlush();
    await disconnecting;
    expect(clear).toHaveBeenCalledOnce();
    await expect(identity.resume()).resolves.toEqual({ status: "signed-out" });
  });

  it("restores again when the prepared restore could not reach the Hub", async () => {
    const restoreSession = vi
      .fn()
      .mockRejectedValueOnce(new HostedHubApiError("unavailable", 0))
      .mockResolvedValue({ account: { id: "account-1" } });
    const identity = coordinator({
      api: { hasSessionMaterial: true, restoreSession },
      setup: vi.fn().mockResolvedValue({ nodeId: "node-1", localNodeHandle: "local-1" }),
    });

    identity.prepareResume();
    await expect(identity.resume()).resolves.toMatchObject({ status: "ready" });
    expect(restoreSession).toHaveBeenCalledTimes(2);
  });

  it("carries a prepared session-invalid answer into the resume", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    const restoreSession = vi.fn().mockRejectedValue(new HostedHubApiError("session_invalid", 401));
    const identity = coordinator({
      api: { hasSessionMaterial: true, restoreSession },
      credentials: { clear },
    });

    identity.prepareResume();
    await expect(identity.resume()).resolves.toEqual({ status: "signed-out" });
    expect(restoreSession).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
  });

  it("never adopts a prepared restore after the account was disconnected", async () => {
    const api = {
      hasSessionMaterial: true,
      restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
      clearSessionMaterial: vi.fn(() => {
        api.hasSessionMaterial = false;
      }),
    };
    const setup = vi.fn().mockResolvedValue({ nodeId: "node-1", localNodeHandle: "local-1" });
    const identity = coordinator({ api, setup });

    identity.prepareResume();
    await identity.disconnect();
    // The prepared answer was about the session the disconnect cleared.
    await expect(identity.resume()).resolves.toEqual({ status: "signed-out" });
    expect(api.restoreSession).toHaveBeenCalledOnce();
    expect(setup).not.toHaveBeenCalled();
  });

  it("reads GitHub link state beside node setup rather than after it", async () => {
    let finishSetup!: (value: { nodeId: string; localNodeHandle: string }) => void;
    const getAccountSecurity = vi.fn().mockResolvedValue({
      passwordConfigured: true,
      totpEnrolled: false,
      emailDeliveryConfigured: false,
      email: null,
      externalIdentities: [],
    });
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
        getExternalIdentityConfiguration: vi.fn().mockResolvedValue({
          version: 1,
          providers: [{ provider: "github", login: true, signup: true, link: true }],
        }),
        getAccountSecurity,
      },
      setup: () =>
        new Promise((resolve) => {
          finishSetup = resolve;
        }),
    });

    const resuming = identity.resume();
    await vi.waitFor(() => expect(getAccountSecurity).toHaveBeenCalledOnce());
    finishSetup({ nodeId: "node-1", localNodeHandle: "local-1" });
    await expect(resuming).resolves.toMatchObject({
      status: "ready",
      github: { linkAvailable: true, identity: null },
    });
  });

  it("projects only bounded GitHub policy and display metadata", async () => {
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        restoreSession: vi.fn().mockResolvedValue({ account: { id: "account-1" } }),
        getExternalIdentityConfiguration: vi.fn().mockResolvedValue({
          version: 1,
          providers: [{ provider: "github", login: true, signup: true, link: true }],
        }),
        getAccountSecurity: vi.fn().mockResolvedValue({
          passwordConfigured: true,
          totpEnrolled: false,
          emailDeliveryConfigured: false,
          email: null,
          externalIdentities: [
            {
              provider: "github",
              login: "octocat",
              displayName: "The Octocat",
              connectedAt: 1_700_000_000_000,
              lastUsedAt: null,
            },
          ],
        }),
      },
      setup: vi.fn().mockResolvedValue({
        nodeId: "node-1",
        localNodeHandle: "local-node-1",
      }),
    });

    const status = await identity.resume();
    expect(status).toMatchObject({
      status: "ready",
      github: {
        linkAvailable: true,
        identity: {
          provider: "github",
          login: "octocat",
          displayName: "The Octocat",
        },
      },
    });
    expect(JSON.stringify(status)).not.toContain("providerSubject");
    expect(JSON.stringify(status)).not.toContain("accessToken");
  });

  it("retries a staged GitHub connection with TOTP without reopening a separate flow", async () => {
    const connectExternalIdentity = vi
      .fn()
      .mockRejectedValueOnce(new HostedHubApiError("step_up_required", 403))
      .mockResolvedValueOnce({
        provider: "github",
        login: "octocat",
        displayName: null,
        connectedAt: 1_700_000_000_000,
        lastUsedAt: null,
      });
    const identity = coordinator({
      api: { hasSessionMaterial: true, connectExternalIdentity },
    });

    await expect(identity.connectGitHub()).resolves.toMatchObject({
      outcome: "step-up-required",
      signedOut: false,
    });
    await expect(identity.connectGitHub({ totpCode: "123456" })).resolves.toMatchObject({
      outcome: "committed",
      signedOut: false,
      github: { identity: { login: "octocat" } },
    });
    expect(connectExternalIdentity).toHaveBeenNthCalledWith(1, "github", undefined);
    expect(connectExternalIdentity).toHaveBeenNthCalledWith(2, "github", {
      totpCode: "123456",
    });
  });

  it("returns a bounded last-primary result when disconnect is refused", async () => {
    const identity = coordinator({
      api: {
        hasSessionMaterial: true,
        disconnectExternalIdentity: vi
          .fn()
          .mockRejectedValue(new HostedHubApiError("last_primary_credential", 409)),
      },
    });

    await expect(identity.disconnectGitHub()).resolves.toMatchObject({
      outcome: "last-primary-credential",
      signedOut: false,
    });
  });

  it("forgets a staged GitHub connection when Desktop cancels step-up", () => {
    const cancelExternalIdentityConnection = vi.fn();
    const identity = coordinator({
      api: { cancelExternalIdentityConnection },
    });

    identity.cancelGitHubConnection();

    expect(cancelExternalIdentityConnection).toHaveBeenCalledWith("github");
  });
});

describe("Desktop's Hub registration of a linked node", () => {
  const link = {
    linkId: "link-0123456789abcdef",
    sourceEnvironmentId: "hub-laptop",
    targetEnvironmentId: "hub-mini",
    role: "operator",
  };
  const registered = { ...link, createdAt: "2026-12-12T00:00:00.000Z" };

  it("registers with the Hub by Desktop's own session", async () => {
    const createNodeLink = vi.fn().mockResolvedValue(registered);
    const identity = coordinator({ api: { hasSessionMaterial: true, createNodeLink } });

    await expect(identity.createNodeLink(link)).resolves.toEqual({
      outcome: "registered",
      link: registered,
    });
    expect(createNodeLink).toHaveBeenCalledWith(link);
  });

  it("refuses input that does not decode, without calling the Hub", async () => {
    const createNodeLink = vi.fn();
    const identity = coordinator({ api: { hasSessionMaterial: true, createNodeLink } });

    for (const rawInput of [
      undefined,
      "link",
      { ...link, linkId: "short" },
      { ...link, role: "owner" },
      { ...link, sourceEnvironmentId: "../admin" },
      { ...link, extra: true },
    ]) {
      await expect(identity.createNodeLink(rawInput)).resolves.toEqual({
        outcome: "refused",
        reason: "invalid-request",
      });
    }
    expect(createNodeLink).not.toHaveBeenCalled();
  });

  it("answers signed-out without a Hub session", async () => {
    const createNodeLink = vi.fn();
    const identity = coordinator({ api: { hasSessionMaterial: false, createNodeLink } });

    await expect(identity.createNodeLink(link)).resolves.toEqual({
      outcome: "refused",
      reason: "signed-out",
    });
    expect(createNodeLink).not.toHaveBeenCalled();
  });

  it("answers the Hub's refusal by its code, and nothing else of a failure", async () => {
    const refusing = (cause: unknown) =>
      coordinator({
        api: { hasSessionMaterial: true, createNodeLink: vi.fn().mockRejectedValue(cause) },
      }).createNodeLink(link);

    await expect(
      refusing(new HostedHubApiError("not-owner", 403, undefined, undefined, "not-owner")),
    ).resolves.toEqual({ outcome: "refused", reason: "not-owner" });
    await expect(refusing(new HostedHubApiError("session_invalid", 401))).resolves.toEqual({
      outcome: "refused",
      reason: "signed-out",
    });
    await expect(refusing(new Error("socket hang up at 10.0.0.1"))).resolves.toEqual({
      outcome: "refused",
      reason: "unavailable",
    });
  });
});

describe("the account session socket's upgrade (H3)", () => {
  it("names the origin-pinned session URL and signs no other URL", async () => {
    const identity = coordinator({ api: {} });
    expect(identity.hubSessionUrl()).toBe("wss://hub.example.test/v1/relay/session");
    await expect(
      identity.authorizeRelayUpgrade("wss://hub.example.test/v1/relay/elsewhere"),
    ).rejects.toThrow("Desktop relay URL is invalid.");
    await expect(
      identity.authorizeRelayUpgrade("wss://other.example.test/v1/relay/session"),
    ).rejects.toThrow("Desktop relay URL is invalid.");
  });
});
