import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { AppLifecycleEvent } from "@ryco/client-runtime/platform";
import type { HostedHubState } from "@ryco/client-runtime/authorization";

const fixture = vi.hoisted(() => ({
  state: { accountStatus: "authenticated", browserStatus: "current" } as Pick<
    HostedHubState,
    "accountStatus" | "browserStatus"
  >,
  foreground: true,
  online: true,
  lifecycle: new Set<(event: AppLifecycleEvent) => void>(),
  stateListeners: new Set<() => void>(),
  wake: vi.fn(),
  cancel: vi.fn(),
  recover: vi.fn(async () => undefined),
  stayPolicy: undefined as unknown,
  createStayPolicy: vi.fn(),
}));

vi.mock("../platform/appLifecycle.ts", () => ({
  mobileAppLifecycle: {
    isForeground: () => fixture.foreground,
    isOnline: () => fixture.online,
    subscribe: (listener: (event: AppLifecycleEvent) => void) => {
      fixture.lifecycle.add(listener);
      return () => fixture.lifecycle.delete(listener);
    },
  },
}));
vi.mock("../connection/hostedConnectionCoordinator.ts", () => ({
  getMobileHostedConnectionCoordinator: () => ({
    reconnectRetainedAfterForeground: fixture.wake,
    cancelPendingRecovery: fixture.cancel,
    releaseNonRetainedForBackground: async () => undefined,
  }),
}));
vi.mock("./backgroundStay.ts", () => ({
  createMobileBackgroundStayPolicy: (native: unknown) => {
    fixture.createStayPolicy(native);
    return fixture.stayPolicy;
  },
}));
vi.mock("@ryco/client-runtime/authorization", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ryco/client-runtime/authorization")>()),
  hostedHubStore: {
    getState: () => fixture.state,
    subscribe: (listener: () => void) => {
      fixture.stateListeners.add(listener);
      return () => fixture.stateListeners.delete(listener);
    },
  },
  hostedHubController: { suspendBrowser: vi.fn(), recoverAfterConnectivity: fixture.recover },
}));

import { installFakeHubHost } from "../../test/support/fakeHubHost.ts";
import { startHostedAppLifecycle } from "./appLifecycle.ts";

installFakeHubHost();

const started: Array<() => void> = [];
function start() {
  started.push(startHostedAppLifecycle());
}

function stop() {
  for (const cleanup of started.splice(0)) cleanup();
}

beforeEach(() => {
  fixture.state = { accountStatus: "authenticated", browserStatus: "current" };
  fixture.foreground = true;
  fixture.online = true;
  fixture.stayPolicy = undefined;
  vi.clearAllMocks();
});
afterEach(() => {
  stop();
  fixture.lifecycle.clear();
  fixture.stateListeners.clear();
});

describe("mobile hosted lifecycle binding", () => {
  it("restores planning on a foreground restart without requiring another native event", () => {
    start();
    expect(fixture.wake).toHaveBeenCalledOnce();
    stop();
    expect(fixture.cancel).toHaveBeenCalledOnce();
    start();
    expect(fixture.wake).toHaveBeenCalledTimes(2);
    expect(fixture.recover).not.toHaveBeenCalled();
  });

  it("waits for access revalidation and cancels that wait on stop", () => {
    fixture.state = { ...fixture.state, browserStatus: "stale" };
    start();
    expect(fixture.wake).not.toHaveBeenCalled();
    fixture.state = { ...fixture.state, browserStatus: "current" };
    for (const listener of fixture.stateListeners) listener();
    expect(fixture.wake).toHaveBeenCalledOnce();
    stop();
    expect(fixture.stateListeners.size).toBe(0);
  });

  it.each(["foreground", "online"] as const)("does not wake while %s is false", (field) => {
    fixture[field] = false;
    start();
    expect(fixture.wake).not.toHaveBeenCalled();
  });

  it("keeps the connections through a short app switch when the binary can", async () => {
    const stay = {
      eligible: () => true,
      begin: vi.fn(() => ({ remainingMs: Number.POSITIVE_INFINITY, end: vi.fn() })),
      confirmKept: vi.fn(async () => true),
      resumeKept: vi.fn(),
    };
    fixture.stayPolicy = stay;
    start();
    expect(fixture.createStayPolicy).toHaveBeenCalledWith(null);
    fixture.foreground = false;
    for (const listener of fixture.lifecycle) listener("background");
    expect(stay.begin).toHaveBeenCalledOnce();
    expect(fixture.cancel).not.toHaveBeenCalled();
    fixture.foreground = true;
    for (const listener of fixture.lifecycle) listener("foreground");
    await Promise.resolve();
    await Promise.resolve();
    expect(stay.confirmKept).toHaveBeenCalledOnce();
    expect(stay.resumeKept).toHaveBeenCalledOnce();
    expect(fixture.recover).not.toHaveBeenCalled();
  });

  it("binds only while the account can recover, and to one owner at a time", () => {
    fixture.state = { ...fixture.state, accountStatus: "signed-out" };
    start();
    expect(fixture.lifecycle.size).toBe(0);
    fixture.state = { ...fixture.state, accountStatus: "authenticated" };
    for (const listener of [...fixture.stateListeners]) listener();
    for (const listener of [...fixture.stateListeners]) listener();
    expect(fixture.lifecycle.size).toBe(1);
    fixture.state = { ...fixture.state, accountStatus: "signed-out" };
    for (const listener of [...fixture.stateListeners]) listener();
    expect(fixture.lifecycle.size).toBe(0);
    expect(fixture.cancel).toHaveBeenCalledOnce();
  });
});
