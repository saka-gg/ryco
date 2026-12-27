import { EnvironmentId } from "@ryco/contracts";
import { encodeDirectRouteIdentityTranscript } from "@ryco/shared/directRouteIdentity";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const HUB = EnvironmentId.make("env_hub_m4");
const DIRECT = EnvironmentId.make("env-direct-m4");

let records: Array<Record<string, unknown>> = [];
const issueLinkedDirectAccess = vi.fn();
const addSavedEnvironment = vi.fn(async (_input: unknown) => undefined);
const fetchRemoteEnvironmentDescriptor = vi.fn(async (_input: unknown) => ({
  environmentId: DIRECT,
}));
/** The key the machine's direct address signs challenges with. */
let addressSigner: CryptoKey | null = null;
const requestDirectRouteIdentityProof = vi.fn(
  async ({
    challenge,
    origin,
  }: {
    readonly httpBaseUrl: string;
    readonly challenge: string;
    readonly origin: string;
  }) => {
    if (addressSigner === null) return { kind: "refused" as const };
    const transcript = encodeDirectRouteIdentityTranscript({
      environmentId: DIRECT,
      origin,
      challenge: Uint8Array.from(Buffer.from(challenge, "base64url")),
    });
    const signature = await crypto.subtle.sign(
      "Ed25519",
      addressSigner,
      Uint8Array.from(transcript),
    );
    return { kind: "signed" as const, signature: Buffer.from(signature).toString("base64url") };
  },
);

vi.mock("../environments/runtime", () => ({
  addSavedEnvironment: (input: unknown) => addSavedEnvironment(input),
  connectDesktopWorkspaceEnvironment: async () => ({
    client: { server: { issueLinkedDirectAccess } },
  }),
  // The catalog keeps linked records apart from the environments.
  listSavedEnvironmentRecords: () => records.filter((record) => record.hubLink === undefined),
}));
const upsert = vi.fn((record: Record<string, unknown>) => {
  records = [...records.filter((entry) => entry.environmentId !== record.environmentId), record];
});
vi.mock("../environments/runtime/catalog", () => ({
  listLinkedDirectRecords: () => records.filter((record) => record.hubLink !== undefined),
  readSavedEnvironmentBearerToken: async () => null,
  removeSavedEnvironmentBearerToken: async () => undefined,
  useSavedEnvironmentRegistryStore: {
    getState: () => ({
      upsert,
      remove: (environmentId: string) => {
        records = records.filter((record) => record.environmentId !== environmentId);
      },
    }),
  },
}));
vi.mock("../environments/remote/api", () => ({
  fetchRemoteEnvironmentDescriptor: (input: unknown) => fetchRemoteEnvironmentDescriptor(input),
  isRemoteEnvironmentAuthHttpError: () => false,
  resolveRemoteWebSocketConnectionUrl: async () => "",
}));
vi.mock("./directRouteIdentityRequest", () => ({
  requestWebDirectRouteIdentityProof: (input: {
    httpBaseUrl: string;
    challenge: string;
    origin: string;
  }) => requestDirectRouteIdentityProof(input),
}));

const settings = vi.hoisted(() => ({ hubOnlyEnvironmentIds: [] as string[], hydrated: true }));
vi.mock("../hooks/clientSettingsStore", () => ({
  addClientSettingsListener: () => () => undefined,
  getClientSettingsHydratedSnapshot: () => settings.hydrated,
  getClientSettingsSnapshot: () => ({ hubOnlyEnvironmentIds: settings.hubOnlyEnvironmentIds }),
}));
vi.mock("../hooks/useSettings", () => ({
  persistClientSettingsUpdate: async (patch: { hubOnlyEnvironmentIds: string[] }) => {
    settings.hubOnlyEnvironmentIds = patch.hubOnlyEnvironmentIds;
  },
}));

const {
  haltDesktopLinking,
  keepDesktopMachineDirectAccess,
  linkDesktopMachineDirectAccess,
  unlinkDesktopMachineDirectAccess,
} = await import("./desktopHubLinkedDirectAccess");

const machine = { environmentId: HUB, label: "MacBook Pro M4" };
let nodeKey: CryptoKeyPair;
let issued: Record<string, unknown>;

beforeAll(async () => {
  nodeKey = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  issued = {
    kind: "issued",
    environmentId: DIRECT,
    label: "MacBook Pro M4",
    endpoints: [{ httpBaseUrl: "http://100.64.0.20:3773", wsBaseUrl: "ws://100.64.0.20:3773" }],
    credential: "ABCDEFGHJKLM",
    expiresAt: new Date(),
    nodeIdentityPublicKey: Buffer.from(
      await crypto.subtle.exportKey("raw", nodeKey.publicKey),
    ).toString("base64url"),
  };
});

describe("Desktop Hub-linked direct access", () => {
  beforeEach(() => {
    records = [];
    settings.hubOnlyEnvironmentIds = [];
    settings.hydrated = true;
    upsert.mockClear();
    issueLinkedDirectAccess.mockReset();
    addSavedEnvironment.mockClear();
    requestDirectRouteIdentityProof.mockClear();
    addressSigner = nodeKey.privateKey;
  });

  it("asks the machine over the Hub and saves the direct connection with its Hub link", async () => {
    issueLinkedDirectAccess.mockResolvedValue(issued);
    await expect(linkDesktopMachineDirectAccess(machine)).resolves.toBe("linked");
    expect(issueLinkedDirectAccess).toHaveBeenCalledWith({ deviceLabel: "Ryco Desktop" });
    expect(addSavedEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "MacBook Pro M4",
        host: "http://100.64.0.20:3773",
        pairingCode: "ABCDEFGHJKLM",
        hubLink: expect.objectContaining({
          hubEnvironmentId: HUB,
          nodeIdentityPublicKey: issued.nodeIdentityPublicKey,
        }),
      }),
    );
    expect(requestDirectRouteIdentityProof).toHaveBeenCalledTimes(1);
  });

  it("never redeems the code at an address that cannot prove the machine's key", async () => {
    issueLinkedDirectAccess.mockResolvedValue(issued);
    addressSigner = (
      (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair
    ).privateKey;
    await expect(linkDesktopMachineDirectAccess(machine)).resolves.toBe("unreachable");
    expect(addSavedEnvironment).not.toHaveBeenCalled();
  });

  it("asks a machine that names no identity key to update first, sending its code nowhere", async () => {
    const { nodeIdentityPublicKey: _omitted, ...older } = issued;
    issueLinkedDirectAccess.mockResolvedValue(older);
    await expect(linkDesktopMachineDirectAccess(machine)).resolves.toBe("node-update-required");
    expect(requestDirectRouteIdentityProof).not.toHaveBeenCalled();
    expect(addSavedEnvironment).not.toHaveBeenCalled();
  });

  it("leaves a machine the user paired by hand alone, and reports one it cannot reach", async () => {
    issueLinkedDirectAccess.mockResolvedValue(issued);
    records = [{ environmentId: DIRECT }];
    await expect(linkDesktopMachineDirectAccess(machine)).resolves.toBe("already-paired");

    records = [];
    issueLinkedDirectAccess.mockResolvedValue({
      kind: "unavailable",
      reason: "no-direct-endpoint",
    });
    await expect(linkDesktopMachineDirectAccess(machine)).resolves.toBe("no-direct-endpoint");
    expect(addSavedEnvironment).not.toHaveBeenCalled();
  });

  const linkedAt = (daysAgo: number, hubLink: object = {}) => ({
    environmentId: DIRECT,
    label: "MacBook Pro M4",
    httpBaseUrl: "http://100.64.0.20:3773",
    wsBaseUrl: "ws://100.64.0.20:3773",
    hubLink: {
      hubEnvironmentId: HUB,
      linkedAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
      nodeIdentityPublicKey: issued.nodeIdentityPublicKey,
      ...hubLink,
    },
  });

  it("links a machine by itself, and renews it only once the link has aged", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      issueLinkedDirectAccess.mockResolvedValue(issued);
      keepDesktopMachineDirectAccess(machine);
      await vi.waitFor(() => expect(addSavedEnvironment).toHaveBeenCalledTimes(1));

      records = [linkedAt(1)];
      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      keepDesktopMachineDirectAccess(machine);
      expect(issueLinkedDirectAccess).toHaveBeenCalledTimes(1);

      records = [linkedAt(4)];
      keepDesktopMachineDirectAccess(machine);
      await vi.waitFor(() => expect(addSavedEnvironment).toHaveBeenCalledTimes(2));
      // It did not come about: the next minute does not ask again, a new connection does.
      keepDesktopMachineDirectAccess(machine);
      vi.setSystemTime(Date.now() + 60 * 1000);
      keepDesktopMachineDirectAccess(machine);
      expect(issueLinkedDirectAccess).toHaveBeenCalledTimes(2);
      keepDesktopMachineDirectAccess(machine, { fresh: true });
      await vi.waitFor(() => expect(issueLinkedDirectAccess).toHaveBeenCalledTimes(3));
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a machine alone that the person reaches only through the Hub, until they say otherwise", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
      issueLinkedDirectAccess.mockResolvedValue(issued);
      records = [linkedAt(1)];
      await unlinkDesktopMachineDirectAccess(HUB);
      expect(records).toEqual([]);
      expect(settings.hubOnlyEnvironmentIds).toEqual([HUB]);
      keepDesktopMachineDirectAccess(machine, { fresh: true });
      keepDesktopMachineDirectAccess(machine, { force: true });
      expect(issueLinkedDirectAccess).not.toHaveBeenCalled();

      await linkDesktopMachineDirectAccess(machine);
      expect(settings.hubOnlyEnvironmentIds).toEqual([]);
      expect(addSavedEnvironment).toHaveBeenCalledTimes(1);

      // Not known yet whether the person said so: nothing is asked.
      settings.hydrated = false;
      keepDesktopMachineDirectAccess(machine, { fresh: true });
      expect(issueLinkedDirectAccess).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a linked machine's addresses again over a new relay connection, making no code", async () => {
    issueLinkedDirectAccess.mockResolvedValue({
      kind: "addresses",
      environmentId: DIRECT,
      endpoints: [{ httpBaseUrl: "http://100.64.0.21:3773", wsBaseUrl: "ws://100.64.0.21:3773" }],
      nodeIdentityPublicKey: issued.nodeIdentityPublicKey,
    });
    records = [linkedAt(1)];
    keepDesktopMachineDirectAccess(machine);
    expect(issueLinkedDirectAccess).not.toHaveBeenCalled();
    keepDesktopMachineDirectAccess(machine, { fresh: true });
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
    expect(issueLinkedDirectAccess).toHaveBeenCalledWith({
      deviceLabel: "Ryco Desktop",
      addressesOnly: true,
    });
    expect(records[0]).toMatchObject({
      hubLink: {
        linkedAt: expect.any(String),
        addresses: [{ httpBaseUrl: "http://100.64.0.21:3773", wsBaseUrl: "ws://100.64.0.21:3773" }],
      },
    });
    expect(addSavedEnvironment).not.toHaveBeenCalled();
  });

  it("saves nothing for a link still being made when the links are forgotten", async () => {
    issueLinkedDirectAccess.mockResolvedValue(issued);
    let releaseProof: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseProof = resolve;
    });
    const signed = requestDirectRouteIdentityProof.getMockImplementation()!;
    requestDirectRouteIdentityProof.mockImplementationOnce(async (input) => {
      await gate;
      return signed(input);
    });
    const linking = linkDesktopMachineDirectAccess(machine);
    await vi.waitFor(() => expect(requestDirectRouteIdentityProof).toHaveBeenCalled());
    // Remove direct access, or sign out of the Hub, while the proof is on the wire.
    const halted = haltDesktopLinking();
    releaseProof?.();
    await expect(linking).rejects.toThrow("removed");
    (await halted)();
    expect(addSavedEnvironment).not.toHaveBeenCalled();
  });
});
