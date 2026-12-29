import "../../index.css";

import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { __resetLocalApiForTests } from "../../localApi.testSupport";
import { AppAtomRegistryProvider, resetAppAtomRegistryForTests } from "../../rpc/atomRegistry";
import { resetServerStateForTests } from "../../rpc/serverState";
import { SettingsEditingScopeProvider, SettingsTargetProvider } from "../../settingsTarget";
import { useTierOverrideStore } from "../../tierOverrideStore";
import { UsageFallbackProviderOrder } from "./UsageFallbackProviderOrder";

const settingsHarness = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  updateSettings: vi.fn(),
}));

// The rows read and write the targeted node's settings through these hooks. Every export is
// stubbed: modules the harness loads import the rest.
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (selector: (settings: Record<string, unknown>) => unknown) =>
    selector(settingsHarness.settings),
  useUpdateSettings: () => ({ updateSettings: settingsHarness.updateSettings }),
  getClientSettings: () => settingsHarness.settings,
  useClientSettingsHydrated: () => true,
  persistClientSettingsUpdate: async () => undefined,
  updateClientModelFavorites: () => undefined,
  updateClientAutoSettleAfterDays: () => undefined,
  updateClientClaudeResumeReview: () => undefined,
  isClaudeResumeReviewSkipped: () => false,
  __resetClientSettingsPersistenceForTests: () => undefined,
}));

const ENVIRONMENT_ID = EnvironmentId.make("environment-usage-fallback");

const provider = (instanceId: string, driver: string, displayName: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  availability: "available",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-04T09:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

function serverConfig(input: { readonly supported: boolean }): ServerConfig {
  return {
    environment: {
      environmentId: ENVIRONMENT_ID,
      label: "Build node",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        threadSettlement: true,
        usageLimitProviderFallback: input.supported,
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie", "bearer-session-token"],
      sessionCookieName: "ryco_session",
    },
    cwd: "/repo/project",
    keybindingsConfigPath: "/repo/project/.ryco-keybindings.json",
    keybindings: [],
    issues: [],
    providers: [
      provider("claudeAgent", "claudeAgent", "Claude"),
      provider("codex", "codex", "Codex"),
      provider("grok", "grok", "Grok"),
    ],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/repo/project/.ryco/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
  };
}

function Harness(props: { readonly config: ServerConfig }) {
  return (
    <AppAtomRegistryProvider>
      <SettingsEditingScopeProvider value="node">
        <SettingsTargetProvider
          value={{
            environmentId: ENVIRONMENT_ID,
            nodeLabel: "Build node",
            serverConfig: props.config,
            primary: false,
            connected: true,
          }}
        >
          <UsageFallbackProviderOrder />
        </SettingsTargetProvider>
      </SettingsEditingScopeProvider>
    </AppAtomRegistryProvider>
  );
}

describe("UsageFallbackProviderOrder", () => {
  let mounted: { readonly unmount: () => Promise<void> | void } | null = null;

  beforeEach(async () => {
    resetServerStateForTests();
    await __resetLocalApiForTests();
    useTierOverrideStore.setState({ override: "desktop" });
    settingsHarness.settings = { ...DEFAULT_SERVER_SETTINGS };
    settingsHarness.updateSettings.mockClear();
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    resetAppAtomRegistryForTests();
    useTierOverrideStore.setState({ override: null });
  });

  it("saves the whole order when a provider moves, and an exclusion", async () => {
    mounted = await render(<Harness config={serverConfig({ supported: true })} />);
    await expect.element(page.getByText("Fallback providers").first()).toBeVisible();
    await expect.element(page.getByLabelText("Move Claude up")).toBeDisabled();
    await page.getByLabelText("Move Codex up").click();
    expect(settingsHarness.updateSettings).toHaveBeenLastCalledWith({
      usageFallbackProviders: { order: ["codex", "claudeAgent", "grok"], excluded: [] },
    });
    await page.getByLabelText("Use Grok as a fallback").click();
    expect(settingsHarness.updateSettings).toHaveBeenLastCalledWith({
      usageFallbackProviders: { order: [], excluded: ["grok"] },
    });
  });

  it("is hidden while the fallback is off and on a node without it", async () => {
    settingsHarness.settings = { ...DEFAULT_SERVER_SETTINGS, newThreadsProviderFallback: "off" };
    mounted = await render(<Harness config={serverConfig({ supported: true })} />);
    await expect.element(page.getByLabelText("Move Codex up")).not.toBeInTheDocument();
    await mounted.unmount();
    settingsHarness.settings = { ...DEFAULT_SERVER_SETTINGS };
    mounted = await render(<Harness config={serverConfig({ supported: false })} />);
    await expect.element(page.getByLabelText("Move Codex up")).not.toBeInTheDocument();
  });
});
