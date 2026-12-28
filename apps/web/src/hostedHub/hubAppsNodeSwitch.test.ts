import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { EnvironmentId, WS_METHODS } from "@ryco/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  lease: null as object | null,
  waitedLease: null as object | null,
  capability: { allowed: true, reason: null as string | null },
  update: vi.fn(async (..._args: unknown[]) => undefined),
  settings: { hubApps: { enabled: true } } as unknown,
  note: vi.fn(),
  capabilityCalls: [] as unknown[][],
}));

vi.mock("../environments/runtime", () => ({
  updateEnvironmentServerSettings: harness.update,
  useSavedEnvironmentRuntimeStore: {
    getState: () => ({
      byId: { env_laptop: { serverConfig: { settings: harness.settings } } },
    }),
  },
}));
vi.mock("./capabilities", () => ({
  readHostedRpcCapability: (...args: unknown[]) => {
    harness.capabilityCalls.push(args);
    return harness.capability;
  },
}));
vi.mock("./hostedConnectionCoordinator", () => ({
  readHostedNodeMutationLease: () => harness.lease,
  waitForHostedNodeMutationLease: async () => harness.waitedLease,
}));
vi.mock("./hubApps", () => ({ noteHubAppsTurnedOn: harness.note }));
vi.mock("./switchTarget", () => ({
  hostedCapabilityCopy: (capability: { reason: string | null }) => capability.reason,
}));
vi.mock("./hubNavigation", () => ({ openAppAddress: vi.fn() }));
vi.mock("./nodeRouteOrchestrator", () => ({}));
vi.mock("./state", () => ({}));
vi.mock("../settingsRoute", () => ({ SETTINGS_ROUTE_PATH: "/settings" }));

import { hostedWebConnectionScopes } from "./hostedConnectionScopes";
import { turnOnHubApps } from "./hubAppsNodeSwitch";

const environmentId = EnvironmentId.make("env_laptop");
const turnOn = () =>
  turnOnHubApps({ environmentId, label: "Laptop", t: sourceTranslator(hubAppsMessages) });

beforeEach(() => {
  hostedWebConnectionScopes.reset();
  harness.lease = null;
  harness.waitedLease = { snapshotGeneration: 1 };
  harness.capability = { allowed: true, reason: null };
  harness.settings = { hubApps: { enabled: true } };
  harness.update.mockReset();
  harness.update.mockResolvedValue(undefined);
  harness.note.mockClear();
  harness.capabilityCalls.length = 0;
});

describe("turning connected apps on for a device", () => {
  it("writes that device's own setting, holding its connection only while it does", async () => {
    let heldWhileWriting = 0;
    harness.update.mockImplementation(async () => {
      heldWhileWriting = hostedWebConnectionScopes.list().length;
    });
    await expect(turnOn()).resolves.toEqual({ ok: true });
    expect(harness.update).toHaveBeenCalledExactlyOnceWith(environmentId, {
      hubApps: { enabled: true },
    });
    expect(heldWhileWriting).toBe(1);
    expect(hostedWebConnectionScopes.list()).toEqual([]);
    expect(harness.capabilityCalls).toEqual([[WS_METHODS.serverUpdateSettings, environmentId]]);
    expect(harness.note).toHaveBeenCalledExactlyOnceWith(environmentId);
  });

  it("writes nothing without a current mutation lease", async () => {
    harness.waitedLease = null;
    await expect(turnOn()).resolves.toMatchObject({ ok: false });
    expect(harness.update).not.toHaveBeenCalled();
    expect(hostedWebConnectionScopes.list()).toEqual([]);
  });

  it("writes nothing for a session that may not change the device's settings", async () => {
    harness.lease = { snapshotGeneration: 1 };
    harness.capability = { allowed: false, reason: "Owner access is required." };
    await expect(turnOn()).resolves.toEqual({ ok: false, message: "Owner access is required." });
    expect(harness.update).not.toHaveBeenCalled();
  });

  // An older Ryco accepts the write and drops the setting it does not know.
  it("does not call a device on whose Ryco ignored the setting", async () => {
    harness.settings = {};
    const result = await turnOn();
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.message).toContain("Update Ryco on Laptop");
    expect(harness.note).not.toHaveBeenCalled();
  });

  it("reports a refused write and lets go of the connection", async () => {
    harness.update.mockRejectedValue(new Error("closed"));
    await expect(turnOn()).resolves.toMatchObject({ ok: false });
    expect(harness.note).not.toHaveBeenCalled();
    expect(hostedWebConnectionScopes.list()).toEqual([]);
  });
});
