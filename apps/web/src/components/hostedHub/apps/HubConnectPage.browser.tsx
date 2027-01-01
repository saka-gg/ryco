// An app's sign-in: who asks, what it gets, and where the answer goes.
import "../../../index.css";

import {
  DEFAULT_HUB_APP_ACCESS,
  type HubAppAuthorization,
  type HubAppConnection,
  type HubAppClient,
  type HubAppNode,
} from "@ryco/contracts/hub-apps";
import { RelayNodeId } from "@ryco/contracts/relay";
import { page } from "vite-plus/test/browser";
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
import { resetHubAppsForTests } from "../../../hostedHub/hubApps";
import { resetHubRoutesForTests, takeHubSignInReturn } from "../../../hostedHub/hubRoutes";
import { hostedHubController, useHostedHubStore } from "../../../hostedHub/state";
import { syncDocumentPresentationTier } from "../../../lib/presentationTier";
import { resetHubEntrancesForTests } from "../shell/HubMotion";
import { HubConnectPage } from "./HubConnectPage";

const REQUEST_ID = `har_${"a".repeat(43)}`;
const RETURN_URL = "https://claude.ai/api/mcp/auth_callback?code=code-canary&state=1";

const node: HubAppNode = {
  nodeId: RelayNodeId.make(`node_${"a".repeat(22)}`),
  environmentId: `env_${"a".repeat(22)}`,
  label: "Studio",
  role: "owner",
  status: "on",
  maxRuntimeMode: "full-access",
  approvals: "none",
};
const claude: HubAppClient = {
  name: "Claude",
  identityHost: "claude.ai",
  host: "claude.ai",
  brand: "claude",
};

function authorization(patch: Partial<HubAppAuthorization> = {}): HubAppAuthorization {
  return {
    authorizationId: REQUEST_ID,
    client: claude,
    requestedPermissions: [],
    expiresAt: Date.now() + 600_000,
    existing: null,
    nodes: [node],
    ...patch,
  };
}

/** The app's connection when it signs in again, from a Hub without account labels. */
const connection: HubAppConnection = {
  connectionId: `hac_${"c".repeat(22)}`,
  name: "Claude",
  kind: "oauth",
  client: { name: "Claude", identityHost: "claude.ai", host: "claude.ai", brand: "claude" },
  access: DEFAULT_HUB_APP_ACCESS,
  createdAt: Date.now() - 86_400_000,
  updatedAt: Date.now() - 86_400_000,
  lastUsedAt: null,
  expiresAt: null,
};

syncDocumentPresentationTier();

let mounted: Awaited<ReturnType<typeof render>> | null = null;
const navigate = vi.fn<(redirectUrl: string) => void>();

async function renderConnect(address = `/connect?request=${REQUEST_ID}`): Promise<void> {
  window.history.replaceState(null, "", address);
  mounted = await render(<HubConnectPage navigate={navigate} />);
}

beforeEach(async () => {
  await page.viewport(1_280, 900);
  hostedHubController.resetForTests();
  resetHubAppsForTests();
  navigate.mockReset();
  useHostedHubStore.setState({
    accountStatus: "authenticated",
    account: {
      id: `acct_${"a".repeat(22)}`,
      displayName: "Ada",
      role: "owner",
      createdAt: 1,
      disabledAt: null,
    },
    browserStatus: "current",
  });
  vi.spyOn(hostedHubApi, "getAccountProfile").mockResolvedValue(null);
  vi.spyOn(hostedHubApi, "getHubApps").mockRejectedValue(new HostedHubApiError("unavailable", 503));
  vi.spyOn(hostedHubApi, "getHubAppAuthorization").mockResolvedValue(authorization());
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  hostedHubController.resetForTests();
  resetHubAppsForTests();
  resetHubRoutesForTests();
  resetHubEntrancesForTests();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("an app's sign-in", () => {
  it("says who asks and what it gets, and takes one press", async () => {
    const approve = vi
      .spyOn(hostedHubApi, "approveHubAppAuthorization")
      .mockResolvedValue(RETURN_URL);
    await renderConnect();
    const heading = page.getByRole("heading", { name: "Connect Claude to your Ryco?" });
    await expect.element(heading).toHaveFocus();
    await expect.element(page.getByText("Verified as claude.ai")).toBeVisible();
    await expect
      .element(page.getByText("Start threads and send messages without asking you first"))
      .toBeVisible();
    await expect.element(page.getByText(/This Hub and Claude can read/)).toBeVisible();

    await page.getByRole("button", { name: "Connect", exact: true }).click();
    expect(approve).toHaveBeenCalledExactlyOnceWith(REQUEST_ID, {
      name: "Claude",
      access: DEFAULT_HUB_APP_ACCESS,
    });
    await expect.element(page.getByRole("heading", { name: "Claude is connected" })).toBeVisible();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(RETURN_URL));
    // The code is the app's: it is passed on, never shown or kept.
    expect(document.body.textContent).not.toContain("code-canary");
    expect(JSON.stringify(localStorage)).not.toContain("code-canary");
  });

  it("answers in place: what was granted stays, and the way on is where Connect was", async () => {
    vi.spyOn(hostedHubApi, "approveHubAppAuthorization").mockResolvedValue(RETURN_URL);
    await renderConnect();
    const connect = page.getByRole("button", { name: "Connect", exact: true });
    await expect.poll(() => document.querySelectorAll(".hub-enter").length).toBe(0);
    const pressed = connect.element().getBoundingClientRect();
    const card = document.querySelector("main section")!.getBoundingClientRect();
    await connect.click();
    const back = page.getByRole("button", { name: "Back to Claude" });
    await expect.element(back).toBeVisible();
    await expect.poll(() => document.querySelectorAll(".hub-answer").length).toBeGreaterThan(0);
    await vi.waitFor(() => {
      for (const block of document.querySelectorAll(".hub-answer")) {
        for (const animation of block.getAnimations()) {
          expect(animation.playState).toBe("finished");
        }
      }
    });
    const after = back.element().getBoundingClientRect();
    expect(Math.abs(after.top - pressed.top)).toBeLessThan(2);
    expect(Math.abs(after.left - pressed.left)).toBeLessThan(2);
    expect(document.querySelector("main section")!.getBoundingClientRect().height).toBeCloseTo(
      card.height,
      0,
    );
    await expect.element(page.getByText(/This Hub and Claude can read/)).toBeVisible();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  });

  it("asks whose account it is, and sends it only when it is given", async () => {
    const approve = vi
      .spyOn(hostedHubApi, "approveHubAppAuthorization")
      .mockResolvedValue(RETURN_URL);
    await renderConnect();
    await expect
      .element(page.getByText("Claude doesn't tell Ryco whose account it is. Only you see this."))
      .toBeVisible();
    await page.getByRole("textbox", { name: /^Claude account/ }).fill("sam@example.com");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    expect(approve.mock.calls[0]?.[1].accountLabel).toBe("sam@example.com");
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  });

  it("keeps the account an app already has, hidden, unless it is changed", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({
        existing: { ...connection, account: { label: "sam@example.com", reference: null } },
      }),
    );
    const approve = vi
      .spyOn(hostedHubApi, "approveHubAppAuthorization")
      .mockResolvedValue(RETURN_URL);
    await renderConnect();
    await expect
      .element(page.getByRole("button", { name: "Show the account of Claude" }))
      .toBeVisible();
    expect(document.body.innerHTML).not.toContain("sam@example.com");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    expect(approve.mock.calls[0]?.[1]).not.toHaveProperty("accountLabel");
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  });

  it("does not ask on a Hub that keeps no account", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({ existing: connection }),
    );
    await renderConnect();
    await expect.element(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: /account/i })).not.toBeInTheDocument();
  });

  it("sends the access as it was changed", async () => {
    const approve = vi
      .spyOn(hostedHubApi, "approveHubAppAuthorization")
      .mockResolvedValue(RETURN_URL);
    await renderConnect();
    await page.getByRole("button", { name: "Change what it may do" }).click();
    await page.getByRole("switch", { name: "Read code changes" }).click();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    expect(approve.mock.calls[0]?.[1].access.permissions).toEqual([
      "projects:read",
      "threads:read",
      "threads:write",
    ]);
  });

  it("offers a permission that came later only where the Hub gives it, and says what it does", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({ laterPermissions: ["queue:write", "not:yet"] }),
    );
    const approve = vi
      .spyOn(hostedHubApi, "approveHubAppAuthorization")
      .mockResolvedValue(RETURN_URL);
    await renderConnect();
    await page.getByRole("button", { name: "Change what it may do" }).click();
    const sentence = page.getByText(
      "Remove any message that waits in a thread's queue, yours included",
    );
    await expect.element(sentence).not.toBeInTheDocument();
    const remove = page.getByRole("switch", { name: "Remove your queued messages" });
    await expect.element(remove).not.toBeChecked();
    await remove.click();
    await expect.element(sentence).toBeVisible();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce());
    expect(approve.mock.calls[0]?.[1].access.morePermissions).toEqual(["queue:write"]);
  });

  it("tells the app when the person cancels", async () => {
    const approve = vi.spyOn(hostedHubApi, "approveHubAppAuthorization");
    const deny = vi.spyOn(hostedHubApi, "denyHubAppAuthorization").mockResolvedValue(RETURN_URL);
    await renderConnect();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(deny).toHaveBeenCalledExactlyOnceWith(REQUEST_ID);
    expect(approve).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(RETURN_URL));
  });

  it("opens nothing but a web page or Cursor, whatever the Hub answers", async () => {
    vi.spyOn(hostedHubApi, "approveHubAppAuthorization").mockResolvedValue(
      "javascript:document.title='taken'",
    );
    await renderConnect();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect.element(page.getByText(/did not open the address/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Back to/ })).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("warns where nothing but the app itself says who it is", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({
        client: { name: "Claude", identityHost: null, host: "tools.example.net", brand: null },
      }),
    );
    await renderConnect();
    await expect.element(page.getByRole("note")).toMatchTextContent(/can't verify this app's name/);
    await expect.element(page.getByText(/^Verified as/)).not.toBeInTheDocument();
    await expect.element(page.getByText("Returns to tools.example.net")).toBeVisible();
  });

  it("names Cursor's app rather than its address scheme", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({
        client: {
          name: "Cursor",
          identityHost: null,
          host: "anysphere.cursor-mcp",
          brand: "cursor",
        },
      }),
    );
    await renderConnect();
    await expect
      .element(page.getByText("Returns to the Cursor app on this computer"))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("anysphere");
  });

  it("offers to turn a device on where none takes apps yet, and connects without one too", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(
      authorization({ nodes: [{ ...node, status: "off" }] }),
    );
    await renderConnect();
    await expect.element(page.getByText("No device takes apps yet")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Turn on connected apps on Studio" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  });

  it("says a request is over, for one that ended and for an address without one", async () => {
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockResolvedValue(null);
    await renderConnect();
    const ended = page.getByRole("heading", { name: "This sign-in request has ended" });
    await expect.element(ended).toBeVisible();
    await mounted?.unmount();
    vi.mocked(hostedHubApi.getHubAppAuthorization).mockClear();
    await renderConnect("/connect?request=har_nonsense");
    await expect.element(ended).toBeVisible();
    expect(hostedHubApi.getHubAppAuthorization).not.toHaveBeenCalled();
  });

  it("keeps the request when a person signs in as someone else", async () => {
    vi.spyOn(hostedHubController, "signOut").mockResolvedValue();
    await renderConnect();
    await page.getByRole("button", { name: "Not you?" }).click();
    await vi.waitFor(() => expect(hostedHubController.signOut).toHaveBeenCalledOnce());
    expect(takeHubSignInReturn()).toBe(`/connect?request=${REQUEST_ID}`);
  });

  it("fits a phone, with both answers large enough to press", async () => {
    await page.viewport(390, 844);
    await renderConnect();
    const connect = page.getByRole("button", { name: "Connect", exact: true });
    await expect.element(connect).toBeVisible();
    await vi.waitFor(() =>
      expect(document.documentElement.getAttribute("data-tier")).toBe("phone"),
    );
    for (const name of ["Connect", "Cancel"]) {
      const box = page.getByRole("button", { name, exact: true }).element().getBoundingClientRect();
      expect(box.height, name).toBeGreaterThanOrEqual(44);
      expect(box.right, name).toBeLessThanOrEqual(window.innerWidth);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  });
});
