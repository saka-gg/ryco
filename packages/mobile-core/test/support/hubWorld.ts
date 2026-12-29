import { EnvironmentId } from "@ryco/contracts";
import type { PushRegisterDeviceInput } from "@ryco/contracts/push";
import type { NativePushRegistrationInput } from "@ryco/contracts/push-hub";
import { vi } from "vite-plus/test";

import { openAlertSettings } from "./alertSettings.ts";
import { eventually } from "./eventually.ts";
import type { chatsContract } from "../../src/features/chats/contract.ts";
import type { PushBuild } from "../../src/host/notificationDevice.ts";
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
  readonly commands: ReadonlyArray<{
    readonly type: string;
    readonly message?: { readonly text: string };
  }>;
  readonly push: {
    readonly registration: NativePushRegistrationInput | null;
    readonly devices: ReadonlyMap<number, PushRegisterDeviceInput>;
  };
  readonly nodeErrors: () => ReadonlyArray<string>;
  readonly endSession: () => void;
  readonly holdShells: () => () => void;
  readonly setOnline: (nodeIndex: number, online: boolean) => void;
  readonly setListed: (nodeIndex: number, listed: boolean) => void;
  readonly holdDirectory: () => () => void;
  readonly setReachable: (reachable: boolean) => void;
  readonly loseSockets: () => () => void;
  readonly dispose: () => Promise<void>;
}

/** Loaded by URL: it runs the server's own node stack, which this package does not depend on. */
export async function createPhoneHub(options: {
  readonly nodes: number;
  readonly threadsPerNode?: number;
  readonly role?: "viewer" | "operator" | "owner";
  readonly pushTopics?: ReadonlyArray<string>;
  readonly origin?: string;
  readonly liveActivities?: boolean;
  readonly working?: boolean;
  readonly temporary?: boolean;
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
export async function launchPhone(
  hub: PhoneHub,
  {
    push = null,
    ...options
  }: Omit<FakeHostOptions, "config"> & { readonly push?: PushBuild | null } = {},
) {
  vi.resetModules();
  vi.stubGlobal("fetch", hub.fetch);
  vi.stubGlobal("WebSocket", hub.WebSocket);
  const { DIRECT_ONLY, startFakeHost } = await import("./fakeHost.ts");
  const host = startFakeHost({
    signInPage: hub.approveSignIn,
    ...options,
    config: {
      ...DIRECT_ONLY,
      push,
      hub: { baseUrl: hub.origin, relyingParty: "hub.example.test" },
    },
  });
  const chats = host.subscribe("chats.list", {});
  await eventually(() => host.value(chats));
  const hosted = await import("@ryco/client-runtime/authorization");
  let alertSettings: ReturnType<typeof openAlertSettings> | null = null;
  const list = () => host.value<(typeof chatsContract)["topics"]["list"]>(chats);
  return {
    ...host,
    /** The Chats tab. */
    list,
    /** Titles of the chats listed for one machine. */
    chatsOf: (environmentId: string) =>
      list().lists.rows.flatMap(({ content }) =>
        content.kind === "chat" && content.environmentId === environmentId ? [content.title] : [],
      ),
    hosted,
    /** The Notifications page, which stays open. */
    alertSettings: () => (alertSettings ??= openAlertSettings(host)),
    account: () => hosted.hostedHubStore.getState().accountStatus,
    session: (environmentId: string) =>
      hosted.getHostedEnvironmentSessions().read(EnvironmentId.make(environmentId)),
    signIn: () => host.run("hub.signIn", { method: "browser" }),
  };
}
