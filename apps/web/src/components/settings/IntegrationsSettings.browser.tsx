import "../../index.css";

import { AgentControlIntegrationId, EnvironmentId } from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const harness = vi.hoisted(() => ({
  listIntegrations: vi.fn(),
  createIntegration: vi.fn(),
  updateIntegration: vi.fn(),
  resumeIntegrationPairing: vi.fn(),
  revokeIntegration: vi.fn(),
  deleteIntegration: vi.fn(),
}));

import {
  resetPrimaryEnvironmentDescriptorForTests,
  writePrimaryEnvironmentDescriptor,
} from "../../environments/primary";

afterEach(() => resetPrimaryEnvironmentDescriptorForTests());

vi.mock("../../environmentApi", () => {
  const readEnvironmentApi = () => ({ agentControl: harness });
  return { readEnvironmentApi, ensureEnvironmentApi: readEnvironmentApi };
});

import { ExternalIntegrationsSettings } from "./IntegrationsSettings";

const detail = {
  integration: {
    integrationId: AgentControlIntegrationId.make("integration-browser"),
    displayName: "Browser test Codex",
    clientKind: "codex" as const,
    projectScope: { kind: "all" as const },
    capabilities: [
      "external.projects.list",
      "external.tasks.create",
      "external.tasks.read",
    ] as never,
    rateLimitPerMinute: 60,
    activeTaskLimit: 1,
    activeTaskCount: 0,
    expiresAt: null,
    revokedAt: null,
    pairingState: "pending" as const,
    pairingCodeExpiresAt: "2099-08-18T01:00:00.000Z",
    pairedAt: null,
    createdAt: "2026-08-18T00:00:00.000Z",
    updatedAt: "2026-08-18T00:00:00.000Z",
    lastUsedAt: null,
  },
  setup: {
    pairCommand: {
      command: "/actual/runtime/node",
      args: ["/actual/ryco/bin.mjs", "mcp", "pair", "--integration", "integration-browser"],
    },
    serveCommand: {
      command: "/actual/runtime/node",
      args: ["/actual/ryco/bin.mjs", "mcp", "serve", "--integration", "integration-browser"],
    },
    configuration:
      '[mcp_servers.ryco]\ncommand = "/actual/runtime/node"\nargs = ["/actual/ryco/bin.mjs", "mcp", "serve"]',
  },
  topology: { available: true, reason: null },
};

describe("ExternalIntegrationsSettings", () => {
  beforeEach(() => {
    writePrimaryEnvironmentDescriptor({
      environmentId: EnvironmentId.make("environment-local"),
      label: "Browser test node",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: false,
        threadSettlement: false,
      },
    });
    vi.clearAllMocks();
    harness.listIntegrations.mockResolvedValue({
      integrations: [],
      topology: { available: true, reason: null },
    });
    harness.createIntegration.mockResolvedValue({ detail, pairingCode: "ABCD234567" });
  });

  it("explains approval and renders pairing data without a raw credential", async () => {
    render(<ExternalIntegrationsSettings />);
    await expect.element(page.getByText(/Every task request waits in Ryco/)).toBeVisible();
    await page.getByRole("button", { name: "New integration" }).click();
    await page.getByLabelText("Display name").fill("Browser test Codex");
    await page.getByText(/Pair manually with a one-time code/).click();
    await page.getByRole("button", { name: "Create and pair" }).click();

    await expect
      .element(page.getByTestId("external-pairing-code"))
      .toMatchTextContent("ABCD234567");
    await expect
      .element(page.getByTestId("external-mcp-configuration"))
      .toMatchTextContent("/actual/runtime/node");
    expect(document.body.textContent).not.toContain("rycoext_");
    expect(harness.createIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Browser test Codex",
        projectScope: { kind: "all" },
        expiresAt: null,
      }),
    );
  });

  it("pairs a supervised client on the host and generates a separate SSH server entry", async () => {
    harness.createIntegration.mockResolvedValue({
      detail: { ...detail, integration: { ...detail.integration, pairingState: "paired" } },
      pairingCode: null,
    });
    render(<ExternalIntegrationsSettings />);
    await page.getByRole("button", { name: "New integration" }).click();
    await expect
      .element(page.getByRole("button", { name: "Read only" }))
      .toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Read and request work" }).click();
    await page.getByRole("button", { name: "Create and pair" }).click();
    await expect.element(page.getByTestId("external-mcp-configuration")).toBeVisible();
    expect(harness.createIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        pairOnHost: true,
        capabilities: expect.arrayContaining([
          "external.threads.read",
          "external.workspaces.read",
          "external.worktrees.create",
          "external.settings.read",
        ]),
      }),
    );
    await expect.element(page.getByTestId("external-pairing-code")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Another machine via SSH" }).click();
    const host = page.getByLabelText(/SSH alias/);
    await host.fill("-oBad");
    await expect.element(page.getByTestId("external-mcp-configuration")).not.toBeInTheDocument();
    await host.fill("build");
    await expect
      .element(page.getByTestId("external-mcp-configuration"))
      .toMatchTextContent("mcp_servers.ryco-build");
  });

  it("fails closed in the UI when local topology cannot be proven", async () => {
    harness.listIntegrations.mockResolvedValue({
      integrations: [],
      topology: { available: false, reason: "Hub-connected runtime." },
    });
    render(<ExternalIntegrationsSettings />);
    await expect.element(page.getByText("Local pairing is unavailable")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "New integration" })).toBeDisabled();
    await expect
      .element(page.getByText(/Existing unexpired integrations may become usable again/))
      .toBeVisible();
  });

  it("pauses an open pairing form and keeps revocation available when topology changes", async () => {
    render(<ExternalIntegrationsSettings />);
    await page.getByRole("button", { name: "New integration" }).click();
    harness.listIntegrations.mockResolvedValue({
      integrations: [detail],
      topology: { available: false, reason: "Hub-connected runtime." },
    });
    await page.getByRole("button", { name: "Refresh integrations" }).click();
    await expect.element(page.getByRole("button", { name: "Create and pair" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Pair again" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Revoke" })).toBeEnabled();
    await expect.element(page.getByTestId("external-mcp-configuration")).not.toBeInTheDocument();
    expect(harness.createIntegration).not.toHaveBeenCalled();
  });
});
