import {
  AgentControlIntegrationId,
  EnvironmentId,
  type AgentControlExternalIntegration,
  type ServerSettings,
} from "@ryco/contracts";
import { SettingsEditingScopeProvider, SettingsTargetProvider } from "../../settingsTarget";
import "../../index.css";
import type { ReactNode } from "react";

import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

type HubAppsSettingsValue = ServerSettings["hubApps"];

const { DEFAULT_HUB_APPS } = vi.hoisted(() => ({
  DEFAULT_HUB_APPS: {
    enabled: false,
    maxRuntimeMode: "full-access",
    approvals: "none",
    commands: "off",
  } as HubAppsSettingsValue,
}));

const harness = vi.hoisted(() => ({
  enabled: false,
  delegation: { maxDepth: null as number | null, maxTasksPerTree: null as number | null },
  hosted: false,
  hubApps: DEFAULT_HUB_APPS,
  hubIdentity: vi.fn(),
  agentControlApi: {
    listIntegrations: vi.fn(),
    revokeIntegration: vi.fn(),
    deleteIntegration: vi.fn(),
  },
  updateSettings: vi.fn(),
  settingsAllowed: true,
  settingsReason: null as string | null,
  // Holds the Computer Use chunk's first load while a test keeps it pending.
  computerUseChunk: Promise.resolve() as Promise<void>,
}));

vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
  isHostedHubMode: () => harness.hosted,
}));

vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => ({}),
  useSettings: <T,>(
    selector: (settings: {
      agentControl: { enabled: boolean; delegation: typeof harness.delegation };
      hubApps: HubAppsSettingsValue;
    }) => T,
  ): T =>
    selector({
      agentControl: { enabled: harness.enabled, delegation: harness.delegation },
      hubApps: harness.hubApps,
    }),
  useUpdateSettings: () => ({ updateSettings: harness.updateSettings }),
}));

vi.mock("../../environmentApi", () => ({
  readEnvironmentApi: () => ({ agentControl: harness.agentControlApi }),
}));

vi.mock("../../environments/primary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../environments/primary")>()),
  fetchHubIdentity: harness.hubIdentity,
}));

vi.mock("../../hostedHub/capabilities", () => ({
  useHostedRpcCapability: () => ({
    allowed: harness.settingsAllowed,
    reason: harness.settingsReason,
  }),
  readHostedRpcCapability: () => ({ allowed: harness.settingsAllowed }),
  subscribeHostedRpcCapabilities: () => () => undefined,
}));

vi.mock("./IntegrationsSettings", () => ({
  ExternalIntegrationsSettings: () => <div data-testid="external-integrations">External MCP</div>,
}));

vi.mock("./AgentControlMcpInstallations", () => ({
  AgentControlMcpInstallations: () => (
    <div data-testid="agent-control-installations">Provider installation</div>
  ),
}));

vi.mock("./ComputerUseSettings", async () => {
  await harness.computerUseChunk;
  return {
    ComputerUseSettings: () => <div data-testid="computer-use">Computer Use and Browser Use</div>,
  };
});

import {
  AgentControlSettingsPanel,
  DeviceComputerUseSettings,
  loadDeviceComputerUseSettings,
} from "./IntegrationsSettingsPanel";
import { HubAppsSettingsPanel } from "./HubAppsSettings";
import { SharedSettingsSourceProvider } from "./sharedSettings/sharedSettingsSource";
import {
  createTestSharedSettings,
  TestDeviceTarget,
} from "./sharedSettings/sharedSettingsTestSource";

/** Agent Control on one simulated device, shared-settings rows and all. */
const renderAgentControl = () => renderOnDevice(<AgentControlSettingsPanel />);

function renderOnDevice(panel: ReactNode) {
  const network = createTestSharedSettings([
    {
      id: "local",
      label: "Studio Mac",
      settings: { agentControl: { enabled: harness.enabled, delegation: harness.delegation } },
    },
  ]);
  render(
    <SharedSettingsSourceProvider value={network.source}>
      <TestDeviceTarget network={network} id="local">
        {panel}
      </TestDeviceTarget>
    </SharedSettingsSourceProvider>,
  );
  return network;
}

const LOCAL_TARGET = {
  environmentId: EnvironmentId.make("local"),
  nodeLabel: "Studio Mac",
  serverConfig: null,
  primary: true,
  connected: true,
};

function OnDevice(props: { readonly target: typeof LOCAL_TARGET; readonly children: ReactNode }) {
  return (
    <SettingsEditingScopeProvider value="node">
      <SettingsTargetProvider value={props.target}>{props.children}</SettingsTargetProvider>
    </SettingsEditingScopeProvider>
  );
}

// Runs before anything else in this file loads the Computer Use chunk: the
// part keeps it once loaded.
describe("loadDeviceComputerUseSettings", () => {
  afterEach(() => {
    delete window.desktopBridge;
  });

  it("resolves with the desktop Computer Use controls loaded, so they render in the first commit", async () => {
    let releaseChunk = () => undefined as void;
    harness.computerUseChunk = new Promise<void>((resolve) => {
      releaseChunk = resolve;
    });
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { computerUse: {} },
    });

    let settled = false;
    const loading = loadDeviceComputerUseSettings().then((part) => {
      settled = true;
      return part;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);

    releaseChunk();
    const Part = await loading;
    expect(Part).toBe(DeviceComputerUseSettings);
    const mounted = await render(
      <OnDevice target={LOCAL_TARGET}>
        <Part />
      </OnDevice>,
    );
    // Synchronously after the first commit: no loading state in between.
    expect(mounted.container.querySelector('[data-testid="computer-use"]')).not.toBeNull();
    expect(mounted.container.textContent).not.toContain("Loading device integrations");
    await mounted.unmount();
  });
});

describe("DeviceComputerUseSettings", () => {
  beforeEach(() => {
    delete window.desktopBridge;
    harness.hosted = false;
  });

  afterEach(() => {
    delete window.desktopBridge;
  });

  it.each([false, true])(
    "never mounts local permission controls for a remote device (desktop=%s)",
    async (desktop) => {
      harness.hosted = !desktop;
      Object.defineProperty(window, "desktopBridge", {
        configurable: true,
        value: { computerUse: {} },
      });
      await render(
        <OnDevice
          target={{
            ...LOCAL_TARGET,
            environmentId: EnvironmentId.make("remote"),
            nodeLabel: "Build Mac",
            primary: !desktop,
          }}
        >
          <DeviceComputerUseSettings />
        </OnDevice>,
      );
      await expect.element(page.getByTestId("computer-use")).not.toBeInTheDocument();
      await expect.element(page.getByText(/Build Mac/)).toBeVisible();
    },
  );

  it("exposes native permissions for this computer in the desktop app", async () => {
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { computerUse: {} },
    });
    await render(
      <OnDevice target={LOCAL_TARGET}>
        <DeviceComputerUseSettings />
      </OnDevice>,
    );
    await expect.element(page.getByTestId("computer-use")).toBeVisible();
    await expect
      .element(page.getByText("Device permissions", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("says where computer use lives when this app has none", async () => {
    await render(
      <OnDevice target={LOCAL_TARGET}>
        <DeviceComputerUseSettings />
      </OnDevice>,
    );
    await expect.element(page.getByTestId("computer-use")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Computer use needs the Ryco desktop app on Studio Mac."))
      .toBeVisible();
  });
});

function hubApp(
  id: string,
  displayName: string,
  patch: Partial<AgentControlExternalIntegration> = {},
): { readonly integration: AgentControlExternalIntegration } {
  return {
    integration: {
      integrationId: AgentControlIntegrationId.make(id),
      displayName,
      clientKind: "generic-mcp",
      projectScope: { kind: "all" },
      capabilities: [],
      rateLimitPerMinute: 60,
      activeTaskLimit: 1,
      activeTaskCount: 0,
      expiresAt: null,
      revokedAt: null,
      pairingState: "paired",
      pairingCodeExpiresAt: null,
      pairedAt: null,
      createdAt: "2026-08-18T00:00:00.000Z",
      updatedAt: "2026-08-18T00:00:00.000Z",
      lastUsedAt: "2026-08-18T00:00:00.000Z",
      hubConnectionId: `hac_${"a".repeat(22)}`,
      ...patch,
    },
  };
}

/** Every test starts from a device with nothing on, which its owner may change. */
function resetHarness() {
  harness.enabled = false;
  harness.hubApps = DEFAULT_HUB_APPS;
  harness.delegation = { maxDepth: null, maxTasksPerTree: null };
  harness.hosted = false;
  harness.settingsAllowed = true;
  harness.settingsReason = null;
  vi.clearAllMocks();
  harness.hubIdentity.mockResolvedValue({ enrolled: "active" });
  harness.agentControlApi.listIntegrations.mockResolvedValue({ integrations: [] });
  harness.agentControlApi.revokeIntegration.mockResolvedValue(undefined);
  harness.agentControlApi.deleteIntegration.mockResolvedValue({ deleted: true });
}

describe("HubAppsSettingsPanel", () => {
  beforeEach(resetHarness);

  it("lets connected apps in on this device alone, without Agent Control", async () => {
    const network = renderOnDevice(<HubAppsSettingsPanel />);
    const toggle = page.getByRole("switch", { name: "Let connected apps use Studio Mac" });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(page.getByText("Threads run with")).not.toBeInTheDocument();
    await toggle.click();
    expect(harness.updateSettings).toHaveBeenCalledExactlyOnceWith({
      hubApps: { ...DEFAULT_HUB_APPS, enabled: true },
    });
    // Never by way of the settings devices share.
    expect(network.settings("local").hubApps.enabled).toBe(false);
  });

  it("limits what apps may do here, whatever the Hub allows", async () => {
    harness.hubApps = { ...DEFAULT_HUB_APPS, enabled: true };
    renderOnDevice(<HubAppsSettingsPanel />);
    await page.getByRole("switch", { name: "Ask me first" }).click();
    expect(harness.updateSettings).toHaveBeenLastCalledWith({
      hubApps: {
        enabled: true,
        maxRuntimeMode: "full-access",
        approvals: "device",
        commands: "off",
      },
    });
  });

  it("lets apps run commands only once the person says how, and says where the output goes", async () => {
    harness.hubApps = { ...DEFAULT_HUB_APPS, enabled: true };
    renderOnDevice(<HubAppsSettingsPanel />);
    await expect.element(page.getByText(/go to the assistant's provider/)).toBeVisible();
    await page.getByRole("combobox", { name: "Commands" }).click();
    await page.getByRole("option", { name: "Ask me each time" }).click();
    expect(harness.updateSettings).toHaveBeenLastCalledWith({
      hubApps: { ...harness.hubApps, commands: "ask" },
    });
  });

  it("says when commands still ask although they are set to run at once", async () => {
    const hint = page.getByText(/Commands still ask you first/);
    harness.hubApps = { ...DEFAULT_HUB_APPS, enabled: true, commands: "run" };
    renderOnDevice(<HubAppsSettingsPanel />);
    await expect.element(page.getByRole("combobox", { name: "Commands" })).toBeVisible();
    await expect.element(hint).not.toBeInTheDocument();
    harness.hubApps = { ...harness.hubApps, approvals: "device" };
    renderOnDevice(<HubAppsSettingsPanel />);
    await expect.element(hint).toBeVisible();
  });

  it("lists the apps that used this device, to block, unblock and forget", async () => {
    harness.hubApps = { ...DEFAULT_HUB_APPS, enabled: true };
    const standalone = hubApp("integration-standalone", "Terminal agent");
    delete (standalone.integration as { hubConnectionId?: unknown }).hubConnectionId;
    harness.agentControlApi.listIntegrations.mockResolvedValue({
      integrations: [
        hubApp("integration-claude", "Claude"),
        hubApp("integration-chatgpt", "ChatGPT", { revokedAt: "2026-08-19T00:00:00.000Z" }),
        standalone,
      ],
    });
    renderOnDevice(<HubAppsSettingsPanel />);

    await expect.element(page.getByText("Claude", { exact: true })).toBeVisible();
    // When it was last here, not that it still is: the Hub may have ended it since.
    await expect.element(page.getByText(/^Last used/).first()).toBeVisible();
    await expect.element(page.getByText("Terminal agent")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Block Claude" }).click();
    expect(harness.agentControlApi.revokeIntegration).toHaveBeenCalledExactlyOnceWith({
      integrationId: "integration-claude",
    });
    await expect.element(page.getByRole("button", { name: "Forget Claude" })).toBeEnabled();
    await page.getByRole("button", { name: "Forget Claude" }).click();
    await page.getByRole("button", { name: "Unblock ChatGPT" }).click();
    await vi.waitFor(() =>
      expect(harness.agentControlApi.deleteIntegration.mock.calls).toEqual([
        [{ integrationId: "integration-claude" }],
        [{ integrationId: "integration-chatgpt" }],
      ]),
    );
  });

  it("says a device without a Hub needs one, and offers no switch that would do nothing", async () => {
    harness.hubIdentity.mockResolvedValue({ enrolled: "none" });
    await render(
      <OnDevice target={LOCAL_TARGET}>
        <HubAppsSettingsPanel />
      </OnDevice>,
    );
    await expect.element(page.getByText(/Link Studio Mac to your Ryco account/)).toBeVisible();
    await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
  });

  it("keeps the switch disabled when Settings writes are unavailable", async () => {
    harness.settingsAllowed = false;
    harness.settingsReason = "Only an owner can change this setting.";
    renderOnDevice(<HubAppsSettingsPanel />);
    await expect
      .element(page.getByRole("switch", { name: "Let connected apps use Studio Mac" }))
      .toBeDisabled();
    await expect.element(page.getByText("Only an owner can change this setting.")).toBeVisible();
  });
});

describe("AgentControlSettingsPanel", () => {
  beforeEach(resetHarness);

  it("persists the Agent Control feature gate from Settings", async () => {
    const network = renderAgentControl();

    const toggle = page.getByLabelText("Enable Agent Control");
    await expect.element(toggle).not.toBeChecked();
    await expect.element(page.getByTestId("external-integrations")).not.toBeInTheDocument();

    await toggle.click();

    await expect
      .poll(() => network.settings("local").agentControl)
      .toEqual({ enabled: true, delegation: { maxDepth: null, maxTasksPerTree: null } });
  });

  it("keeps the toggle disabled when Settings writes are unavailable", async () => {
    harness.settingsAllowed = false;
    harness.settingsReason = "Only an owner can change this setting.";
    renderAgentControl();

    await expect.element(page.getByLabelText("Enable Agent Control")).toBeDisabled();
    await expect.element(page.getByText("Only an owner can change this setting.")).toBeVisible();
  });

  it("separates automatic and external setup when Agent Control is enabled", async () => {
    harness.enabled = true;
    render(<AgentControlSettingsPanel />);

    await expect.element(page.getByTestId("agent-control-installations")).toBeVisible();
    await expect.element(page.getByText("Use Ryco in another app (MCP)")).toBeVisible();
    await expect
      .element(page.getByText(/Ryco sessions receive the tools automatically/))
      .toBeVisible();
  });

  it("sets the delegation limits once Agent Control is on, keeping the other limit", async () => {
    harness.enabled = true;
    harness.delegation = { maxDepth: null, maxTasksPerTree: 50 };
    const network = renderAgentControl();

    // Each row of one setting has its own element id. "Open" reveals the first.
    await expect.element(page.getByLabelText("How deep tasks can go")).toBeVisible();
    const ids = Array.from(document.querySelectorAll('[id^="shared-setting-agentControl"]')).map(
      (element) => element.id,
    );
    expect(ids).toEqual([
      "shared-setting-agentControl",
      "shared-setting-agentControl-maxDepth",
      "shared-setting-agentControl-maxTasksPerTree",
      "shared-setting-agentControl-maxConcurrentTasks",
    ]);

    await page.getByLabelText("How deep tasks can go").click();
    await page.getByRole("option", { name: "1 level: tasks can't delegate" }).click();
    // The other limit and `enabled` stay as the device holds them.
    await expect
      .poll(() => network.settings("local").agentControl)
      .toEqual({ enabled: true, delegation: { maxDepth: 1, maxTasksPerTree: 50 } });

    await page.getByLabelText("Tasks per chat").click();
    await page.getByRole("option", { name: "250 tasks" }).click();
    await expect
      .poll(() => network.settings("local").agentControl)
      .toEqual({ enabled: true, delegation: { maxDepth: 1, maxTasksPerTree: 250 } });

    await page.getByLabelText("Concurrent tasks on this machine").click();
    await page.getByRole("option", { name: "2 tasks", exact: true }).click();
    await expect
      .poll(() => network.settings("local").agentControl.delegation)
      .toEqual({ maxDepth: 1, maxTasksPerTree: 250, maxConcurrentTasks: 2 });
    await page.getByLabelText("Concurrent tasks on this machine").click();
    await page.getByRole("option", { name: "No limit" }).click();
    await expect
      .poll(() => network.settings("local").agentControl.delegation.maxConcurrentTasks)
      .toBeNull();
  });

  it("hides the delegation limits while Agent Control is off", async () => {
    render(<AgentControlSettingsPanel />);
    await expect.element(page.getByText("Delegation limits")).not.toBeInTheDocument();
  });
});
