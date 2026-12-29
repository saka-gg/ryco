import type { McpServerName, McpWorkspaceId, ServerConfig } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  pageOf,
  startSettingsHost,
  STUDIO,
  type SettingsHost,
} from "../../../test/support/settingsHost.ts";
import {
  installationFixture,
  pluginFixture,
  pluginStatusFixture,
  providerFixture,
  serverFixture,
  serversFixture,
  workspaceFixture,
} from "./model/agents.testSupport.ts";

/** What the app's UI tests show in place of agents with servers and plugins of their own. */
const PAGE = "../../../../../apps/ios/UITests/Fixtures/MachineAgentsPage.snap";

let host: SettingsHost | undefined;
afterEach(() => host?.dispose());

const workspace = workspaceFixture();
const { config } = serverFixture();
const withTokenSaving =
  (tokenSaving?: boolean, settingsSharingVersion = 5) =>
  (machine: ServerConfig): ServerConfig => ({
    ...machine,
    settings: { ...machine.settings, ...(tokenSaving === undefined ? {} : { tokenSaving }) },
    environment: {
      ...machine.environment,
      capabilities: { ...machine.environment.capabilities, settingsSharingVersion },
    },
  });

it("shows the agents' page the app's UI tests are given", async () => {
  const servers = serversFixture(workspace, [
    serverFixture(),
    serverFixture({
      name: "a-server-with-quite-a-long-name" as McpServerName,
      config: { ...config, enabled: false },
      startupStatus: "disabled",
    }),
    serverFixture({
      name: "broken" as McpServerName,
      startupStatus: "failed",
      error: "The command was not found: broken-mcp",
    }),
  ]);
  host = await startSettingsHost({
    api: {
      mcp: {
        listWorkspaces: async () => ({
          workspaces: [workspace],
          providers: [providerFixture()],
          issues: [],
        }),
        listServers: async () => servers,
      },
      server: {
        listOpinionatedPlugins: async () => ({ plugins: [pluginFixture()] }),
        checkOpinionatedPlugins: async () => ({ statuses: [pluginStatusFixture()] }),
      },
      agentControl: {
        listMcpInstallations: async () => ({ installations: [installationFixture()] }),
        listIntegrations: async () => ({
          integrations: [],
          topology: { available: true, reason: null },
        }),
      },
    },
  });
  host.addMachine(STUDIO, "Studio", "owner", withTokenSaving(true));
  const page = host.openPage(pageOf("machine-agents", { environmentId: STUDIO }));
  await vi.waitFor(() => {
    expect(page.ids()).toContain("mcp.server.codex:home.broken");
    expect(page.ids()).toContain("plugin.rtk");
    expect(page.ids()).toContain("control.codex:home");
  });
  await expect(`${JSON.stringify(page.read(), null, 1)}\n`).toMatchFileSnapshot(PAGE);
});

it("keeps the page alive for the screen that stays, and an action with the agent it was shown for", async () => {
  const other = workspaceFixture({ id: "codex:work" as McpWorkspaceId });
  const asked: string[] = [];
  host = await startSettingsHost({
    api: {
      mcp: {
        listWorkspaces: async () => ({
          workspaces: [workspace, other],
          providers: [providerFixture()],
          issues: [],
        }),
        listServers: async ({ workspaceId }: { readonly workspaceId: string }) => {
          asked.push(workspaceId);
          return serversFixture(workspaceId === other.id ? other : workspace, [serverFixture()]);
        },
      },
    },
  });
  host.addMachine(STUDIO, "Studio", "owner");
  const reference = pageOf("machine-agents", { environmentId: STUDIO });
  const first = host.openPage(reference);
  const second = host.openPage(reference);
  const servers = () => second.ids().filter((id) => id.startsWith("mcp.server."));
  await vi.waitFor(() => expect(servers()).toEqual(["mcp.server.codex:home.github"]));
  expect(asked).toEqual(["codex:home"]);

  first.close();
  await host.change(reference, "mcp.agent", { kind: "choose", choice: other.id });
  await vi.waitFor(() => expect(servers()).toEqual(["mcp.server.codex:work.github"]));

  // The new connection starts with the first agent again; the row of the other one is gone.
  host.setConnected(STUDIO, false);
  host.setConnected(STUDIO, true);
  await vi.waitFor(() => expect(servers()).toEqual(["mcp.server.codex:home.github"]));
  await expect(
    host.change(reference, "mcp.server.codex:work.github", { kind: "tap" }),
  ).resolves.toMatchObject({ error: { code: "not-offered" } });
});

it("offers the plugins that save tokens only on a machine that has token saving on", async () => {
  const listOpinionatedPlugins = async () => ({ plugins: [pluginFixture()] });
  const checkOpinionatedPlugins = async () => ({ statuses: [pluginStatusFixture()] });
  host = await startSettingsHost({ server: { listOpinionatedPlugins, checkOpinionatedPlugins } });
  const reference = pageOf("machine-agents", { environmentId: STUDIO });
  host.addMachine(STUDIO, "Studio", "owner", withTokenSaving());
  const page = host.openPage(reference);
  // Nobody chose yet: off.
  expect(page.row("token-saving").control).toEqual({ kind: "switch", isOn: false });
  expect(page.section("plugins")).toBeUndefined();

  await host.change(reference, "token-saving", { kind: "switch", isOn: true });
  expect(host.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ tokenSaving: true }));

  host.addMachine(STUDIO, "Studio", "owner", withTokenSaving(true));
  await vi.waitFor(() => expect(page.ids()).toContain("plugin.rtk"));
  expect(page.row("token-saving").control).toEqual({ kind: "switch", isOn: true });

  // Its Ryco is too old to know the setting, or this phone may only read it.
  host.addMachine(STUDIO, "Studio", "owner", withTokenSaving(undefined, 4));
  await vi.waitFor(() => expect(page.section("token-saving")).toBeUndefined());
  host.addMachine(STUDIO, "Studio", "client", withTokenSaving());
  await vi.waitFor(() => expect(page.row("token-saving").isEnabled).toBe(false));
});
