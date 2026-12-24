import { EnvironmentId } from "@ryco/contracts";
import { vi } from "vite-plus/test";

import type { chatsContract } from "../../src/features/chats/contract.ts";
import type { FakeHostOptions } from "./fakeHost.ts";

/** The parts of `phoneHubHarness.ts` in the server package that these tests use. */
interface PhoneHub {
  readonly origin: string;
  readonly nodeIds: ReadonlyArray<string>;
  readonly environmentIds: ReadonlyArray<string>;
  readonly fetch: typeof fetch;
  readonly WebSocket: typeof WebSocket;
  readonly approveSignIn: (authorizationUrl: string) => string;
  readonly requests: ReadonlyArray<string>;
  readonly channels: ReadonlyArray<{
    readonly nodeId: string;
    readonly mode: () => string;
    readonly open: () => boolean;
    readonly drop: () => void;
  }>;
  readonly nodeErrors: () => ReadonlyArray<string>;
  readonly endSession: () => void;
  readonly holdShells: () => () => void;
  readonly setOnline: (nodeIndex: number, online: boolean) => void;
  readonly setReachable: (reachable: boolean) => void;
  readonly dispose: () => Promise<void>;
}

/** Loaded by URL: it runs the server's own node stack, which this package does not depend on. */
export async function createPhoneHub(options: {
  readonly nodes: number;
  readonly threadsPerNode?: number;
}): Promise<PhoneHub> {
  const url = new URL(
    "../../../../apps/server/src/hubConnector/testUtils/phoneHubHarness.ts",
    import.meta.url,
  );
  const module = await import(/* @vite-ignore */ url.href);
  return module.createPhoneHubHarness(options);
}

/**
 * A phone app signed out of `hub`, as a fresh process: its modules are
 * evaluated anew, so nothing a previous launch held in memory is left.
 */
export async function launchPhone(hub: PhoneHub, options: Omit<FakeHostOptions, "config"> = {}) {
  vi.resetModules();
  vi.stubGlobal("fetch", hub.fetch);
  vi.stubGlobal("WebSocket", hub.WebSocket);
  const { DIRECT_ONLY, startFakeHost } = await import("./fakeHost.ts");
  const host = startFakeHost({
    signInPage: hub.approveSignIn,
    ...options,
    config: { ...DIRECT_ONLY, hub: { baseUrl: hub.origin, relyingParty: "hub.example.test" } },
  });
  const chats = host.subscribe("chats.list", {
    filter: "all",
    environmentId: null,
    projectKey: null,
  });
  await vi.waitFor(() => host.value(chats));
  const hosted = await import("@ryco/client-runtime/authorization");
  return {
    ...host,
    /** Titles of the chats listed for one machine. */
    chatsOf: (environmentId: string) =>
      host
        .value<(typeof chatsContract)["topics"]["list"]>(chats)
        .lists.rows.filter((row) => row.environmentId === environmentId)
        .map((row) => row.title),
    hosted,
    account: () => hosted.hostedHubStore.getState().accountStatus,
    session: (environmentId: string) =>
      hosted.getHostedEnvironmentSessions().read(EnvironmentId.make(environmentId)),
    signIn: async () => {
      const { ensureMobileHostedDeviceKey } = await import("../../src/hostedHub/runtime.ts");
      await ensureMobileHostedDeviceKey();
      await hosted.hostedHubController.signIn();
    },
  };
}
