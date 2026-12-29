import {
  DEFAULT_HUB_APP_ACCESS,
  type HubAppConnection,
  type HubAppNode,
  type HubAppsOverview,
} from "@ryco/contracts/hub-apps";
import { EnvironmentId } from "@ryco/contracts";
import { RelayNodeId } from "@ryco/contracts/relay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  account: "acct_a" as string | null,
  listeners: new Set<() => void>(),
  expireSession: vi.fn(async () => undefined),
  api: {
    getHubApps: vi.fn(),
    updateHubApp: vi.fn(),
    disconnectHubApp: vi.fn(),
    createHubAppToken: vi.fn(),
  },
}));

vi.mock("./state", () => ({
  hostedHubController: { expireSession: hub.expireSession },
  hostedHubStore: {
    getState: () => ({
      accountStatus: hub.account === null ? "signed-out" : "authenticated",
      account: hub.account === null ? null : { id: hub.account },
    }),
    subscribe: (listener: () => void) => {
      hub.listeners.add(listener);
      return () => hub.listeners.delete(listener);
    },
  },
}));
vi.mock("./api", async () => {
  const { HostedHubApiError } = await import("@ryco/client-runtime/authorization");
  return { hostedHubApi: hub.api, HostedHubApiError };
});

import { HostedHubApiError } from "./api";
import {
  asTurnedOn,
  createHubAppToken,
  disconnectHubApp,
  noteHubAppsTurnedOn,
  refreshHubApps,
  resetHubAppsForTests,
  saveHubApp,
  useHubAppsStore,
} from "./hubApps";

const environmentId = EnvironmentId.make("env_laptop");
const node: HubAppNode = {
  nodeId: RelayNodeId.make(`node_${"a".repeat(22)}`),
  environmentId,
  label: "Laptop",
  role: "owner",
  status: "off",
  maxRuntimeMode: "full-access",
  approvals: "none",
};

function connection(letter: string, patch: Partial<HubAppConnection> = {}): HubAppConnection {
  return {
    connectionId: `hac_${letter.repeat(22)}`,
    name: `App ${letter}`,
    kind: "oauth",
    client: null,
    access: DEFAULT_HUB_APP_ACCESS,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    expiresAt: null,
    ...patch,
  };
}

function overview(patch: Partial<HubAppsOverview> = {}): HubAppsOverview {
  return {
    protocolVersion: 1,
    mcpUrl: "https://hub.example.com/mcp",
    connections: [connection("a"), connection("b")],
    nodes: [node],
    ...patch,
  };
}

function signInAs(account: string | null): void {
  hub.account = account;
  for (const listener of hub.listeners) listener();
}

beforeEach(() => {
  hub.account = "acct_a";
  resetHubAppsForTests();
  for (const method of Object.values(hub.api)) method.mockReset();
  hub.expireSession.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reading the account's apps", () => {
  it("publishes the Hub's answer", async () => {
    hub.api.getHubApps.mockResolvedValue(overview());
    const read = refreshHubApps();
    expect(useHubAppsStore.getState().status).toBe("loading");
    await read;
    expect(useHubAppsStore.getState()).toMatchObject({ status: "ready", overview: overview() });
  });

  it("calls a Hub without the feature unsupported, not failed", async () => {
    hub.api.getHubApps.mockResolvedValue(null);
    await refreshHubApps();
    expect(useHubAppsStore.getState()).toMatchObject({ status: "unsupported", overview: null });
  });

  it("keeps the list it has when a later read fails", async () => {
    hub.api.getHubApps.mockResolvedValueOnce(overview());
    await refreshHubApps();
    hub.api.getHubApps.mockRejectedValueOnce(new HostedHubApiError("unavailable", 503));
    await refreshHubApps();
    expect(useHubAppsStore.getState()).toMatchObject({ status: "error", overview: overview() });
  });

  it("never shows one account's apps to the next", async () => {
    let answer = (_: HubAppsOverview) => undefined as void;
    hub.api.getHubApps.mockReturnValue(
      new Promise<HubAppsOverview>((resolve) => {
        answer = resolve;
      }),
    );
    const read = refreshHubApps();
    signInAs("acct_b");
    answer(overview());
    await read;
    expect(useHubAppsStore.getState()).toMatchObject({ accountId: "acct_b", overview: null });
  });

  it("ends a session the Hub no longer knows", async () => {
    hub.api.getHubApps.mockRejectedValue(new HostedHubApiError("session_invalid", 401));
    await refreshHubApps();
    expect(hub.expireSession).toHaveBeenCalledOnce();
  });

  it("asks nothing while signed out", async () => {
    signInAs(null);
    await refreshHubApps();
    expect(hub.api.getHubApps).not.toHaveBeenCalled();
  });
});

describe("a device just turned on", () => {
  it("reads as on until the Hub has heard it, and as the Hub says after that", async () => {
    vi.useFakeTimers();
    hub.api.getHubApps.mockResolvedValue(overview());
    await refreshHubApps();
    noteHubAppsTurnedOn(environmentId);
    expect(useHubAppsStore.getState().overview?.nodes[0]?.status).toBe("on");

    // The Hub's next answer still predates the device's own message.
    await refreshHubApps();
    expect(useHubAppsStore.getState().overview?.nodes[0]?.status).toBe("on");

    vi.advanceTimersByTime(16_000);
    await refreshHubApps();
    expect(useHubAppsStore.getState().overview?.nodes[0]?.status).toBe("off");
  });

  it("asks again until the Hub has heard it, then leaves it at that", async () => {
    vi.useFakeTimers();
    hub.api.getHubApps.mockResolvedValue(overview());
    await refreshHubApps();
    noteHubAppsTurnedOn(environmentId);
    expect(hub.api.getHubApps).toHaveBeenCalledTimes(1);
    hub.api.getHubApps.mockResolvedValue(overview({ nodes: [{ ...node, status: "on" }] }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(hub.api.getHubApps).toHaveBeenCalledTimes(2);
    expect(useHubAppsStore.getState().overview?.nodes[0]?.status).toBe("on");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hub.api.getHubApps).toHaveBeenCalledTimes(2);
  });

  it("stops asking a Hub that never hears it", async () => {
    vi.useFakeTimers();
    hub.api.getHubApps.mockResolvedValue(overview());
    await refreshHubApps();
    noteHubAppsTurnedOn(environmentId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hub.api.getHubApps).toHaveBeenCalledTimes(3);
  });

  it("never covers a device that went offline or needs an update", () => {
    noteHubAppsTurnedOn(environmentId);
    expect(asTurnedOn({ ...node, status: "offline" }).status).toBe("offline");
    noteHubAppsTurnedOn(environmentId);
    expect(asTurnedOn({ ...node, status: "unsupported" }).status).toBe("unsupported");
  });
});

describe("changing an app", () => {
  beforeEach(async () => {
    hub.api.getHubApps.mockResolvedValue(overview());
    await refreshHubApps();
  });

  it("shows what the Hub saved, in place", async () => {
    const saved = connection("a", { name: "Renamed" });
    hub.api.updateHubApp.mockResolvedValue(saved);
    await expect(saveHubApp(saved.connectionId, { name: "Renamed" })).resolves.toEqual({
      ok: true,
      value: saved,
    });
    expect(useHubAppsStore.getState().overview?.connections.map((entry) => entry.name)).toEqual([
      "Renamed",
      "App b",
    ]);
  });

  it("keeps the list and says so when a change is refused", async () => {
    hub.api.updateHubApp.mockRejectedValue(new HostedHubApiError("unavailable", 503));
    const result = await saveHubApp(connection("a").connectionId, { name: "Renamed" });
    expect(result.ok).toBe(false);
    expect(useHubAppsStore.getState().overview).toEqual(overview());
  });

  it("drops a disconnected app, also one that was already gone", async () => {
    hub.api.disconnectHubApp.mockResolvedValueOnce(undefined);
    await expect(disconnectHubApp(connection("a").connectionId)).resolves.toMatchObject({
      ok: true,
    });
    hub.api.disconnectHubApp.mockRejectedValueOnce(new HostedHubApiError("not_found", 404));
    await expect(disconnectHubApp(connection("b").connectionId)).resolves.toMatchObject({
      ok: true,
    });
    expect(useHubAppsStore.getState().overview?.connections).toEqual([]);
  });

  it("keeps an app whose disconnect failed", async () => {
    hub.api.disconnectHubApp.mockRejectedValue(new HostedHubApiError("unavailable", 503));
    await expect(disconnectHubApp(connection("a").connectionId)).resolves.toMatchObject({
      ok: false,
    });
    expect(useHubAppsStore.getState().overview?.connections).toHaveLength(2);
  });

  it("lists a new token's app and never keeps the token", async () => {
    const made = connection("t", { kind: "token" });
    hub.api.createHubAppToken.mockResolvedValue({ connection: made, token: "token-canary" });
    const result = await createHubAppToken({
      name: "App t",
      access: DEFAULT_HUB_APP_ACCESS,
      expiresInDays: 30,
    });
    expect(result).toMatchObject({ ok: true, value: { token: "token-canary" } });
    expect(useHubAppsStore.getState().overview?.connections[0]).toEqual(made);
    expect(JSON.stringify(useHubAppsStore.getState())).not.toContain("token-canary");
  });
});
