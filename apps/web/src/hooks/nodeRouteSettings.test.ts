import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@ryco/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const store = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("./clientSettingsStore", () => ({
  getClientSettingsSnapshot: () => store.settings,
}));
vi.mock("./useSettings", () => ({
  persistClientSettings: (next: Record<string, unknown>) => {
    store.settings = next;
  },
}));

const { updateClientNodeRouteOrder } = await import("./nodeRouteSettings");
const mac = EnvironmentId.make("env-mac");
const linux = EnvironmentId.make("env-linux");

beforeEach(() => {
  store.settings = { ...DEFAULT_CLIENT_SETTINGS };
});

describe("the order of the ways to a device", () => {
  it("is kept for all devices and for one, and each goes back on its own", () => {
    updateClientNodeRouteOrder(["hub", "lan"], null);
    updateClientNodeRouteOrder(["tailscale"], mac);
    updateClientNodeRouteOrder(["lan"], linux);
    expect(store.settings).toMatchObject({
      nodeRouteOrder: ["hub", "lan"],
      nodeRouteOrderByEnvironment: { [mac]: ["tailscale"], [linux]: ["lan"] },
    });
    updateClientNodeRouteOrder(null, mac);
    expect(store.settings.nodeRouteOrder).toEqual(["hub", "lan"]);
    expect(store.settings.nodeRouteOrderByEnvironment).toEqual({ [linux]: ["lan"] });
    updateClientNodeRouteOrder(null, null);
    expect(store.settings).not.toHaveProperty("nodeRouteOrder");
    expect(store.settings.nodeRouteOrderByEnvironment).toEqual({ [linux]: ["lan"] });
  });
});
