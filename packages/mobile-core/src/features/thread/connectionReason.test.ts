import {
  hostedHubStore,
  type HostedHubNode,
  type HostedHubState,
} from "@ryco/client-runtime/authorization";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { ENVIRONMENT, message, startThreadHost, THREAD } from "../../../test/support/threadHost.ts";
import {
  resetCachedHubNodeRosterForTests,
  setCachedHubNodeRoster,
} from "../../hostedHub/nodeRoster.ts";
import {
  publishHubLaunchCheckSettled,
  resetHubLaunchStateForTests,
} from "../../hostedHub/retainedSessionAccess.ts";
import { setMobileHostedModeAvailable } from "../../hostedHub/runtimeAvailability.ts";
import { composerFeature } from "../composer/feature.ts";

let host: ReturnType<typeof startThreadHost>;
let addresses: ReturnType<typeof host.core.registry.catalog.registryStore.getState>["byId"];
const before = hostedHubStore.getState();
const listed: HostedHubNode = {
  id: "node-1",
  environmentId: ENVIRONMENT,
  label: "Studio",
  platformOs: "darwin",
  platformArch: "arm64",
  clientVersion: "1",
  createdAt: 0,
  updatedAt: 0,
  revocationReasonCode: null,
  grant: { id: "grant", role: "operator" },
  effectiveRole: "operator",
  revokedAt: null,
  lastAuthenticatedAt: null,
  presence: { online: true, lastHeartbeatAt: null },
};
const node = {
  nodeId: "node-1",
  environmentId: ENVIRONMENT as EnvironmentId,
  label: "Studio",
  effectiveRole: "operator" as const,
  revokedAt: null,
  presenceOnline: true,
  lastHeartbeatAt: null,
  lastAuthenticatedAt: null,
  observedAt: 1,
};
const hub = (state: Partial<HostedHubState>) => hostedHubStore.setState(state);

beforeEach(() => {
  host = startThreadHost(undefined, { features: (core) => [composerFeature(core)] });
  host.sync({ messages: [message("reply", "assistant", "Done")] });
  addresses = host.core.registry.catalog.registryStore.getState().byId;
  // The machine is the Hub's: this phone holds no address of its own for it.
  host.core.registry.catalog.registryStore.setState({ byId: {} });
  setCachedHubNodeRoster([node]);
  setMobileHostedModeAvailable(true);
  publishHubLaunchCheckSettled(true);
  hub({
    accountStatus: "authenticated",
    directoryStatus: "ready",
    browserStatus: "current",
    selectedNode: null,
    selectionStatus: "none",
    nodes: [listed],
  });
});
afterEach(() => {
  host.dispose();
  hostedHubStore.setState(before, true);
  resetCachedHubNodeRosterForTests();
  resetHubLaunchStateForTests();
  setMobileHostedModeAvailable(false);
});

const banner = () =>
  host
    .open("header")
    .read()
    .lists.banners.find(({ id }) => id === "cached");
const blocked = () =>
  host.core.composer.chat(scopeThreadRef(ENVIRONMENT as EnvironmentId, THREAD as ThreadId)).read()
    .block;

it.each<[string, Partial<HostedHubState>, string]>([
  ["is taken back", { nodes: [{ ...listed, revokedAt: 1 }] }, "taken back"],
  ["is gone from the Hub", { nodes: [] }, "no longer in your Hub"],
  ["needs a sign-in", { accountStatus: "signed-out" }, "signed out of the Hub"],
])("says that the machine %s, and takes no message for it", (_, state, words) => {
  host.goOffline();
  hub(state);
  expect(banner()).toMatchObject({ tone: "warning", text: expect.stringContaining(words) });
  expect(JSON.stringify(blocked())).toContain(words);
});

it.each<[Partial<HostedHubState>, string]>([
  [{ accountStatus: "unavailable" }, "does not answer"],
  [{ directoryStatus: "stale" }, "cannot be read"],
])("says what passes by itself, and lets a message wait: %j", (state, words) => {
  host.goOffline();
  hub(state);
  expect(banner()).toMatchObject({ tone: "warning", text: expect.stringContaining(words) });
  expect(JSON.stringify(blocked())).not.toContain(words);
});

it("says nothing more while the machine may still be connected", () => {
  host.goOffline();
  expect(banner()).toMatchObject({ tone: "info" });
  // Until the Hub answered the launch, the store's sign-out is no answer.
  resetHubLaunchStateForTests();
  hub({ accountStatus: "signed-out" });
  expect(banner()).toMatchObject({ tone: "info" });
  // Nor is the Hub's own side set up by then.
  setMobileHostedModeAvailable(false);
  expect(banner()).toMatchObject({ tone: "info" });
  expect(JSON.stringify(blocked())).not.toContain("Hub");
  publishHubLaunchCheckSettled(false);
  expect(banner()).toMatchObject({
    tone: "warning",
    text: expect.stringContaining("cannot connect through a Hub"),
  });
});

it("leaves a connected chat and a machine with an address of its own alone", () => {
  hub({ accountStatus: "signed-out" });
  expect(banner()).toBeUndefined();
  host.goOffline();
  host.core.registry.catalog.registryStore.setState({ byId: addresses });
  expect(banner()).toMatchObject({ tone: "info" });
});

it("follows the Hub while the chat is open", async () => {
  host.goOffline();
  const header = host.open("header");
  const text = () => header.read().lists.banners.find(({ id }) => id === "cached")?.text;
  hub({ accountStatus: "signed-out" });
  await eventually(() => expect(text()).toContain("signed out of the Hub"));
  hub({ accountStatus: "authenticated" });
  await eventually(() => expect(text()).not.toContain("Hub"));
});
