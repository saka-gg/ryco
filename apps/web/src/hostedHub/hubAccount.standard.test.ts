import { EnvironmentId } from "@ryco/contracts";
import type { DesktopBridge, DesktopWorkspaceStateProjection } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SIGNED_IN: DesktopWorkspaceStateProjection = {
  status: "ready",
  accountId: "acct_1",
  localEnvironmentId: EnvironmentId.make("env-local"),
  machines: [],
  snapshots: [],
  queuedEnvironmentIds: [],
  activeConnectionCount: 0,
};
let state = SIGNED_IN;
vi.mock("../platform/desktopWorkspace", () => ({
  readDesktopWorkspaceState: () => state,
  subscribeDesktopWorkspaceState: () => () => undefined,
  useDesktopWorkspaceState: () => state,
}));

const hubAccount = vi.fn<NonNullable<DesktopBridge["hubAccount"]>>();
const withBridge = (bridge: Partial<DesktopBridge> | undefined) =>
  vi.stubGlobal("window", { desktopBridge: bridge });

beforeEach(() => {
  state = SIGNED_IN;
  hubAccount.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("the desktop app's Hub account", () => {
  it("is the one main is signed in to, and nobody's in a browser or an older desktop app", async () => {
    const { readHubAccountId } = await import("./hubAccount.standard");
    withBridge({ hubAccount });
    expect(readHubAccountId()).toBe("acct_1");
    state = { ...SIGNED_IN, status: "signed-out", accountId: null };
    expect(readHubAccountId()).toBeNull();
    state = SIGNED_IN;
    withBridge({});
    expect(readHubAccountId()).toBeNull();
    withBridge(undefined);
    expect(readHubAccountId()).toBeNull();
  });

  it("asks main, and fails as the website's client does", async () => {
    const { hubAccountApi, HostedHubApiError } = await import("./hubAccountApi.standard");
    withBridge({ hubAccount });
    hubAccount.mockResolvedValueOnce({ ok: true, value: { username: "sam" } });
    await expect(hubAccountApi.getAccountProfile()).resolves.toEqual({ username: "sam" });
    expect(hubAccount).toHaveBeenCalledWith({ method: "getAccountProfile" });

    hubAccount.mockResolvedValueOnce({
      ok: false,
      code: "rate_limited",
      status: 429,
      retryAfterMs: 5_000,
    });
    const refused = await hubAccountApi.changeUsername("sam").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HostedHubApiError);
    expect(refused).toMatchObject({ code: "rate_limited", status: 429, retryAfterMs: 5_000 });

    withBridge(undefined);
    await expect(hubAccountApi.getHubApps()).rejects.toMatchObject({ status: 401 });
  });
});
