// The Hub's Apps page: its states, one app's access, and the way out.
import "../../../index.css";

import {
  DEFAULT_HUB_APP_ACCESS,
  type HubAppConnection,
  type HubAppNode,
  type HubAppsOverview,
} from "@ryco/contracts/hub-apps";
import { RelayNodeId } from "@ryco/contracts/relay";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

// Rendered outside a `RouterProvider`: the toast host reads route params, and the page its
// navigation, which these cases do not reach.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useParams: () => undefined,
}));

vi.mock("../../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../env")>()),
  readRycoClientMode: () => "hosted-hub" as const,
  isHostedHubMode: () => true,
}));

import { hostedHubApi, HostedHubApiError } from "../../../hostedHub/api";
import { refreshHubApps, resetHubAppsForTests } from "../../../hostedHub/hubApps";
import { hostedHubController, useHostedHubStore } from "../../../hostedHub/state";
import { AnchoredToastProvider, ToastProvider } from "../../ui/toast";
import { resetHubEntrancesForTests } from "../shell/HubMotion";
import { HubAppsPage } from "./HubAppsPage";

const MCP_URL = "https://hub.example.com/mcp";

function device(letter: string, label: string, patch: Partial<HubAppNode> = {}): HubAppNode {
  return {
    nodeId: RelayNodeId.make(`node_${letter.repeat(22)}`),
    environmentId: `env_${letter.repeat(22)}`,
    label,
    role: "owner",
    status: "on",
    maxRuntimeMode: "full-access",
    approvals: "none",
    ...patch,
  };
}

const claude: HubAppConnection = {
  connectionId: `hac_${"c".repeat(22)}`,
  name: "Claude",
  kind: "oauth",
  client: { name: "Claude", identityHost: "claude.ai", host: "claude.ai", brand: "claude" },
  access: DEFAULT_HUB_APP_ACCESS,
  createdAt: Date.now() - 86_400_000,
  updatedAt: Date.now() - 86_400_000,
  lastUsedAt: Date.now() - 300_000,
  expiresAt: null,
};

const NODES = [device("a", "Studio"), device("b", "Workshop", { status: "off" })];

function overview(patch: Partial<HubAppsOverview> = {}): HubAppsOverview {
  return { protocolVersion: 1, mcpUrl: MCP_URL, connections: [claude], nodes: NODES, ...patch };
}

let mounted: Awaited<ReturnType<typeof render>> | null = null;

async function renderApps(): Promise<void> {
  mounted = await render(
    <ToastProvider>
      <AnchoredToastProvider>
        <HubAppsPage />
      </AnchoredToastProvider>
    </ToastProvider>,
  );
}

beforeEach(async () => {
  await page.viewport(1_280, 800);
  resetHubEntrancesForTests();
  hostedHubController.resetForTests();
  resetHubAppsForTests();
  useHostedHubStore.setState({
    accountStatus: "authenticated",
    account: {
      id: `acct_${"a".repeat(22)}`,
      displayName: "Ada",
      role: "owner",
      createdAt: 1,
      disabledAt: null,
    },
    directoryStatus: "ready",
    browserStatus: "current",
  });
  vi.spyOn(hostedHubApi, "getAccountProfile").mockResolvedValue(null);
  vi.spyOn(hostedHubApi, "listHubAppActivity").mockResolvedValue([]);
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  hostedHubController.resetForTests();
  resetHubAppsForTests();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the Apps page's states", () => {
  it("leads with how to connect while there is no app", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview({ connections: [] }));
    await renderApps();
    await expect.element(page.getByRole("tab", { name: /Claude/ }).first()).toBeVisible();
    await expect.element(page.getByText(MCP_URL).first()).toBeVisible();
    await expect.element(page.getByRole("heading", { name: /^Connected/ })).not.toBeInTheDocument();
    // Where it can work is part of setting one up.
    await expect.element(page.getByText("Workshop")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Turn on connected apps on Workshop" }))
      .toBeVisible();
  });

  it("says a Hub does not have the feature instead of calling it an error", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(null);
    await renderApps();
    await expect.element(page.getByText("This Hub doesn't support connected apps")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers another try when the Hub does not answer", async () => {
    const read = vi
      .spyOn(hostedHubApi, "getHubApps")
      .mockRejectedValue(new HostedHubApiError("unavailable", 503));
    await renderApps();
    await expect.element(page.getByText("Your apps could not be loaded")).toBeVisible();
    read.mockResolvedValue(overview());
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByRole("heading", { name: "Connected 1" })).toBeVisible();
  });

  it("offers Turn on only to a device's owner, and an update where Ryco is too old", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(
      overview({
        nodes: [
          device("b", "Shared box", { status: "off", role: "operator" }),
          device("d", "Old laptop", { status: "unsupported" }),
          device("e", "Away", { status: "offline", maxRuntimeMode: null, approvals: null }),
        ],
      }),
    );
    await renderApps();
    await expect.element(page.getByText("Its owner can turn them on.")).toBeVisible();
    await expect.element(page.getByText("Update Ryco on Old laptop")).toBeVisible();
    expect(page.getByRole("button", { name: /^Turn on/ }).elements()).toHaveLength(0);
  });

  it("explains Turn on before it does it", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    await renderApps();
    await page.getByRole("button", { name: "Turn on connected apps on Workshop" }).click();
    await expect.element(page.getByText("Let connected apps use Workshop?")).toBeVisible();
    await expect.element(page.getByText(/can read what passes/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect
      .element(page.getByText("Let connected apps use Workshop?"))
      .not.toBeInTheDocument();
  });
});

describe("whose account an app is", () => {
  const EMAIL = "sam.rivera@example.com";
  const labelled = { ...claude, account: { label: EMAIL, reference: null } };

  it("hides the label until it is asked for, and then says it", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview({ connections: [labelled] }));
    await renderApps();
    const show = page.getByRole("button", { name: "Show the account of Claude" });
    await expect.element(show).toBeVisible();
    expect(document.body.innerHTML).not.toContain(EMAIL);

    await show.click();
    // Its own button, not the row's: the app did not open.
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByText(EMAIL)).toBeVisible();
    await page.getByRole("button", { name: `${EMAIL}. Hide the account of Claude` }).click();
    await vi.waitFor(() => expect(document.body.innerHTML).not.toContain(EMAIL));
  });

  it("shows the code an assistant's own id has where nobody gave a label", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(
      overview({
        connections: [{ ...claude, account: { label: null, reference: "3F9A-01BC" } }],
      }),
    );
    await renderApps();
    await expect.element(page.getByText("Account ID 3F9A-01BC")).toBeVisible();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect.element(page.getByText(/It never says whose/)).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: /^Account/ })).toHaveValue("");
  });

  it("keeps a label hidden in the app's details, and changes or takes it away there", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview({ connections: [labelled] }));
    const update = vi.spyOn(hostedHubApi, "updateHubApp").mockResolvedValue(labelled);
    await renderApps();
    const open = page.getByRole("button", { name: "Claude", exact: true });
    await open.click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect.element(page.getByRole("button", { name: "Change the account" })).toBeVisible();
    expect(document.body.innerHTML).not.toContain(EMAIL);

    await page.getByRole("button", { name: "Change the account" }).click();
    const field = page.getByRole("textbox", { name: /^Account/ });
    await expect.element(field).toHaveFocus();
    await field.fill(" work ");
    await save.click();
    expect(update).toHaveBeenLastCalledWith(claude.connectionId, { accountLabel: "work" });

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await open.click();
    await page.getByRole("button", { name: "Change the account" }).click();
    await field.clear();
    await save.click();
    expect(update).toHaveBeenLastCalledWith(claude.connectionId, { accountLabel: null });
  });

  it("says and asks nothing on a Hub that does not keep one", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    const create = vi.spyOn(hostedHubApi, "createHubAppToken").mockResolvedValue({
      connection: { ...claude, kind: "token", client: null, name: "Script" },
      token: "token-value",
    });
    await renderApps();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect.element(page.getByRole("textbox", { name: "Name" })).toBeVisible();
    await expect
      .element(page.getByRole("dialog").getByText("Account", { exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Close" }).click();

    await page.getByRole("tab", { name: "Access token" }).click();
    await page.getByRole("button", { name: "Create access token" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Script");
    await expect.element(page.getByRole("textbox", { name: /^Account/ })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Create token" }).click();
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("accountLabel");
  });
});

describe("one connected app", () => {
  it("says when its sign-in has ended, on the row and in its details", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(
      overview({ connections: [{ ...claude, expiresAt: Date.now() - 86_400_000 }] }),
    );
    await renderApps();
    const row = page.getByRole("listitem").filter({ hasText: "claude.ai" });
    await expect.element(row).toMatchTextContent(/Needs a new sign-in/);
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect.element(page.getByText(/its sign-in ended/)).toBeVisible();
  });

  it("saves only what changed, once Save is pressed", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    const update = vi
      .spyOn(hostedHubApi, "updateHubApp")
      .mockImplementation(async (_id, change) => ({ ...claude, ...change }) as HubAppConnection);
    await renderApps();
    await page.getByRole("button", { name: /^Claude/ }).click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect.element(save).toBeDisabled();

    // Reading threads goes, and starting them with it: they are no use without.
    await page.getByRole("switch", { name: "Read threads" }).click();
    await expect.element(page.getByRole("switch", { name: "Run threads" })).not.toBeChecked();
    expect(update).not.toHaveBeenCalled();
    await save.click();
    expect(update).toHaveBeenCalledExactlyOnceWith(claude.connectionId, {
      access: { ...DEFAULT_HUB_APP_ACCESS, permissions: ["projects:read"] },
    });
    await expect.element(page.getByRole("heading", { name: "Devices" }).first()).toBeVisible();
  });

  it("opens from anywhere on its row, without its first load playing again", async () => {
    const read = vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    await renderApps();
    const row = page.getByRole("listitem").filter({ hasText: "claude.ai" });
    await expect.element(row).toBeVisible();
    await expect.poll(() => document.querySelectorAll(".hub-enter").length).toBe(0);
    read.mockResolvedValue(overview({ connections: [{ ...claude, name: "Claude at work" }] }));
    await refreshHubApps();
    await expect.element(page.getByRole("button", { name: "Claude at work" })).toBeVisible();
    expect(document.querySelectorAll(".hub-enter")).toHaveLength(0);

    // Beside the name, where the row's own button reaches too.
    await row.click({ position: { x: 300, y: 40 } });
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });

  it("does not save an access without any device", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    await renderApps();
    await page.getByRole("button", { name: /^Claude/ }).click();
    await page.getByText("Only the ones I pick").click();
    await page.getByRole("checkbox", { name: "Studio" }).click();
    await page.getByRole("checkbox", { name: "Workshop" }).click();
    await expect.element(page.getByText("Pick at least one device.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });

  it("disconnects only after the confirmation, and leaves the list", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview());
    const disconnect = vi.spyOn(hostedHubApi, "disconnectHubApp").mockResolvedValue(undefined);
    await renderApps();
    await page.getByRole("button", { name: /^Claude/ }).click();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await expect.element(page.getByRole("heading", { name: "Disconnect Claude?" })).toBeVisible();
    expect(disconnect).not.toHaveBeenCalled();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Disconnect", exact: true })
      .click();
    expect(disconnect).toHaveBeenCalledExactlyOnceWith(claude.connectionId);
    await expect.element(page.getByRole("heading", { name: /^Connected/ })).not.toBeInTheDocument();
  });

  it("shows a new access token once, where a stray Escape cannot lose it", async () => {
    vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(overview({ connections: [] }));
    vi.spyOn(hostedHubApi, "createHubAppToken").mockResolvedValue({
      connection: { ...claude, kind: "token", client: null, name: "Script" },
      token: "token-sensitive-browser-canary",
    });
    await renderApps();
    await page.getByRole("tab", { name: "Access token" }).click();
    await page.getByRole("button", { name: "Create access token" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Script");
    await page.getByRole("textbox", { name: /^Account/ }).fill("home server");
    await page.getByRole("button", { name: "Create token" }).click();
    expect(vi.mocked(hostedHubApi.createHubAppToken).mock.calls[0]?.[0].accountLabel).toBe(
      "home server",
    );
    const token = page.getByText("token-sensitive-browser-canary", { exact: true });
    await expect.element(token).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(token).toBeVisible();
    expect(JSON.stringify(localStorage)).not.toContain("token-sensitive-browser-canary");
    expect(location.href).not.toContain("token-sensitive-browser-canary");
    await page.getByRole("button", { name: "Done" }).click();
    await expect.element(token).not.toBeInTheDocument();
  });
});
