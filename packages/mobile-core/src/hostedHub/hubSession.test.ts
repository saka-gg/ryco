import { expect, it, vi } from "vite-plus/test";

const manager = vi.hoisted(() => ({
  sync: vi.fn(),
  networkChanged: vi.fn(),
  isOnline: () => false,
  dispose: vi.fn(),
}));
const phone = vi.hoisted(() => ({ tell: (_event: string) => {} }));
vi.mock("@ryco/client-runtime/relay/nativeHubSessionManager", () => ({
  createHubSessionManager: () => manager,
}));
vi.mock("@ryco/client-runtime/authorization", () => ({
  getHostedHubApi: () => ({ subscribeHubFeatures: () => () => {} }),
  hostedHubStore: { subscribe: () => () => {} },
}));
vi.mock("@ryco/client-runtime/relay", () => ({}));
vi.mock("@ryco/client-runtime/relay/deferredHubSessionSocket", () => ({}));
vi.mock("./relaySocket.ts", () => ({ setMobileRelayChannelsRideSession: () => {} }));
vi.mock("./runtimeConfig.ts", () => ({}));
vi.mock("../platform/appLifecycle.ts", () => ({
  mobileAppLifecycle: {
    subscribe: (listener: (event: string) => void) => {
      phone.tell = listener;
      return () => {};
    },
  },
}));

import { watchMobileHubSession } from "./hubSession.ts";

it("does not trust the account's socket after the app was away", () => {
  const stop = watchMobileHubSession();
  phone.tell("background");
  expect(manager.networkChanged).not.toHaveBeenCalled();
  phone.tell("foreground");
  expect(manager.networkChanged).toHaveBeenCalledTimes(1);
  phone.tell("network-changed");
  expect(manager.networkChanged).toHaveBeenCalledTimes(2);
  stop();
});
