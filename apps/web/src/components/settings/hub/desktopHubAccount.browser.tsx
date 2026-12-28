// The Hub account in the desktop app, its home and in its settings, answered by desktop main.
import "../../../index.css";

import {
  EnvironmentId,
  type DesktopWorkspaceMachineProjection,
  type DesktopWorkspaceStateProjection,
} from "@ryco/contracts";
import { DEFAULT_HUB_APP_ACCESS } from "@ryco/contracts/hub-apps";
import type { DesktopHubAccountRequest } from "@ryco/contracts/desktop-hub-account";
import type {
  DesktopNearbyAnswer,
  DesktopNearbyDevices,
} from "@ryco/contracts/desktop-nearby-devices";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

// As a desktop build resolves them (`src/clientModeSeams.ts`).
vi.mock("../../../hostedHub/hubAccount", () => import("../../../hostedHub/hubAccount.standard"));
vi.mock(
  "../../../hostedHub/hubAccountApi",
  () => import("../../../hostedHub/hubAccountApi.standard"),
);
vi.mock(
  "../../../hostedHub/hubDirectory",
  () => import("../../../hostedHub/hubDirectory.standard"),
);
vi.mock("../../../hostedHub/hubNavigation", async () => ({
  ...(await import("../../../hostedHub/hubNavigation.standard")),
  openHubPage,
  openAppAddress: vi.fn(),
}));
vi.mock(
  "../../hostedHub/home/HubHomeFooter",
  () => import("../../hostedHub/home/HubHomeFooter.standard"),
);

const { openHubPage, workspace } = vi.hoisted(() => ({
  openHubPage: vi.fn(),
  workspace: { state: null as unknown, listeners: new Set<() => void>() },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useParams: () => undefined,
  Link: ({ children }: { readonly children: React.ReactNode }) => <a href="#thread">{children}</a>,
}));
vi.mock("../../../platform/desktopWorkspace", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const read = () => workspace.state;
  const subscribe = (listener: () => void) => {
    workspace.listeners.add(listener);
    return () => workspace.listeners.delete(listener);
  };
  return {
    ...(await importOriginal<typeof import("../../../platform/desktopWorkspace")>()),
    readDesktopWorkspaceState: read,
    subscribeDesktopWorkspaceState: subscribe,
    useDesktopWorkspaceState: () => useSyncExternalStore(subscribe, read),
    retainDesktopWorkspaceInteractiveScope: () => () => undefined,
  };
});

import { publishNodeConnection } from "@ryco/client-runtime/state/nodeRoutes";

import { getClientSettingsSnapshot } from "../../../hooks/clientSettingsStore";
import { resetHubAppsForTests } from "../../../hostedHub/hubApps";
import { forgetHubAccount } from "../../../hostedHub/rememberedHubAccount";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { DesktopHome } from "../../hostedHub/home/DesktopHome";
import { resetHubHomeForTests } from "../../hostedHub/home/hubHomeStore";
import { useDesktopWorkspaceState } from "../../../platform/desktopWorkspace";
import { SidebarProvider } from "../../ui/sidebar";
import { AnchoredToastProvider, ToastProvider } from "../../ui/toast";
import type { SettingsDeviceChoice } from "../useSettingsDevices";
import { AddDeviceSettings } from "./AddDeviceSettings";
import { ConnectedAppsSettings } from "./ConnectedAppsSettings";
import { DesktopAccountSettings } from "./DesktopAccountSettings";
import { DeviceConnections } from "./DeviceConnections";

const LAPTOP = EnvironmentId.make("env_a");
const SERVER = EnvironmentId.make("env_b");
const nodeId = (letter: string) => `node_${letter.repeat(22)}`;
const node = (letter: string, label: string, online: boolean) => ({
  id: nodeId(letter),
  environmentId: EnvironmentId.make(`env_${letter}`),
  label,
  platformOs: "darwin",
  platformArch: "arm64",
  clientVersion: "0.1.73",
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: null,
  revokedAt: null,
  revocationReasonCode: null,
  grant: { id: "grant", role: "owner" },
  effectiveRole: "owner",
  presence: { online, lastHeartbeatAt: Date.now() },
  // What the website may not open is what this app is for.
  capabilities: { repositoryIdentity: true, nativeClientRequired: true },
});
const OVERVIEW = {
  protocolVersion: 1,
  mcpUrl: "https://hub.example.com/mcp",
  connections: [
    {
      connectionId: `hac_${"c".repeat(22)}`,
      name: "ChatGPT",
      kind: "oauth",
      client: {
        name: "ChatGPT",
        identityHost: "chatgpt.com",
        host: "chatgpt.com",
        brand: "chatgpt",
      },
      access: DEFAULT_HUB_APP_ACCESS,
      createdAt: Date.now() - 86_400_000,
      updatedAt: Date.now() - 86_400_000,
      lastUsedAt: Date.now() - 300_000,
      expiresAt: null,
    },
  ],
  nodes: [
    {
      nodeId: nodeId("a"),
      environmentId: "env_a",
      label: "MacBook",
      role: "owner",
      status: "on",
      maxRuntimeMode: "full-access",
      approvals: "none",
    },
  ],
};
const PROFILE = {
  username: "sam",
  usernameNeedsChange: false,
  usernameChangedAt: null,
  usernameChangeAvailableAt: null,
  displayName: "Sam",
  createdAt: 1,
};
const ANSWERS: Record<string, unknown> = {
  getAccountProfile: PROFILE,
  listNodes: [node("a", "MacBook", true), node("b", "Workstation", false)],
  getHubApps: OVERVIEW,
  listAccountSessions: [],
  listHubAppActivity: [],
};
const hubAccount = vi.fn(async (request: DesktopHubAccountRequest) => ({
  ok: true as const,
  value: ANSWERS[request.method],
}));

const machine = (
  environmentId: EnvironmentId,
  label: string,
  online: boolean,
): DesktopWorkspaceMachineProjection => ({
  environmentId,
  nodeId: null,
  label,
  online,
  nativeTrust: "account-trusted",
  connectionState: online ? "connected" : "disconnected",
  canReadMetadata: true,
  canConnect: online,
  canMutate: online,
  effectiveRole: "owner",
  accessReasons: [],
});
const SIGNED_OUT: DesktopWorkspaceStateProjection = {
  status: "signed-out",
  accountId: null,
  localEnvironmentId: null,
  machines: [],
  snapshots: [],
  queuedEnvironmentIds: [],
  activeConnectionCount: 0,
};
const SIGNED_IN = {
  ...SIGNED_OUT,
  status: "ready",
  sessionKnown: true,
  accountId: "acct_1",
} as const;
const say = (state: DesktopWorkspaceStateProjection) => {
  workspace.state = state;
  for (const listener of workspace.listeners) listener();
};

const choice = (
  environmentId: EnvironmentId,
  label: string,
  status: SettingsDeviceChoice["status"],
): SettingsDeviceChoice => ({
  environmentId,
  label,
  status,
  disabled: false,
  kind: "hub",
  lastSeenAt: null,
});
const COMPUTER: SettingsDeviceChoice = {
  ...choice(EnvironmentId.make("env_own"), "Studio Mac", null),
  kind: "this-computer",
};

/** Settings → Devices & connections, listing this computer and what the workspace knows. */
function Devices({
  onOpenSettings = () => undefined,
}: {
  readonly onOpenSettings?: (environmentId: EnvironmentId) => void;
}) {
  const { machines } = useDesktopWorkspaceState();
  return (
    <DeviceConnections
      choices={[
        COMPUTER,
        ...machines.map((entry) =>
          choice(entry.environmentId, entry.label, entry.online ? null : "offline"),
        ),
      ]}
      primaryEnvironmentId={COMPUTER.environmentId}
      hubAccount
      onOpenSettings={onOpenSettings}
    />
  );
}

/** What the first row of an order says it is. */
const firstWay = (list: Locator) => list.element().querySelector("li p")?.textContent;

let mounted: Awaited<ReturnType<typeof render>> | null = null;
async function show(body: React.ReactNode) {
  mounted = await render(
    <ToastProvider>
      <AnchoredToastProvider>
        <SidebarProvider>{body}</SidebarProvider>
      </AnchoredToastProvider>
    </ToastProvider>,
  );
}

beforeEach(async () => {
  await page.viewport(1_280, 860);
  Reflect.set(window, "desktopBridge", {
    hubAccount,
    getHubLaunchConfig: async () => ({
      origin: "https://hub.example.com",
      hostedIdentitySupported: true,
    }),
    connectHostedIdentity: vi.fn(async () => ({ status: "ready" })),
    getHostedIdentityState: async () => ({ status: "ready" }),
    disconnectHostedIdentity: vi.fn(async () => ({ status: "signed-out" })),
  });
  hubAccount.mockClear();
  openHubPage.mockClear();
  resetHubHomeForTests();
  say(SIGNED_IN);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  say({ ...SIGNED_OUT, sessionKnown: true });
  resetHubAppsForTests();
  forgetHubAccount();
  Reflect.deleteProperty(window, "desktopBridge");
  document.body.innerHTML = "";
});

let devicesFound = 0;
/** Another one for each test: what was added is not offered again. */
const newDevice = () => ({
  id: `device-${String(++devicesFound)}`,
  name: "Studio",
  kind: "server" as const,
  address: "192.168.1.9",
  version: "0.1.73",
  compatibility: "ready" as const,
});
const ENROLLMENT = {
  id: "enr_1",
  label: "Studio · 7K2Q",
  platformOs: "linux",
  platformArch: "x64",
  clientVersion: "0.1.73",
  algorithm: "ed25519",
  fingerprint: "SHA256:abc",
  createdAt: 10,
  expiresAt: Date.now() + 600_000,
};

/** The app's look at the network, with a person at the device whose answer the test gives. */
function findNearby(changes: Partial<DesktopNearbyDevices> = {}) {
  const person = { agree: (_answer: DesktopNearbyAnswer) => undefined as void };
  const device = newDevice();
  const cancel = vi.fn(async () => undefined);
  const answer = vi.fn(
    () =>
      new Promise<DesktopNearbyAnswer>((resolve) => {
        person.agree = resolve;
      }),
  );
  const nearby = {
    scanNetwork: vi.fn(async () => ({ state: "ready" as const, devices: [device] })),
    scanTailscale: vi.fn(async () => ({ state: "missing" as const, devices: [] })),
    ask: vi.fn(async () => ({ ok: true as const, code: "482913" })),
    answer,
    cancel,
    ...changes,
  } satisfies DesktopNearbyDevices;
  window.desktopBridge!.nearbyDevices = nearby;
  window.desktopBridge!.discoverSshHosts = async () => [
    {
      alias: "gpu-server",
      hostname: "gpu-server",
      username: null,
      port: null,
      source: "ssh-config",
    },
  ];
  return { answer, cancel, device, nearby, person };
}
const asked = (method: DesktopHubAccountRequest["method"]) =>
  hubAccount.mock.calls.map(([request]) => request).filter((request) => request.method === method);

describe("adding a device in the desktop app", () => {
  afterEach(() => {
    ANSWERS.listNodes = [node("a", "MacBook", true), node("b", "Workstation", false)];
    ANSWERS.lookupNodeEnrollment = undefined;
  });

  it("adds a found one with a press and a look at the code, and names it", async () => {
    const { device, nearby, person } = findNearby();
    ANSWERS.lookupNodeEnrollment = ENROLLMENT;
    await show(<AddDeviceSettings hubAccount />);
    await page.getByRole("button", { name: "Add Studio" }).click();
    await expect.element(page.getByRole("heading", { name: "Is this Studio?" })).toHaveFocus();
    await expect.element(page.getByLabelText("Code 4 8 2 9 1 3")).toBeVisible();
    expect(nearby.ask).toHaveBeenCalledWith(device.id);
    // Nothing reaches the Hub before the person at the device agreed.
    expect(asked("lookupNodeEnrollment")).toEqual([]);

    person.agree({ ok: true, deviceCode: "WDJB-MJHT", fingerprint: "SHA256:abc" });
    const add = page.getByRole("button", { name: "Add device", exact: true });
    await expect.element(add).toHaveFocus();
    await expect.element(page.getByText("Linux · x64 · Ryco 0.1.73 · 192.168.1.9")).toBeVisible();
    expect(asked("approveNodeEnrollment")).toEqual([]);
    ANSWERS.listNodes = [
      node("a", "MacBook", true),
      { ...node("c", ENROLLMENT.label, true), createdAt: 11 },
    ];
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("heading", { name: "Studio is on your account" }))
      .toBeVisible();
    expect(asked("approveNodeEnrollment")).toEqual([
      { method: "approveNodeEnrollment", deviceCode: "WDJB-MJHT" },
    ]);
    await page.getByLabelText("Name").fill("Studio in the attic");
    await page.getByRole("button", { name: "Done" }).click();
    await expect.poll(() => useSettingsDialogStore.getState().section).toBe("devices");
    expect(asked("renameNode")).toEqual([
      { method: "renameNode", nodeId: nodeId("c"), label: "Studio in the attic" },
    ]);
    // The device keeps what it was given, and is not offered again while it still answers.
    expect(nearby.cancel).not.toHaveBeenCalled();
    await mounted?.unmount();
    await show(<AddDeviceSettings hubAccount />);
    await expect.element(page.getByText("Nothing new here yet")).toBeVisible();
  });

  it("adds nothing when the device showed another code, or is another one to the Hub", async () => {
    const { answer, cancel, person } = findNearby();
    ANSWERS.lookupNodeEnrollment = ENROLLMENT;
    await show(<AddDeviceSettings hubAccount />);
    await page.getByRole("button", { name: "Add Studio" }).click();
    await expect.poll(() => answer.mock.calls.length).toBe(1);
    person.agree({ ok: true, deviceCode: "WDJB-MJHT", fingerprint: "SHA256:abc" });
    await page.getByRole("button", { name: "It showed another code" }).click();
    await expect.element(page.getByRole("heading", { name: "Nothing was added" })).toBeVisible();
    await expect.poll(() => asked("denyNodeEnrollment").length).toBe(1);

    await page.getByRole("button", { name: "Back to found devices" }).click();
    await page.getByRole("button", { name: "Add Studio" }).click();
    await expect.poll(() => answer.mock.calls.length).toBe(2);
    person.agree({ ok: true, deviceCode: "WDJB-MJHT", fingerprint: "SHA256:other" });
    await expect.element(page.getByText(/^The Hub has other details about Studio/)).toBeVisible();
    expect(asked("approveNodeEnrollment")).toEqual([]);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("lets the device go when the person leaves, and says why it was not added", async () => {
    const { answer, cancel, person } = findNearby();
    await show(<AddDeviceSettings hubAccount />);
    await page.getByRole("button", { name: "Add Studio" }).click();
    await expect.element(page.getByText("Waiting for Studio…")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => cancel.mock.calls.length).toBe(1);
    await page.getByRole("button", { name: "Add Studio" }).click();
    await expect.poll(() => answer.mock.calls.length).toBe(2);
    person.agree({ ok: false, failure: "declined" });
    await expect.element(page.getByText("Somebody at Studio said no.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers a way to every other computer it knows, and none for those on the account", async () => {
    const tailscale = (name: string, online: boolean, version: string | null) => ({
      id: name,
      name,
      host: `${name}.tail1234.ts.net`,
      address: "100.101.1.2",
      os: "linux" as const,
      online,
      ryco: version === null ? null : { environmentId: `env_${name}`, label: name, version },
    });
    findNearby({
      scanNetwork: async () => ({
        state: "ready",
        devices: [{ ...newDevice(), compatibility: "device-too-old" }],
      }),
      scanTailscale: async () => ({
        state: "running",
        devices: [
          tailscale("macbook", true, null),
          tailscale("build-box", true, null),
          tailscale("atelier", true, "0.1.72"),
          tailscale("thinkpad", false, null),
        ],
      }),
    });
    await show(<AddDeviceSettings hubAccount />);
    await expect.element(page.getByText("Update Ryco there first")).toBeVisible();
    await expect.element(page.getByText("MacBook is on your account already.")).toBeVisible();
    await expect.element(page.getByText("Offline", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Set up build-box" }).click();
    await expect
      .element(page.getByRole("button", { name: "Copy command: npx ryco-cli setup" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Set up over SSH" })).toBeVisible();
    await page.getByRole("button", { name: "Set up build-box" }).click();
    await page.getByRole("button", { name: "How to add atelier" }).click();
    await expect
      .element(page.getByRole("button", { name: "Copy command: ryco setup" }))
      .toBeVisible();
    await page.getByRole("button", { name: "1 computer from your SSH configuration" }).click();
    await expect.element(page.getByRole("button", { name: "Set up gpu-server" })).toBeVisible();
    // The code still has its page, and leads back here.
    await page.getByRole("button", { name: "Enter a code" }).click();
    await expect.element(page.getByLabelText("Device code")).toHaveFocus();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByText("Found nearby")).toBeVisible();
  });
});

describe("the Hub account in the desktop app", () => {
  it("shows the website's home from what main answers", async () => {
    await show(<DesktopHome />);
    await expect.element(page.getByRole("heading", { level: 1, name: /, sam$/ })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "MacBook", exact: false }).first())
      .toBeEnabled();
    await expect.element(page.getByText("Workstation")).toBeVisible();
    await expect.element(page.getByText("ChatGPT").first()).toBeVisible();
    await page.getByRole("button", { name: "Add device" }).click();
    expect(openHubPage).toHaveBeenLastCalledWith("add-device");
    await page.getByRole("button", { name: "Manage" }).click();
    expect(openHubPage).toHaveBeenLastCalledWith("apps");
  });

  it("has the app's empty state without an account", async () => {
    say({ ...SIGNED_OUT, sessionKnown: true });
    await show(<DesktopHome />);
    await expect.element(page.getByText("Pick a thread to continue")).toBeVisible();
    expect(hubAccount).not.toHaveBeenCalled();
  });

  it("keeps the account on screen while main restores it, and lets go once it is over", async () => {
    await show(<DesktopHome />);
    await expect.element(page.getByText("Workstation")).toBeVisible();
    await expect.element(page.getByRole("heading", { level: 1, name: /, sam$/ })).toBeVisible();
    await mounted?.unmount();
    // The next launch, before main has asked the Hub.
    say(SIGNED_OUT);
    await show(<DesktopHome />);
    await expect.element(page.getByRole("heading", { level: 1, name: /, sam$/ })).toBeVisible();
    await expect.element(page.getByText("Workstation")).toBeVisible();
    say({ ...SIGNED_OUT, sessionKnown: true });
    await expect.element(page.getByText("Pick a thread to continue")).toBeVisible();
  });

  it("manages the apps, and every device's own switch and limits, in settings", async () => {
    await show(<ConnectedAppsSettings />);
    await expect.element(page.getByText("https://hub.example.com/mcp").first()).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Where apps may work" })).toBeVisible();
    // The device's own settings, once it is connected.
    const limits = page.getByRole("button", { name: "Limits for connected apps on MacBook" });
    await limits.click();
    await expect.element(limits).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(page.getByText("Its limits show once MacBook is connected."))
      .toBeVisible();
    await page
      .getByRole("button", { name: /ChatGPT/ })
      .first()
      .click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(hubAccount).toHaveBeenCalledWith({
      method: "listHubAppActivity",
      connectionId: OVERVIEW.connections[0]!.connectionId,
    });
  });

  it("shows the way to each device, and keeps the order a person chooses", async () => {
    say({
      ...SIGNED_IN,
      machines: [machine(LAPTOP, "MacBook", true), machine(SERVER, "Workstation", false)],
    });
    publishNodeConnection(LAPTOP, {
      routes: [
        { kind: "lan", address: "192.168.1.20:3783", state: "in-use", checkedAt: 1 },
        { kind: "hub", address: null, state: "available", checkedAt: null },
      ],
      inUse: "lan",
      connectedAt: 1,
      roundTripMs: 2.4,
    });
    const onOpenSettings = vi.fn();
    await show(<Devices onOpenSettings={onOpenSettings} />);
    const laptop = page.getByRole("button", { name: "MacBook: LAN · 2 ms" });
    await expect.element(laptop).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Workstation: Offline" })).toBeVisible();

    // One order for all of them, until a device is chosen.
    const general = page.getByRole("list", {
      name: "Order in which the ways to a device are tried",
    });
    await expect.poll(() => firstWay(general)).toBe("Local network");
    await laptop.click();
    const own = page.getByRole("list", { name: "Order in which the ways to MacBook are tried" });
    await expect.element(own.getByText("192.168.1.20:3783")).toBeVisible();
    await expect.element(own.getByText("In use · 2 ms")).toBeVisible();
    await own.getByRole("button", { name: "Use Ryco Hub first" }).click();
    await expect.poll(() => firstWay(own)).toBe("Ryco Hub");
    expect(getClientSettingsSnapshot()).toMatchObject({
      nodeRouteOrderByEnvironment: { [LAPTOP]: ["hub", "lan", "tailscale", "public"] },
    });
    expect(getClientSettingsSnapshot().nodeRouteOrder).toBeUndefined();
    await page.getByRole("button", { name: "Use the general order" }).click();
    await expect.poll(() => firstWay(own)).toBe("Local network");

    // The keyboard moves a way as the pointer does.
    // Everything else about the device is there too.
    await expect.element(page.getByText("Encrypted · Account trusted · Connected")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Remove…" })).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    expect(onOpenSettings).toHaveBeenLastCalledWith(LAPTOP);
    await page.getByRole("button", { name: "Close MacBook" }).click();
    const handle = general.getByRole("button", { name: /^Move Tailscale/ });
    (handle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Space}");
    await expect.element(handle).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{ArrowUp}");
    await expect
      .element(page.getByText(/tailscale was moved over droppable area lan/))
      .toBeInTheDocument();
    await userEvent.keyboard("{Space}");
    await expect.poll(() => firstWay(general)).toBe("Tailscale");
    await page.getByRole("button", { name: "Reset" }).click();
    await expect.poll(() => firstWay(general)).toBe("Local network");
  });

  it("shows a device it is connected to directly as there, though the Hub does not reach it", async () => {
    const lost = machine(SERVER, "Workstation", true);
    say({
      ...SIGNED_IN,
      machines: [machine(LAPTOP, "MacBook", true), { ...lost, offHub: true }],
    });
    publishNodeConnection(SERVER, {
      routes: [
        { kind: "lan", address: "192.168.1.30:3783", state: "in-use", checkedAt: 1 },
        { kind: "hub", address: null, state: "unreachable", checkedAt: null },
      ],
      inUse: "lan",
      connectedAt: 1,
      roundTripMs: 1,
    });
    await show(<Devices />);
    await expect
      .element(page.getByRole("button", { name: "Workstation: LAN · 1 ms" }))
      .toBeVisible();
    // Once that connection is gone too, it is what the Hub says it is.
    publishNodeConnection(SERVER, null);
    say({ ...SIGNED_IN, machines: [machine(SERVER, "Workstation", false)] });
    await expect.element(page.getByRole("button", { name: "Workstation: Offline" })).toBeVisible();
  });

  it("shows a device paired directly on the same map, without ways of the account", async () => {
    say(SIGNED_IN);
    await show(
      <DeviceConnections
        choices={[COMPUTER, { ...choice(SERVER, "Build box", null), kind: "ssh" }]}
        primaryEnvironmentId={COMPUTER.environmentId}
        hubAccount
        onOpenSettings={() => undefined}
      />,
    );
    await page.getByRole("button", { name: "Build box: SSH" }).click();
    await expect.element(page.getByText(/^Paired with this app directly/)).toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: "Only through the Hub" }))
      .not.toBeInTheDocument();
  });

  it("takes a device off the account after a confirmation", async () => {
    say({ ...SIGNED_IN, machines: [machine(SERVER, "Workstation", false)] });
    await show(<Devices />);
    await page.getByRole("button", { name: "Workstation: Offline" }).click();
    await page.getByRole("button", { name: "Remove…" }).click();
    expect(asked("revokeNode")).toEqual([]);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Revoke/ })
      .click();
    await expect.poll(() => asked("revokeNode").length).toBe(1);
  });

  it("asks to sign in where the devices would be, and leads to every way to add one", async () => {
    say({ ...SIGNED_OUT, sessionKnown: true });
    await show(<Devices />);
    await page.getByRole("button", { name: "Sign in" }).click();
    expect(useSettingsDialogStore.getState().section).toBe("account");
    await page.getByRole("button", { name: /^Add a device/ }).click();
    expect(useSettingsDialogStore.getState().section).toBe("add-device");
    await mounted?.unmount();
    await show(<AddDeviceSettings hubAccount />);
    await expect.element(page.getByText("Another Ryco by its address")).toBeVisible();
    await expect.element(page.getByText("Found nearby")).not.toBeInTheDocument();
  });

  it("says where the devices are that this computer is missing from its account, and leads to the fix", async () => {
    Object.assign(window.desktopBridge!, {
      getHostedIdentityState: async () => ({ status: "ready", computerProblem: "removed" }),
    });
    await show(<Devices />);
    await expect.element(page.getByText("This computer is not in your account yet")).toBeVisible();
    await expect
      .element(page.getByText(/This computer was removed from your account/))
      .toBeVisible();
    await page.getByRole("button", { name: "Open Account" }).click();
    expect(useSettingsDialogStore.getState().section).toBe("account");
  });

  it("signs out only after a confirmation, and then offers to sign in again", async () => {
    await show(<DesktopAccountSettings />);
    await expect.element(page.getByText("@sam").first()).toBeVisible();
    await expect.element(page.getByText("Where you're signed in")).toBeVisible();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    expect(window.desktopBridge!.disconnectHostedIdentity).not.toHaveBeenCalled();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    expect(window.desktopBridge!.disconnectHostedIdentity).toHaveBeenCalledOnce();
    say({ ...SIGNED_OUT, sessionKnown: true });
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect.element(page.getByText("@sam")).not.toBeInTheDocument();
  });

  it("says in one line that this computer is in the account, and how it is protected", async () => {
    Object.assign(window.desktopBridge!, {
      getHostedIdentityState: async () => ({ status: "ready", computerJoined: true }),
    });
    await show(<DesktopAccountSettings />);
    await expect.element(page.getByText("In your account")).toBeVisible();
    await expect
      .element(page.getByText(/Its key stays on this computer.*encrypted end to end/))
      .toBeVisible();
  });

  it("offers to add this computer, and to sign out, while it is signed in and out of the account", async () => {
    Object.assign(window.desktopBridge!, {
      getHostedIdentityState: async () => ({ status: "ready", computerProblem: "unreachable" }),
    });
    await show(<DesktopAccountSettings />);
    await expect.element(page.getByText(/could not reach your account/)).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    expect(window.desktopBridge!.connectHostedIdentity).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  });
});
