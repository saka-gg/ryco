import "../../index.css";

import { EnvironmentId } from "@ryco/contracts";
import { PasswordLoginStartResponse } from "@ryco/contracts/hosted-identity";
import { createMemoryHistory } from "@tanstack/react-router";
import { Schema } from "effect";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { StrictMode, type ReactNode } from "react";

const navigate = vi.fn(async () => undefined);
const hubHistory = createMemoryHistory({ initialEntries: ["/"] });
// These suites render the hosted root outside a `RouterProvider`. The toast
// host the entry surfaces now mount reads route params to scope thread-scoped
// toasts, which is neither what these suites exercise nor reachable here, so
// the read is stubbed alongside the navigation that was already stubbed.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
  useLocation: ({ select }: { readonly select: (location: { pathname: string }) => unknown }) =>
    select(hubHistory.location),
  useParams: () => undefined,
  useRouter: () => ({ state: { matches: [] }, history: hubHistory, navigate }),
  // The workspace's page: home at `/`, which is what most of these cases open.
  Outlet: () => <RoutePage />,
  Link: ({ children }: { readonly children?: ReactNode }) => <a href="/">{children}</a>,
}));

// Hosted mode, which no browser test gets by default: there is no `.env` in
// this harness, so `isHostedHubMode()` answers false and every hosted gate runs
// as the standard client. See `HostedNodeDirectory.browser.tsx` for the full
// note.
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  readRycoClientMode: () => "hosted-hub" as const,
  isHostedHubMode: () => true,
}));

// A marker in place of thread alerts, whose mounting is the subject of one case.
vi.mock("../../notifications/ThreadAlertsBootstrap", () => ({
  ThreadAlertsBootstrap: () => <div data-testid="thread-alerts" />,
}));

import {
  getHostedEnvironmentSessions,
  hostedHubController,
  useHostedAccountStore,
  useHostedHubStore,
} from "../../hostedHub/state";
import {
  getHubPathname,
  navigateHub,
  navigateHubPathname,
  resetHubRoutesForTests,
} from "../../hostedHub/hubRoutes";
import { hostedHubApi, HostedHubApiError } from "../../hostedHub/api";
import { useAccountProfileStore } from "../../hostedHub/accountIdentity";
import type { HostedHubNode } from "../../hostedHub/types";
import { selectEnvironmentState, useStore } from "../../store";
import { HostedHubRoot } from "./HostedHubRoot";
import { WorkspaceHome } from "./home/WorkspaceHome";
import { resetHubHomeForTests } from "./home/hubHomeStore";
import { resetHubAppsForTests } from "../../hostedHub/hubApps";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { HostedThreadConnectionBadge } from "./HostedConnectionControls";
import { preloadHostedRootAppShell } from "./hostedRootAppShell";
import { hostedRelayTrustDisclosure } from "./HostedRelayTrustNotice.logic";
import {
  applyWebE2eeVerificationCode,
  RETIRED_HOSTED_RELAY_TRUST_SENTENCE,
} from "../../../test/hostedConnectionVocabulary";
import { getPresentationTier } from "../../lib/presentationTier";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { SidebarProvider } from "../ui/sidebar";
import { resetWebE2eeSession } from "../../hostedHub/e2eeSession";
import {
  installHostedNodeHistory,
  resetHostedNodeRoutesForTests,
} from "../../hostedHub/nodeRoutes";

const account = {
  id: "acct_aaaaaaaaaaaaaaaaaaaaaa",
  displayName: "Ada",
  role: "owner" as const,
  createdAt: 1,
  disabledAt: null,
};
const session = {
  id: "sess_aaaaaaaaaaaaaaaaaaaaaa",
  accountId: account.id,
  createdAt: 1,
  expiresAt: 2,
  lastSeenAt: 1,
  revokedAt: null,
  revocationReasonCode: null,
};
/** A well-formed §13.5 rendering (`E2EE_WEB_SAS_CHARS`: 8 Crockford, 4-4). */
const BADGE_WEB_SAS = "5TCV-8M2N";
const activeSpace = {
  id: "space_aaaaaaaaaaaaaaaaaaaaaa",
  kind: "personal" as const,
  displayName: "Ada's space",
  role: "owner" as const,
};
const publicIdentity = {
  account: { ...account, username: "ada" },
  session: { ...session, activeSpaceId: activeSpace.id },
  activeSpace,
  spaces: [activeSpace],
  csrfToken: "csrf-sensitive-browser-canary",
} as never;

function node(id: string, online: boolean, role: "viewer" | "operator" | "owner"): HostedHubNode {
  return {
    id,
    environmentId: EnvironmentId.make(`env_${id.slice(5).padEnd(22, "a").slice(0, 22)}`),
    label: online ? "Studio online" : "Travel offline",
    platformOs: "linux",
    platformArch: "x64",
    clientVersion: "0.9.0",
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    revokedAt: null,
    revocationReasonCode: null,
    grant: { id: `grant_${id.slice(5)}`, role },
    effectiveRole: role,
    presence: { online, lastHeartbeatAt: online ? 1 : null },
  };
}

/** What the router's outlet renders for the address, as far as these cases go. */
function RoutePage() {
  const phone = usePresentationTier() === "phone";
  return !phone && getHubPathname() === "/" ? <WorkspaceHome /> : null;
}

let mounted: Awaited<ReturnType<typeof render>> | null = null;

/**
 * The environment's own session, as its connection reports it: requested and,
 * unless `transportStatus` says otherwise, online. The shared session fields
 * show the selected environment's record, so a case seeds the record rather
 * than those fields.
 */
function seedSession(
  target: HostedHubNode,
  options: { readonly established?: boolean } = {},
): { readonly generation: number } {
  const sessions = getHostedEnvironmentSessions();
  const { generation } = sessions.ensureRecord(target);
  sessions.markConnectRequested(target.environmentId, generation);
  sessions.transportStatus(target.environmentId, generation, "online");
  if (options.established) sessions.markSessionReady(target.environmentId, generation);
  return { generation };
}

// The boot gate preloads the workspace shell before the hosted root renders an
// authenticated account; do the same, so a case asserting the workspace sees it
// on the root's first pass rather than racing a cold chunk load.
beforeAll(async () => {
  await preloadHostedRootAppShell();
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  hostedHubController.resetForTests();
  getHostedEnvironmentSessions().clear();
  resetHostedNodeRoutesForTests();
  resetHubRoutesForTests();
  // The §13 projection is module scope, so a channel left standing by another
  // case would render this one's disclosure at the wrong claim.
  resetWebE2eeSession();
  navigate.mockClear();
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
  navigateHub({ kind: "nodes" }, { replace: true });
  vi.spyOn(hostedHubApi, "getPublicSignupConfiguration").mockResolvedValue({
    status: "disabled",
  });
  vi.spyOn(hostedHubApi, "getPendingExternalIdentity").mockResolvedValue({ status: "none" });
  vi.spyOn(hostedHubController, "refreshExternalIdentityConfiguration").mockResolvedValue();
  // The account chrome reads the profile; by default this Hub predates it, so
  // the account is named by its display name. Sessions likewise.
  useAccountProfileStore.setState(useAccountProfileStore.getInitialState(), true);
  vi.spyOn(hostedHubApi, "getAccountProfile").mockResolvedValue(null);
  vi.spyOn(hostedHubApi, "listAccountSessions").mockResolvedValue(null);
  vi.spyOn(hostedHubApi, "getHubApps").mockResolvedValue(null);
  resetHubAppsForTests();
  resetHubHomeForTests();
});

afterEach(async () => {
  await mounted?.unmount();
  await page.viewport(1_280, 720);
  mounted = null;
  hostedHubController.resetForTests();
  getHostedEnvironmentSessions().clear();
  resetHostedNodeRoutesForTests();
  resetHubRoutesForTests();
  resetWebE2eeSession();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/**
 * The nearest ancestor a person could actually scroll. `overflow: hidden`
 * boxes still respond to programmatic scrolling, so they do not count.
 */
function userScrollableAncestor(element: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = element.parentElement;
  while (current) {
    const { overflowY } = getComputedStyle(current);
    if (overflowY === "auto" || overflowY === "scroll") return current;
    current = current.parentElement;
  }
  return null;
}

/** A verified password-reset attempt, as the Hub answers a valid link. */
function verifiedPasswordReset(input: { readonly requiresTotp: boolean }) {
  return {
    status: "verified",
    attemptId: "reset_aaaaaaaaaaaaaaaaaaaaaa",
    attemptSecret: "D".repeat(43),
    requiresTotp: input.requiresTotp,
    issuedAt: 1,
    expiresAt: 2,
  } as never;
}

describe("HostedHubRoot accessibility and responsive flows", () => {
  it("opens home and discovers uncached device lists without replacing the workspace", async () => {
    await page.viewport(1_280, 720);
    navigateHubPathname("/", { replace: true });
    installHostedNodeHistory(window);
    const selectable = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [selectable],
    });
    // Discovery connects the device through the lifecycle owner; it never
    // selects it.
    const acquire = vi
      .spyOn(hostedHubController, "acquireEnvironment")
      .mockImplementation(async () => {
        const sessions = getHostedEnvironmentSessions();
        const { generation } = sessions.ensureRecord(selectable);
        sessions.markConnectRequested(selectable.environmentId, generation);
        return "connecting";
      });
    const selectNode = vi.spyOn(hostedHubController, "selectNode");

    mounted = await render(<HostedHubRoot />);

    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sidebar-wrapper"]')).not.toBeNull();
    });
    // Home is the workspace's own page: its devices beside the thread list.
    await expect.element(page.getByRole("heading", { name: "Your device" })).toBeVisible();
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledWith(selectable.id));
    expect(selectNode).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/");
    await expect
      .element(page.getByRole("heading", { name: /Connecting to/ }))
      .not.toBeInTheDocument();
  });

  it("shows GitHub sign-in only when the provider policy advertises it", async () => {
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("button", { name: "Continue with GitHub" }))
      .not.toBeInTheDocument();
    await mounted.unmount();

    useHostedAccountStore.setState({
      externalIdentityConfiguration: {
        version: 1,
        providers: [{ provider: "github", login: true, signup: true, link: true }],
      },
      externalIdentityConfigurationStatus: "ready",
    });
    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  });

  it("shows the brand panel beside the gateway only on wide screens", async () => {
    const headline = /Your coding agents, on every machine you work on/;
    try {
      await page.viewport(1_440, 900);
      mounted = await render(<HostedHubRoot />);
      await expect.element(page.getByText(headline)).toBeVisible();
      // The panel is not the gateway's `section`: the phone suites resolve the
      // content column as `main section`, and that must stay the form panel.
      const panel = document.querySelector<HTMLElement>("main aside");
      expect(panel?.textContent).toMatch(headline);
      expect(document.querySelector("main section")?.contains(panel!)).toBe(false);
      // The illustration is not announced as a list of the visitor's machines.
      const illustration = [...panel!.querySelectorAll<HTMLElement>('[aria-hidden="true"]')].find(
        (element) => element.textContent?.includes("Workstation"),
      );
      expect(illustration, "the node illustration is hidden from assistive tech").toBeDefined();
      await mounted.unmount();

      await page.viewport(900, 860);
      mounted = await render(<HostedHubRoot />);
      await expect
        .element(page.getByRole("heading", { name: "Connect to your Ryco nodes" }))
        .toBeVisible();
      await expect.element(page.getByText(headline)).not.toBeVisible();
    } finally {
      await page.viewport(1_280, 720);
    }
  });

  it("moves invitation redemption onto the create-account page when signup is open", async () => {
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue({
      status: "enabled",
      antiBot: { provider: "bypass" },
    });
    mounted = await render(<HostedHubRoot />);

    // With open signup the landing offers one newcomer path, not two.
    const createAccount = page.getByRole("button", { name: "Create account" });
    await expect.element(createAccount).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Redeem invitation" }))
      .not.toBeInTheDocument();

    // An invitation holder still has a way in, on the page they would open.
    await createAccount.click();
    await expect.element(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await page.getByRole("button", { name: "Redeem invitation" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Redeem your invitation" }))
      .toBeVisible();
    expect(window.location.pathname).toBe("/invitation");
  });

  it("renders the typed Hub failure title and actionable bounded message", async () => {
    useHostedHubStore.setState({
      accountStatus: "unavailable",
      errorMessage: null,
      errorReason: "request-timeout",
    });

    mounted = await render(<HostedHubRoot />);

    await expect.element(page.getByText("Hub did not respond", { exact: true })).toBeVisible();
    await expect
      .element(
        page.getByText("The Hub did not respond in time. Check your connection and try again."),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Retry Hub" })).toBeVisible();
  });

  it("returns GitHub authentication to account completion", async () => {
    window.history.replaceState(null, "", "/sign-in");
    useHostedAccountStore.setState({
      externalIdentityConfiguration: {
        version: 1,
        providers: [{ provider: "github", login: true, signup: true, link: true }],
      },
      externalIdentityConfigurationStatus: "ready",
    });
    const start = vi
      .spyOn(hostedHubApi, "startExternalIdentityAuthorization")
      .mockRejectedValue(new HostedHubApiError("external_identity_unavailable", 503));

    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();

    await vi.waitFor(() => {
      expect(start).toHaveBeenCalledWith({
        provider: "github",
        intent: "authenticate",
        returnTo: "/sign-up",
      });
    });
  });

  it("replaces GitHub account completion with the signed-in home after linked login", async () => {
    window.history.replaceState(null, "", "/sign-up");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [],
    });

    mounted = await render(<HostedHubRoot />);

    await vi.waitFor(() => {
      expect(window.location.pathname).toBe("/");
    });
    // Home for an account with no machine is the page that adds the first one,
    // not an empty workspace.
    await expect
      .element(page.getByRole("heading", { name: "Add your first device" }))
      .toBeVisible();
    expect(document.querySelector('[data-slot="sidebar-wrapper"]')).toBeNull();
  });

  it("opens the unified workspace at home once the account has a machine", async () => {
    window.history.replaceState(null, "", "/sign-up");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator")],
    });

    mounted = await render(<HostedHubRoot />);

    await vi.waitFor(() => {
      expect(window.location.pathname).toBe("/");
      expect(document.querySelector('[data-slot="sidebar-wrapper"]')).not.toBeNull();
    });
  });

  it("confirms a GitHub-backed signup before creating the Ryco account", async () => {
    window.history.replaceState(null, "", "/sign-up");
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue({
      status: "enabled",
      antiBot: { provider: "bypass" },
    });
    vi.mocked(hostedHubApi.getPendingExternalIdentity).mockResolvedValue({
      status: "signup",
      provider: "github",
      suggestedUsername: "octocat",
      displayName: "The Octocat",
      expiresAt: 2,
    } as never);
    const finish = vi.spyOn(hostedHubApi, "finishExternalIdentitySignup").mockResolvedValue({
      status: "complete",
      identity: publicIdentity,
      recoveryCodes: ["recovery-one", "recovery-two"],
    });
    const adopt = vi.spyOn(hostedHubController, "adoptPublicBrowserIdentity").mockResolvedValue();

    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByText("GitHub verified")).toBeVisible();
    await expect.element(page.getByLabelText("Username")).toHaveValue("octocat");
    await page.getByLabelText("Username").fill("octo_ryco");
    await page.getByRole("button", { name: "Create account with GitHub" }).click();

    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "github",
        username: "octo_ryco",
        antiBotAssertion: "development",
        idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      }),
    );
    expect(adopt).toHaveBeenCalledWith(publicIdentity, ["recovery-one", "recovery-two"]);
  });

  it("contains hosted admission and node selection at 320 CSS pixels", async () => {
    await page.viewport(320, 568);
    await vi.waitFor(() => expect(getPresentationTier()).toBe("phone"));
    try {
      mounted = await render(<HostedHubRoot />);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      await mounted.unmount();

      const selected = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
      useHostedHubStore.setState({
        accountStatus: "authenticated",
        account,
        session,
        directoryStatus: "ready",
        nodes: [selected],
      });
      mounted = await render(<HostedHubRoot />);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      const selectButton = page.getByRole("button", { name: /^Studio online/ });
      await expect.element(selectButton).toBeVisible();
      const box = selectButton.element().getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(window.innerWidth);
      expect(box.height).toBeGreaterThanOrEqual(44);
    } finally {
      await page.viewport(1_280, 720);
    }
  });

  it("keeps the primary hosted entry action reachable by scrolling at 320x568", async () => {
    // Regression: the hosted entry surface used to be a `min-h-dvh` centred
    // card inside a non-scrolling root, so at the narrowest supported phone
    // the primary action fell below the fold with no way to reach it.
    await page.viewport(320, 568);
    try {
      useHostedHubStore.setState({ bootstrapAvailable: true });
      mounted = await render(<HostedHubRoot />);

      const signIn = page.getByRole("button", { name: "Sign in with passkey" });
      await expect.element(signIn).toBeVisible();
      const button = signIn.element() as HTMLElement;

      // The content is taller than the viewport here, so reachability depends
      // on a *user*-scrollable ancestor. `overflow: hidden` would still answer
      // `scrollIntoView`, which is why the ancestor's computed overflow is
      // asserted rather than the scroll result alone.
      const scroller = userScrollableAncestor(button);
      expect(scroller, "the hosted entry surface must be user-scrollable").not.toBeNull();
      expect(scroller!.scrollHeight).toBeGreaterThan(scroller!.clientHeight);

      scroller!.scrollTop = scroller!.scrollHeight;
      await vi.waitFor(() => {
        const rect = button.getBoundingClientRect();
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
      });

      // Reaching it never costs horizontal overflow.
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      expect(scroller!.scrollWidth).toBeLessThanOrEqual(scroller!.clientWidth);
    } finally {
      await page.viewport(1_280, 720);
    }
  });

  it("keeps sign-in and node-selection screen-reader traversal named with status regions", async () => {
    await page.viewport(390, 844);
    const accessibleName = (control: HTMLElement): string => {
      const ariaLabel = control.getAttribute("aria-label")?.trim();
      if (ariaLabel) return ariaLabel;
      const labelledBy = control.getAttribute("aria-labelledby");
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim();
        if (text) return text;
      }
      const content = control.textContent?.trim();
      if (content) return content;
      return control.getAttribute("title")?.trim() ?? "";
    };
    const unnamedVisibleControls = () =>
      [...document.querySelectorAll<HTMLElement>('button, [role="button"]')]
        .filter((control) => control.checkVisibility?.() ?? true)
        .filter((control) => accessibleName(control) === "")
        .map((control) => control.outerHTML.slice(0, 160));

    try {
      // Sign-in: every visible control is named, and the passkey ceremony has
      // a polite in-progress announcement region.
      useHostedHubStore.setState({ bootstrapAvailable: true });
      mounted = await render(<HostedHubRoot />);
      await expect
        .element(page.getByRole("button", { name: "Sign in with passkey" }))
        .toBeVisible();
      expect(unnamedVisibleControls()).toEqual([]);
      const signInLiveRegion = document.querySelector<HTMLElement>('[aria-live="polite"]');
      expect(signInLiveRegion).not.toBeNull();
      useHostedHubStore.setState({ accountStatus: "authenticating" });
      await vi.waitFor(() => {
        expect(signInLiveRegion!.textContent).toContain("Passkey authentication is in progress");
      });
      await mounted.unmount();
      mounted = null;
      hostedHubController.resetForTests();
      resetHubRoutesForTests();
      navigateHub({ kind: "nodes" }, { replace: true });

      // Node selection: rows and controls are named, presence reads as text
      // (never color alone), and stale directory data announces as a status.
      useHostedHubStore.setState({
        accountStatus: "authenticated",
        account,
        session,
        directoryStatus: "ready",
        browserStatus: "current",
        nodes: [
          node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator"),
          node("node_bbbbbbbbbbbbbbbbbbbbbb", false, "viewer"),
        ],
      });
      mounted = await render(<HostedHubRoot />);
      const onlineRow = page.getByRole("button", { name: /^Studio online/ });
      await expect.element(onlineRow).toBeVisible();
      expect(unnamedVisibleControls()).toEqual([]);
      expect(onlineRow.element().textContent).toContain("Online");
      const offlineRow = page.getByRole("button", { name: /^Travel offline/ });
      expect(offlineRow.element().textContent).toContain("Offline");

      useHostedHubStore.setState({ directoryStatus: "stale" });
      await vi.waitFor(() => {
        const status = [...document.querySelectorAll<HTMLElement>('[role="status"]')].find(
          (region) => region.textContent?.includes("Directory data is stale"),
        );
        expect(status).not.toBeUndefined();
      });
    } finally {
      await page.viewport(1_280, 720);
    }
  });

  it("provides keyboard-labelled authentication and registration controls with focus management", async () => {
    useHostedHubStore.setState({ bootstrapAvailable: true });
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: "Connect to your Ryco nodes" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible();
    // Sign-in precedes any node channel, so the gateway carries no relay-trust
    // notice of its own; the signed-in surfaces that sit beside node traffic
    // (directory, connection controls, node security) state the claim. The
    // retired sentence must not reappear here either.
    expect(document.querySelector("[data-hosted-relay-trust-notice]")).toBeNull();
    expect(document.body.textContent).not.toContain(RETIRED_HOSTED_RELAY_TRUST_SENTENCE);

    await page.getByRole("button", { name: "Redeem invitation" }).click();
    await expect.element(page.getByLabelText("Invitation code")).toBeVisible();
    await expect
      .element(page.getByLabelText("Invitation code"))
      .toHaveAttribute("type", "password");
    await expect.element(page.getByLabelText("Username")).toBeVisible();
    await expect.element(page.getByLabelText(/Passkey label/)).toBeVisible();
    await expect.element(page.getByLabelText("Invitation code")).toHaveFocus();

    await page.getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Set up first owner" }).click();
    await expect.element(page.getByLabelText("Bootstrap credential")).toBeVisible();
    await expect
      .element(page.getByLabelText("Bootstrap credential"))
      .toHaveAttribute("type", "password");
    await expect.element(page.getByLabelText("Bootstrap credential")).toHaveFocus();
  });

  it("submits first-owner bootstrap without retaining its credential in the form", async () => {
    const bootstrapOwner = vi.spyOn(hostedHubController, "bootstrapOwner").mockResolvedValue();
    useHostedHubStore.setState({ bootstrapAvailable: true });
    mounted = await render(<HostedHubRoot />);

    await page.getByRole("button", { name: "Set up first owner" }).click();
    await page.getByLabelText("Bootstrap credential").fill("bootstrap-sensitive-browser-canary");
    // Typed the way a person might; the field keeps only what a username holds.
    await page.getByLabelText("Username").fill("Ada.L");
    await expect.element(page.getByLabelText("Username")).toHaveValue("adal");
    await page.getByLabelText(/Passkey label/).fill("Primary");
    await page.getByRole("button", { name: "Create owner and passkey" }).click();

    // The username names the account; a Hub that predates usernames still
    // receives it as the display name.
    expect(bootstrapOwner).toHaveBeenCalledWith({
      credential: "bootstrap-sensitive-browser-canary",
      username: "adal",
      displayName: "adal",
      passkeyLabel: "Primary",
    });
    await expect.element(page.getByLabelText("Bootstrap credential")).toHaveValue("");
    expect(JSON.stringify(localStorage)).not.toContain("bootstrap-sensitive-browser-canary");
    expect(JSON.stringify(sessionStorage)).not.toContain("bootstrap-sensitive-browser-canary");
    expect(location.href).not.toContain("bootstrap-sensitive-browser-canary");
  });

  it("offers every browser fallback sign-in without retaining submitted credentials", async () => {
    await page.viewport(1_280, 577);
    const passwordStart = vi.spyOn(hostedHubApi, "startPasswordLogin").mockResolvedValue({
      status: "factor_required",
      attemptId: "login_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "A".repeat(43),
      factor: "email_code",
      issuedAt: 1,
      expiresAt: 2,
    } as never);
    const passwordFinish = vi
      .spyOn(hostedHubApi, "finishPasswordLogin")
      .mockResolvedValue(publicIdentity);
    const adopt = vi.spyOn(hostedHubController, "adoptPublicBrowserIdentity").mockResolvedValue();
    const recoverySignIn = vi
      .spyOn(hostedHubController, "signInWithRecoveryCode")
      .mockResolvedValue();
    mounted = await render(<HostedHubRoot />);

    await page.getByRole("button", { name: "Other ways to sign in" }).click();
    const recoveryChoice = page.getByRole("button", { name: "Use recovery code" });
    const resetChoice = page.getByRole("button", { name: "Forgot password?" });
    await expect.element(recoveryChoice).toBeVisible();
    await expect.element(resetChoice).toBeVisible();
    const fallbackScroller = userScrollableAncestor(recoveryChoice.element() as HTMLElement);
    expect(
      fallbackScroller,
      "fallback choices must have a user-scrollable ancestor",
    ).not.toBeNull();
    fallbackScroller!.scrollTop = fallbackScroller!.scrollHeight;
    await vi.waitFor(() => {
      for (const choice of [recoveryChoice, resetChoice]) {
        const rect = choice.element().getBoundingClientRect();
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
      }
    });
    await expect
      .element(page.getByRole("button", { name: "Back to sign in" }))
      .not.toBeInTheDocument();
    await page.getByLabelText("Username or verified email").fill("Ada");
    await page.getByLabelText("Password").fill("password-sensitive-browser-canary");
    await page.getByRole("button", { name: "Continue" }).click();
    expect(passwordStart).toHaveBeenCalledWith({
      identifier: "ada",
      password: "password-sensitive-browser-canary",
    });
    await expect.element(page.getByLabelText("Password")).not.toBeInTheDocument();
    await page.getByLabelText("Email code").fill("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    expect(passwordFinish).toHaveBeenCalledWith({
      attemptId: "login_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "A".repeat(43),
      factor: "email_code",
      code: "123456",
    });
    expect(adopt).toHaveBeenCalledWith(publicIdentity);
    await expect.element(page.getByLabelText("Email code")).toHaveValue("");

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Use recovery code" }).click();
    await page.getByLabelText("Recovery code").fill("recovery-sensitive-browser-canary");
    await page.getByRole("button", { name: "Use recovery code" }).click();
    expect(recoverySignIn).toHaveBeenCalledWith("recovery-sensitive-browser-canary");
    await expect.element(page.getByLabelText("Recovery code")).toHaveValue("");

    for (const sensitive of [
      "password-sensitive-browser-canary",
      "recovery-sensitive-browser-canary",
      "123456",
    ]) {
      expect(JSON.stringify(localStorage)).not.toContain(sensitive);
      expect(JSON.stringify(sessionStorage)).not.toContain(sensitive);
      expect(location.href).not.toContain(sensitive);
    }
  });

  it("creates a public password account after mailbox verification and preserves recovery codes", async () => {
    // Short enough that the sign-in landing overflows, so the scroll reset on
    // entering signup below is measured against a page that actually scrolled.
    await page.viewport(320, 480);
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue({
      status: "enabled",
      antiBot: { provider: "bypass" },
    });
    const start = vi.spyOn(hostedHubApi, "startPublicSignup").mockResolvedValue({
      status: "accepted",
      attemptId: "signup_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "A".repeat(43),
      resendAfterMs: 30_000,
      issuedAt: 1,
      expiresAt: 2,
    } as never);
    const verify = vi.spyOn(hostedHubApi, "verifyPublicSignup").mockResolvedValue({
      status: "verified",
      attemptId: "signup_aaaaaaaaaaaaaaaaaaaaaa",
      activationSecret: "B".repeat(43),
      issuedAt: 1,
      expiresAt: 2,
    } as never);
    const finish = vi.spyOn(hostedHubApi, "finishPublicSignupWithPassword").mockResolvedValue({
      status: "complete",
      identity: publicIdentity,
      recoveryCodes: ["recovery-one", "recovery-two"],
    });
    const adopt = vi.spyOn(hostedHubController, "adoptPublicBrowserIdentity").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);

    const createAccount = page.getByRole("button", { name: "Create account" });
    const signupScroller = userScrollableAncestor(createAccount.element() as HTMLElement);
    expect(signupScroller, "signup must live in the hosted surface scroller").not.toBeNull();
    signupScroller!.scrollTop = signupScroller!.scrollHeight;
    expect(signupScroller!.scrollTop).toBeGreaterThan(0);
    await createAccount.click();
    await vi.waitFor(() => expect(signupScroller!.scrollTop).toBe(0));
    await page.getByLabelText("Username").fill("Ada_2026");
    await page.getByLabelText("Email").fill("ADA@example.test");
    await page.getByRole("button", { name: "Send verification email" }).click();
    expect(start).toHaveBeenCalledWith({
      username: "ada_2026",
      email: "ada@example.test",
      antiBotAssertion: "development",
    });

    await page.getByLabelText("Verification code").fill("123456");
    await page.getByRole("button", { name: "Verify email" }).click();
    expect(verify).toHaveBeenCalledWith({
      attemptId: "signup_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "A".repeat(43),
      proof: { kind: "email_code", code: "123456" },
    });
    await page.getByRole("button", { name: "Use a password instead" }).click();
    await page.getByLabelText("Password", { exact: true }).fill("correct horse battery");
    await page.getByLabelText("Repeat password").fill("correct horse battery");
    await page.getByRole("button", { name: "Create account" }).click();
    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: "signup_aaaaaaaaaaaaaaaaaaaaaa",
        activationSecret: "B".repeat(43),
        password: "correct horse battery",
        idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      }),
    );
    expect(adopt).toHaveBeenCalledWith(publicIdentity, ["recovery-one", "recovery-two"]);
  });

  it("consumes a fragment reset link, changes the password, and keeps the bearer out of history", async () => {
    const token = "C".repeat(43);
    window.history.replaceState(null, "", `/password-reset#token=${token}`);
    const verify = vi
      .spyOn(hostedHubApi, "verifyPasswordReset")
      .mockResolvedValue(verifiedPasswordReset({ requiresTotp: true }));
    const finish = vi.spyOn(hostedHubApi, "finishPasswordReset").mockResolvedValue({
      status: "complete",
    });
    mounted = await render(<HostedHubRoot />);

    await expect.element(page.getByLabelText("New password")).toBeVisible();
    expect(verify).toHaveBeenCalledWith({ token }, expect.any(AbortSignal));
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain(token);
    await page.getByLabelText("New password").fill("correct horse battery");
    await page.getByLabelText("Repeat password").fill("correct horse battery");
    await page.getByLabelText("Authenticator code").fill("123456");
    await page.getByRole("button", { name: "Change password" }).click();
    expect(finish).toHaveBeenCalledWith({
      attemptId: "reset_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "D".repeat(43),
      password: "correct horse battery",
      factor: { kind: "totp", code: "123456" },
    });
    await expect.element(page.getByText("Password changed")).toBeVisible();
  });

  it("verifies a reset link once under StrictMode and leaves the form usable", async () => {
    window.history.replaceState(null, "", `/password-reset#token=${"F".repeat(43)}`);
    // Whether each request was still live when the server answered it.
    const liveWhenAnswered: boolean[] = [];
    vi.spyOn(hostedHubApi, "verifyPasswordReset").mockImplementation(
      (_input, signal) =>
        new Promise((resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
          setTimeout(() => {
            liveWhenAnswered.push(signal?.aborted === false);
            resolve(verifiedPasswordReset({ requiresTotp: false }));
          }, 10);
        }),
    );
    mounted = await render(
      <StrictMode>
        <HostedHubRoot />
      </StrictMode>,
    );

    await expect.element(page.getByLabelText("New password")).toBeVisible();
    await expect.element(page.getByLabelText("New password")).toBeEnabled();
    await expect
      .element(page.getByText("This reset link could not be verified."))
      .not.toBeInTheDocument();
    expect(liveWhenAnswered).toContain(true);
  });

  it("verifies an existing-account email from a scrubbed fragment link", async () => {
    const token = "E".repeat(43);
    window.history.replaceState(null, "", `/email-verification#token=${token}`);
    const confirm = vi.spyOn(hostedHubApi, "confirmEmailVerification").mockResolvedValue();
    mounted = await render(
      <StrictMode>
        <HostedHubRoot />
      </StrictMode>,
    );

    await expect.element(page.getByText("Email verified")).toBeVisible();
    expect(confirm).toHaveBeenCalledWith(token, expect.any(AbortSignal));
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain(token);
    await page.getByRole("button", { name: "Continue" }).click();
    expect(window.location.pathname).toBe("/");
  });

  it("hides unavailable bootstrap without hiding invitation redemption", async () => {
    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("button", { name: "Redeem invitation" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Set up first owner" }))
      .not.toBeInTheDocument();
  });

  it("announces session expiry without exposing prior account or session state", async () => {
    useHostedHubStore.setState({ accountStatus: "session-expired" });
    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("heading", { name: "Your session expired" })).toBeVisible();
    expect(document.body.textContent).not.toContain(account.id);
    expect(document.body.textContent).not.toContain(session.id);
  });

  it("distinguishes online and offline authorized nodes and disables stale selection", async () => {
    const nodes = [
      node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator"),
      node("node_bbbbbbbbbbbbbbbbbbbbbb", false, "viewer"),
    ];
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "stale",
      nodes,
      errorMessage: "Directory refresh failed.",
    });
    mounted = await render(<HostedHubRoot />);
    // In the page itself: the workspace's sidebar can hold status regions of its own.
    await expect
      .element(page.getByRole("main").getByRole("status"))
      .toMatchTextContent(/Directory data is stale/);
    await expect.element(page.getByRole("button", { name: /^Studio online/ })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: /^Travel offline/ })).toBeDisabled();
    await expect.element(page.getByText("Online", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Offline", { exact: true })).toBeVisible();
    // The directory is reached with no channel open — `returnToDirectory` resets
    // the projection — so this mount site is the no-channel claim too.
    await expect
      .element(page.getByText(hostedRelayTrustDisclosure("unavailable").body))
      .toBeVisible();
    expect(document.body.textContent).not.toContain(RETIRED_HOSTED_RELAY_TRUST_SENTENCE);
  });

  it("takes the viewport over for codes nothing is displaying, and yields to a display that is", async () => {
    // The safety net for a set of codes whose display went away without an
    // acknowledgement — a node switch closing the settings dialog, a lost
    // grant. The codes stay in the runtime's slot, so this is what puts them in
    // front of the user rather than leaving the account holding codes its owner
    // never saw. While a surface *is* showing them, taking the viewport would
    // tear that surface down mid-flow instead.
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      recoveryCodes: ["recovery-sensitive-browser-canary"],
    });
    const release = hostedHubController.leaseRecoveryCodeDisplay();
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: "Save your recovery codes" }))
      .not.toBeInTheDocument();

    release();
    await expect
      .element(page.getByRole("heading", { name: "Save your recovery codes" }))
      .toBeVisible();
  });

  it("keeps one-time recovery material out of browser storage, copy included", async () => {
    const clipboard: Array<string> = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) => {
          clipboard.push(value);
          return Promise.resolve();
        },
      },
    });
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      recoveryCodes: ["recovery-sensitive-browser-canary", "second-sensitive-browser-canary"],
    });
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: "Save your recovery codes" }))
      .toBeVisible();
    // The count comes from the set rather than from a hardcoded eight or ten.
    await expect.element(page.getByText(/Save all 2 codes/)).toBeVisible();
    expect(JSON.stringify(localStorage)).not.toContain("recovery-sensitive-browser-canary");
    expect(JSON.stringify(sessionStorage)).not.toContain("recovery-sensitive-browser-canary");
    expect(location.href).not.toContain("recovery-sensitive-browser-canary");

    // The copy control this surface gained is a second path the same secret can
    // travel, and it must reach the clipboard and nowhere else.
    await page.getByRole("button", { name: "Copy codes" }).click();
    expect(clipboard).toEqual([
      "recovery-sensitive-browser-canary\nsecond-sensitive-browser-canary",
    ]);
    expect(JSON.stringify(localStorage)).not.toContain("recovery-sensitive-browser-canary");
    expect(JSON.stringify(sessionStorage)).not.toContain("recovery-sensitive-browser-canary");
    expect(document.cookie).not.toContain("recovery-sensitive-browser-canary");
    expect(location.href).not.toContain("recovery-sensitive-browser-canary");

    // And the acknowledgement is still the group's last child, so it stays the
    // primary action the fold assertions measure.
    const acknowledge = [...document.querySelectorAll<HTMLElement>("button")].find(
      (button) => button.textContent?.trim() === "I saved the codes",
    );
    expect(acknowledge).not.toBeUndefined();
    expect(acknowledge!.parentElement!.lastElementChild).toBe(acknowledge);
  });

  it("keeps the node session UI unmounted until the initial snapshot is ready", async () => {
    // The store holds nothing for this node yet, so there is no shell to keep on
    // screen and the page says it is connecting.
    const selectedNode = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    window.history.replaceState(
      window.history.state,
      "",
      `/node/${selectedNode.id}/${selectedNode.environmentId}/t_1`,
    );
    installHostedNodeHistory();
    // Its relay channel is online; its shell snapshot has not arrived.
    seedSession(selectedNode);
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [selectedNode],
      selectedNode,
    });
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: `Connecting to ${selectedNode.label}` }))
      .toBeVisible();
    await expect.element(page.getByRole("status")).toMatchTextContent(/synchronizing Ryco state/);
  });

  it("keeps the workspace mounted through a switch to a node the store already has a shell for", async () => {
    const current = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    const target = {
      ...node("node_bbbbbbbbbbbbbbbbbbbbbb", true, "owner"),
      label: "Second node",
    };
    window.history.replaceState(window.history.state, "", `/node/${target.id}/projects`);
    installHostedNodeHistory();
    useStore.setState({
      activeEnvironmentId: current.environmentId,
      environmentStateById: {
        [target.environmentId]: {
          ...selectEnvironmentState(useStore.getState(), target.environmentId),
          hydratedFromCacheAt: 1,
        },
      },
    });
    seedSession(current, { established: true });
    // The target's connection is on its way; selecting it joins that.
    const { generation: targetGeneration } = seedSession(target);
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [current, target],
      selectedNode: current,
      selectionStatus: "online",
      transportStatus: "online",
      sessionStatus: "ready",
      sessionEstablished: true,
    });
    const selectNode = vi.spyOn(hostedHubController, "selectNode");

    mounted = await render(<HostedHubRoot />);

    const sidebar = () => document.querySelector('[data-slot="sidebar-wrapper"]');
    await vi.waitFor(() => expect(sidebar()).not.toBeNull());
    const mountedSidebar = sidebar();
    await vi.waitFor(() => expect(selectNode).toHaveBeenCalledWith(target.id));
    await vi.waitFor(() => expect(useHostedHubStore.getState().selectedNode?.id).toBe(target.id));
    getHostedEnvironmentSessions().markSessionReady(target.environmentId, targetGeneration);
    await vi.waitFor(() => expect(useHostedHubStore.getState().sessionEstablished).toBe(true));

    // Never a full-page surface, and the very same workspace throughout.
    await expect
      .element(page.getByRole("heading", { name: /Connecting to|Restoring your node/ }))
      .not.toBeInTheDocument();
    expect(sidebar()).toBe(mountedSidebar);
  });

  it("shows a labelled relay failure without mounting the node session UI", async () => {
    const selectedNode = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    window.history.replaceState(
      window.history.state,
      "",
      `/node/${selectedNode.id}/${selectedNode.environmentId}/t_1`,
    );
    installHostedNodeHistory();
    const { generation } = seedSession(selectedNode);
    getHostedEnvironmentSessions().failure(selectedNode.environmentId, generation, {
      kind: "authentication",
      retryable: false,
    });
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [selectedNode],
      selectedNode,
    });
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: `Unable to connect to ${selectedNode.label}` }))
      .toBeVisible();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/authentication attempt expired/);
    await expect.element(page.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("retries bounded synchronization failures from the selected node", async () => {
    const selectedNode = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    window.history.replaceState(
      window.history.state,
      "",
      `/node/${selectedNode.id}/${selectedNode.environmentId}/t_1`,
    );
    installHostedNodeHistory();
    const retry = vi.spyOn(hostedHubController, "retrySelectedNode").mockResolvedValue();
    // The session-sync deadline ran out before the shell snapshot arrived.
    const { generation } = seedSession(selectedNode);
    getHostedEnvironmentSessions().reportShellSnapshotFailure(
      selectedNode.environmentId,
      generation,
    );
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [selectedNode],
      selectedNode,
    });

    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Retry" }).click();

    expect(retry).toHaveBeenCalledOnce();
  });

  it("starts sign-in and node selection from keyboard-operable controls", async () => {
    const signIn = vi.spyOn(hostedHubController, "signIn").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Sign in with passkey" }).click();
    expect(signIn).toHaveBeenCalledOnce();

    await mounted.unmount();
    mounted = null;
    const selectable = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [selectable],
    });
    const selectNode = vi.spyOn(hostedHubController, "selectNode").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: /^Studio online/ }).click();
    expect(selectNode).toHaveBeenCalledWith(selectable.id);
  });

  it("disables cached node selection while browser access is being revalidated", async () => {
    const selectable = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "checking-access",
      nodes: [selectable],
    });
    const selectNode = vi.spyOn(hostedHubController, "selectNode").mockResolvedValue();

    mounted = await render(<HostedHubRoot />);

    const nodeButton = page.getByRole("button", { name: /^Studio online/ });
    await expect.element(nodeButton).toBeDisabled();
    expect(selectNode).not.toHaveBeenCalled();
  });

  it("lets an owner review and approve bounded node enrollment metadata", async () => {
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [],
    });
    const lookup = vi.spyOn(hostedHubApi, "lookupNodeEnrollment").mockResolvedValue({
      id: "enr_aaaaaaaaaaaaaaaaaaaaaa",
      label: "Trusted studio",
      platformOs: "darwin",
      platformArch: "arm64",
      clientVersion: "0.1.8",
      algorithm: "ed25519",
      fingerprint: `SHA256:${"a".repeat(43)}`,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    });
    const approve = vi.spyOn(hostedHubApi, "approveNodeEnrollment").mockResolvedValue();
    vi.spyOn(hostedHubController, "refreshDirectory").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);

    await page.getByRole("button", { name: "Add device" }).click();
    await expect.element(page.getByLabelText("Device code")).toHaveFocus();
    await page.getByLabelText("Device code").fill("SECR-ETCANARY123");
    await page.getByRole("button", { name: "Review device" }).click();

    expect(lookup).toHaveBeenCalledWith("SECR-ETCANARY123", expect.any(AbortSignal));
    await expect.element(page.getByRole("heading", { name: "Is this your device?" })).toBeVisible();
    await expect.element(page.getByText("Trusted studio")).toBeVisible();
    await expect.element(page.getByText(`SHA256:${"a".repeat(43)}`)).toBeVisible();
    expect(JSON.stringify(useHostedHubStore.getState())).not.toContain("ETCANARY123");
    expect(JSON.stringify(localStorage)).not.toContain("ETCANARY123");
    expect(JSON.stringify(sessionStorage)).not.toContain("ETCANARY123");
    expect(location.href).not.toContain("ETCANARY123");

    await page.getByRole("button", { name: "Approve device" }).click();
    expect(approve).toHaveBeenCalledWith("SECR-ETCANARY123", expect.any(AbortSignal));
    await expect.element(page.getByRole("heading", { name: "Device added" })).toBeVisible();
  });

  it("requires confirmation before denying and hides enrollment from non-owners", async () => {
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [],
    });
    vi.spyOn(hostedHubApi, "lookupNodeEnrollment").mockResolvedValue({
      id: "enr_aaaaaaaaaaaaaaaaaaaaaa",
      label: "Unknown studio",
      platformOs: "linux",
      platformArch: "x64",
      clientVersion: "0.1.8",
      algorithm: "ed25519",
      fingerprint: `SHA256:${"b".repeat(43)}`,
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    });
    const deny = vi.spyOn(hostedHubApi, "denyNodeEnrollment").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Add device" }).click();
    await page.getByLabelText("Device code").fill("WXYZ-1234");
    await page.getByRole("button", { name: "Review device" }).click();
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    expect(deny).not.toHaveBeenCalled();
    await expect.element(page.getByText(/Denial is permanent/)).toBeVisible();
    await page.getByRole("button", { name: "Confirm denial" }).click();
    expect(deny).toHaveBeenCalledWith("WXYZ-1234", expect.any(AbortSignal));

    await mounted.unmount();
    mounted = null;
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account: { ...account, role: "operator" },
      session,
      directoryStatus: "ready",
      nodes: [],
    });
    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("button", { name: "Add device" })).not.toBeInTheDocument();
  });

  it("expires the hosted session when enrollment authorization is lost", async () => {
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [],
    });
    vi.spyOn(hostedHubApi, "lookupNodeEnrollment").mockRejectedValue(
      new HostedHubApiError("session_invalid", 401),
    );
    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Add device" }).click();
    await page.getByLabelText("Device code").fill("ABCD-EFGH");
    await page.getByRole("button", { name: "Review device" }).click();
    await expect.element(page.getByRole("heading", { name: "Your session expired" })).toBeVisible();
  });

  it("disables revoked nodes and announces authorization removal", async () => {
    const revoked = {
      ...node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "viewer"),
      revokedAt: 2,
      revocationReasonCode: "administrative",
    };
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [revoked],
      selectionStatus: "authorization-removed",
    });
    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("alert")).toMatchTextContent(/Authorization.*removed/);
    await expect.element(page.getByRole("button", { name: /^Studio online/ })).toBeDisabled();
    await expect.element(page.getByText("Revoked", { exact: true })).toBeVisible();
  });

  it("shows the thread node's availability and preserves delivery uncertainty", async () => {
    const current = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    const replacement = {
      ...node("node_bbbbbbbbbbbbbbbbbbbbbb", true, "owner"),
      label: "Second node",
    };
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      nodes: [current, replacement],
      selectedNode: current,
      selectionStatus: "online",
      transportStatus: "reconnecting",
      sessionStatus: "stale",
      // A reconnect with nothing wrong is a quiet "Connecting…"; the dropped
      // connection the owner has to know about carries an error.
      errorMessage: "The relay connection dropped.",
    });
    const acknowledge = vi.spyOn(hostedHubController, "acknowledgeDeliveryUnknown");
    mounted = await render(<HostedThreadConnectionBadge environmentId={current.environmentId} />);
    await expect.element(page.getByText("Unavailable", { exact: true })).toBeVisible();
    await page.getByText("Unavailable", { exact: true }).click();
    await expect.element(page.getByText("The relay connection dropped.")).toBeVisible();
    // A location, not a switch: no other node is offered from here.
    await expect
      .element(page.getByRole("button", { name: new RegExp(replacement.label) }))
      .not.toBeInTheDocument();

    useHostedHubStore.setState({
      errorMessage: null,
      transportStatus: "online",
      sessionStatus: "delivery-unknown",
      sessionRecoveredAfterUnknown: true,
    });
    await expect.element(page.getByText("Delivery unknown", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/did not resend it automatically/)).toBeVisible();
    await page.getByRole("button", { name: "Acknowledge" }).click();
    expect(acknowledge).toHaveBeenCalledOnce();
  });

  it("allows another node after terminal failure ends browser synchronization", async () => {
    // Switching lives on the device directory now; its rows apply the same
    // fail-closed rule the header menu's list did.
    const current = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    const replacement = {
      ...node("node_bbbbbbbbbbbbbbbbbbbbbb", true, "owner"),
      label: "Second node",
    };
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "synchronizing",
      nodes: [current, replacement],
      selectedNode: current,
      selectionStatus: "online",
      effectiveRole: current.effectiveRole,
      transportStatus: "connecting",
      sessionStatus: "synchronizing",
      generation: 9,
    });
    mounted = await render(<HostedHubRoot />);
    const replacementButton = page.getByRole("button", { name: /^Second node/ });
    await expect.element(replacementButton).toBeDisabled();

    hostedHubController.failure(9, { kind: "incompatible", retryable: false });

    await expect.element(replacementButton).toBeEnabled();
  });

  it("offers Manage devices and Sign out on the desktop failure surface", async () => {
    // Desktop has no connection menu any more, so the terminal-failure page
    // carries its own way out instead of relying on one.
    const selectedNode = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, "operator");
    window.history.replaceState(
      window.history.state,
      "",
      `/node/${selectedNode.id}/${selectedNode.environmentId}/t_1`,
    );
    installHostedNodeHistory();
    const { generation } = seedSession(selectedNode);
    getHostedEnvironmentSessions().failure(selectedNode.environmentId, generation, {
      kind: "authentication",
      retryable: false,
    });
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [selectedNode],
      selectedNode,
    });
    const signOut = vi.spyOn(hostedHubController, "signOut").mockResolvedValue();
    mounted = await render(<HostedHubRoot />);
    await expect
      .element(page.getByRole("heading", { name: `Unable to connect to ${selectedNode.label}` }))
      .toBeVisible();
    expect(document.querySelector('[data-testid="hosted-connection-pill"]')).toBeNull();

    await page.getByRole("button", { name: "Sign out" }).click();
    expect(signOut).toHaveBeenCalledOnce();
    await page.getByRole("button", { name: "Manage devices" }).click();
    await vi.waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("draws the thread badge's session code for every hosted role", async () => {
    // Settings → Security is owner-only in hosted mode, so for every other role
    // this popover is where the session code stays reachable; it draws the long
    // form for them rather than pointing at a section they lack.
    for (const role of ["owner", "operator", "viewer"] as const) {
      const current = node("node_aaaaaaaaaaaaaaaaaaaaaa", true, role);
      useHostedHubStore.setState({
        accountStatus: "authenticated",
        account,
        session,
        directoryStatus: "ready",
        browserStatus: "current",
        nodes: [current],
        selectedNode: current,
        selectionStatus: "online",
        effectiveRole: role,
        transportStatus: "online",
        sessionStatus: "ready",
        sessionEstablished: true,
      });
      applyWebE2eeVerificationCode(BADGE_WEB_SAS, current.environmentId);
      mounted = await render(<HostedThreadConnectionBadge environmentId={current.environmentId} />);

      await page.getByText("Encrypted web", { exact: true }).click();
      const block = await vi.waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          '[data-testid="hosted-e2ee-verification"]',
        );
        expect(found, `the session code did not render for ${role}`).not.toBeNull();
        return found!;
      });
      expect(block.textContent, role).toContain(BADGE_WEB_SAS);
      expect(block.getAttribute("data-form"), role).toBe(role === "owner" ? "inline" : "settings");

      await mounted.unmount();
      mounted = null;
      resetWebE2eeSession();
    }
  });
});

/**
 * The Hub's pages have addresses.
 *
 * Every one of these screens used to be a `useState` discriminator at `/`, so a
 * refresh restored nothing, Back left the Hub instead of stepping out of the
 * ceremony, and no page could be linked or bookmarked.
 */
type TurnstileRenderOptions = Parameters<NonNullable<Window["turnstile"]>["render"]>[1];

/**
 * A stand-in for Cloudflare's script: every widget it renders solves at once
 * with a token no earlier widget had, so a case can tell a reused token from a
 * fresh one.
 */
function installTurnstile() {
  let issued = 0;
  const render = vi.fn((_container: HTMLElement, options: TurnstileRenderOptions) => {
    issued += 1;
    options.callback(`turnstile-token-${issued}`);
    return `widget-${issued}`;
  });
  const remove = vi.fn();
  window.turnstile = { render, remove };
  return { render, remove };
}

const turnstileConfig = {
  status: "enabled" as const,
  antiBot: { provider: "turnstile" as const, siteKey: "0x4AAAAAAAAAAABBBBBBBBBB" },
};
const loginStarted = Schema.decodeUnknownSync(PasswordLoginStartResponse)({
  status: "factor_required",
  attemptId: "login_aaaaaaaaaaaaaaaaaaaaaa",
  attemptSecret: "A".repeat(43),
  factor: "email_code",
  issuedAt: 1,
  expiresAt: 2,
});

async function openPasswordSignIn() {
  await page.getByRole("button", { name: "Other ways to sign in" }).click();
  await expect.element(page.getByLabelText("Username or verified email")).toBeVisible();
}

describe("hosted password sign-in and reset anti-bot check", () => {
  afterEach(() => {
    delete window.turnstile;
  });

  it("sends the Turnstile token with a password sign-in", async () => {
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue(turnstileConfig);
    const turnstile = installTurnstile();
    const start = vi.spyOn(hostedHubApi, "startPasswordLogin").mockResolvedValue(loginStarted);
    mounted = await render(<HostedHubRoot />);

    await openPasswordSignIn();
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledOnce());
    expect(turnstile.render.mock.calls[0]?.[1]).toMatchObject({
      sitekey: turnstileConfig.antiBot.siteKey,
      action: "password_login",
    });
    await page.getByLabelText("Username or verified email").fill("Ada");
    await page.getByLabelText("Password").fill("password-sensitive-browser-canary");
    await page.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() =>
      expect(start).toHaveBeenCalledWith({
        identifier: "ada",
        password: "password-sensitive-browser-canary",
        antiBotAssertion: "turnstile-token-1",
      }),
    );
    await expect.element(page.getByLabelText("Email code")).toBeVisible();
  });

  it("renews the single-use token after a failed sign-in and sends the new one", async () => {
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue(turnstileConfig);
    const turnstile = installTurnstile();
    const start = vi
      .spyOn(hostedHubApi, "startPasswordLogin")
      .mockRejectedValueOnce(new HostedHubApiError("authentication_failed", 401))
      .mockResolvedValueOnce(loginStarted);
    mounted = await render(<HostedHubRoot />);

    await openPasswordSignIn();
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledOnce());
    await page.getByLabelText("Username or verified email").fill("ada");
    await page.getByLabelText("Password").fill("wrong-password-canary");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({ antiBotAssertion: "turnstile-token-1" }),
    );

    // The spent widget goes and a fresh one issues the next token.
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
    await page.getByLabelText("Password").fill("right-password-canary");
    await page.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith({
      identifier: "ada",
      password: "right-password-canary",
      antiBotAssertion: "turnstile-token-2",
    });
  });

  it("sends the Turnstile token with a password reset request", async () => {
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue(turnstileConfig);
    const turnstile = installTurnstile();
    const requestReset = vi
      .spyOn(hostedHubApi, "requestPasswordReset")
      .mockResolvedValue({ status: "accepted" });
    mounted = await render(<HostedHubRoot />);

    await openPasswordSignIn();
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await vi.waitFor(() =>
      expect(turnstile.render).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "password_reset" }),
      ),
    );
    const resetToken = `turnstile-token-${turnstile.render.mock.calls.length}`;
    await page.getByLabelText("Username or verified email").fill("Ada@Example.test");
    await page.getByRole("button", { name: "Send reset email" }).click();

    await vi.waitFor(() =>
      expect(requestReset).toHaveBeenCalledWith({
        identifier: "ada@example.test",
        antiBotAssertion: resetToken,
      }),
    );
  });

  it("renews the single-use token after a failed signup start and sends the new one", async () => {
    vi.mocked(hostedHubApi.getPublicSignupConfiguration).mockResolvedValue(turnstileConfig);
    const turnstile = installTurnstile();
    const start = vi
      .spyOn(hostedHubApi, "startPublicSignup")
      .mockRejectedValue(new HostedHubApiError("username_unavailable", 409));
    mounted = await render(<HostedHubRoot />);

    await page.getByRole("button", { name: "Create account" }).click();
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledOnce());
    await page.getByLabelText("Username").fill("ada");
    await page.getByLabelText("Email").fill("ada@example.test");
    await page.getByRole("button", { name: "Send verification email" }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({ antiBotAssertion: "turnstile-token-1" }),
    );

    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
    await page.getByRole("button", { name: "Send verification email" }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({ antiBotAssertion: "turnstile-token-2" }),
    );
  });

  it("renders no check and sends no assertion when the Hub advertises no provider", async () => {
    // The suite's default configuration: signup disabled, no provider.
    const turnstile = installTurnstile();
    const start = vi
      .spyOn(hostedHubApi, "startPasswordLogin")
      .mockRejectedValue(new HostedHubApiError("authentication_failed", 401));
    const requestReset = vi
      .spyOn(hostedHubApi, "requestPasswordReset")
      .mockResolvedValue({ status: "accepted" });
    mounted = await render(<HostedHubRoot />);

    await openPasswordSignIn();
    await page.getByLabelText("Username or verified email").fill("ada");
    await page.getByLabelText("Password").fill("password-sensitive-browser-canary");
    await page.getByRole("button", { name: "Continue" }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(Object.keys(start.mock.calls[0]![0])).not.toContain("antiBotAssertion");

    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByLabelText("Username or verified email").fill("ada");
    await page.getByRole("button", { name: "Send reset email" }).click();
    await vi.waitFor(() => expect(requestReset).toHaveBeenCalledOnce());
    expect(Object.keys(requestReset.mock.calls[0]![0])).not.toContain("antiBotAssertion");

    expect(turnstile.render).not.toHaveBeenCalled();
    await expect.element(page.getByLabelText("Anti-bot verification")).not.toBeInTheDocument();
  });
});

describe("hosted Hub routes", () => {
  it("gives each signed-out ceremony its own address and restores it on reload", async () => {
    for (const [control, pathname, heading] of [
      ["Redeem invitation", "/invitation", "Redeem your invitation"],
      ["Other ways to sign in", "/sign-in/password", "Sign in with a password"],
    ] as const) {
      mounted = await render(<HostedHubRoot />);
      await page.getByRole("button", { name: control }).click();
      await expect.element(page.getByRole("heading", { name: heading })).toBeVisible();
      expect(window.location.pathname, control).toBe(pathname);

      // A reload is a fresh mount against the same URL.
      await mounted.unmount();
      mounted = await render(<HostedHubRoot />);
      await expect.element(page.getByRole("heading", { name: heading })).toBeVisible();

      await mounted.unmount();
      mounted = null;
      hostedHubController.resetForTests();
      resetHubRoutesForTests();
    }
  });

  it("steps back through a ceremony instead of leaving the Hub", async () => {
    mounted = await render(<HostedHubRoot />);
    await page.getByRole("button", { name: "Redeem invitation" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Redeem your invitation" }))
      .toBeVisible();

    window.history.back();
    await expect
      .element(page.getByRole("heading", { name: "Connect to your Ryco nodes" }))
      .toBeVisible();
    // Back lands on the Hub home the ceremony was entered from — `/` and
    // `/sign-in` both render the landing page — rather than leaving the site.
    expect(window.location.pathname).not.toBe("/invitation");
  });

  it("names each page in the document title", async () => {
    mounted = await render(<HostedHubRoot />);
    // The Hub home is titled with the bare wordmark; a page adds its own name.
    await vi.waitFor(() => {
      expect(document.title).toContain("Ryco Hub");
    });
    await page.getByRole("button", { name: "Redeem invitation" }).click();
    await vi.waitFor(() => {
      expect(document.title).toContain("Redeem your invitation");
    });
    // Not the desktop client's name or release channel: the Hub is its own
    // product. `branding.ts` would have produced "Ryco (Beta)".
    expect(document.title).toContain("Ryco Hub");
    expect(document.title).not.toContain("(Beta)");
  });

  it("reaches the account page from the sidebar footer and signs out there on desktop", async () => {
    await page.viewport(1_280, 720);
    // Without a connection menu the account's own actions live on its page,
    // one entry away from anywhere in the desktop workspace. The frozen phone
    // tier keeps them in its connection sheet and this page as it was.
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [],
    });
    const signOut = vi.spyOn(hostedHubController, "signOut").mockResolvedValue();
    mounted = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
    );
    // The entry names the account it opens.
    await page.getByRole("button", { name: "Account: Ada" }).click();
    expect(window.location.pathname).toBe("/account");
    await mounted.unmount();

    mounted = await render(<HostedHubRoot />);
    await expect.element(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Account menu for Ada" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    expect(signOut).toHaveBeenCalledOnce();

    await page.viewport(390, 844);
    await vi.waitFor(() => expect(getPresentationTier()).toBe("phone"));
    await expect.element(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
    // The frozen phone tier has no Hub bar, so no account menu and no sign-out here.
    await expect
      .element(page.getByRole("button", { name: "Account menu for Ada" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
  });

  it("lists every account page and sign-out in the account menu", async () => {
    // The account menu lives in the desktop Hub bar.
    await page.viewport(1_280, 720);
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [],
    });
    vi.mocked(hostedHubApi.getAccountProfile).mockResolvedValue({
      username: "ada",
      usernameNeedsChange: false,
      usernameChangedAt: null,
      usernameChangeAvailableAt: null,
      displayName: "Ada",
      createdAt: 1,
    });
    const signOut = vi.spyOn(hostedHubController, "signOut").mockResolvedValue();
    navigateHub({ kind: "nodes" }, { replace: true });
    mounted = await render(<HostedHubRoot />);

    // Once the profile is read the menu names the account by its username.
    const trigger = page.getByRole("button", { name: "Account menu for @ada" });
    await trigger.click();
    const items = page.getByRole("menuitem");
    await vi.waitFor(() => {
      expect(items.elements().map((item) => item.textContent?.trim())).toEqual([
        "Home",
        "Connected apps",
        "Profile",
        "Sign-in & security",
        "Sessions & devices",
        "Appearance",
        "Sign out",
      ]);
    });
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

    for (const [label, pathname] of [
      ["Profile", "/account"],
      ["Sign-in & security", "/account/security"],
      ["Sessions & devices", "/account/devices"],
      ["Appearance", "/account/appearance"],
    ] as const) {
      await page.getByRole("button", { name: "Account menu for @ada" }).click();
      await page.getByRole("menuitem", { name: label }).click();
      await vi.waitFor(() => expect(window.location.pathname, label).toBe(pathname));
      await expect.element(page.getByRole("heading", { name: label, level: 1 })).toBeVisible();
    }
    expect(signOut).not.toHaveBeenCalled();
  });

  it("shows where the account is signed in on the sessions and devices page", async () => {
    await page.viewport(1_280, 720);
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [],
    });
    vi.mocked(hostedHubApi.listAccountSessions).mockResolvedValue([
      {
        id: "asess_current",
        kind: "browser",
        clientLabel: "Chrome on macOS",
        method: "passkey",
        createdAt: 1,
        lastSeenAt: 2,
        expiresAt: 3,
        current: true,
      },
    ]);
    navigateHubPathname("/account/devices", { replace: true });
    mounted = await render(<HostedHubRoot />);

    await expect
      .element(page.getByRole("heading", { name: "Sessions & devices", level: 1 }))
      .toBeVisible();
    await expect.element(page.getByText("Where you're signed in")).toBeVisible();
    await expect.element(page.getByText("Chrome on macOS")).toBeVisible();
    await expect.element(page.getByText("This device")).toBeVisible();
    await expect.element(page.getByText("Instant reopening")).toBeVisible();
    // Credentials live on their own page, not here.
    await expect.element(page.getByText("Passkeys on this account")).not.toBeInTheDocument();
  });

  it("leaves a sign-in address for home once a password sign-in succeeds", async () => {
    vi.spyOn(hostedHubApi, "startPasswordLogin").mockResolvedValue({
      status: "factor_required",
      attemptId: "login_aaaaaaaaaaaaaaaaaaaaaa",
      attemptSecret: "A".repeat(43),
      factor: "email_code",
      issuedAt: 1,
      expiresAt: 2,
    } as never);
    vi.spyOn(hostedHubApi, "finishPasswordLogin").mockResolvedValue(publicIdentity);
    vi.spyOn(hostedHubController, "adoptPublicBrowserIdentity").mockImplementation(async () => {
      useHostedHubStore.setState({
        accountStatus: "authenticated",
        account,
        session,
        directoryStatus: "ready",
        browserStatus: "current",
        nodes: [],
      });
    });
    mounted = await render(<HostedHubRoot />);

    await page.getByRole("button", { name: "Other ways to sign in" }).click();
    expect(window.location.pathname).toBe("/sign-in/password");
    await page.getByLabelText("Username or verified email").fill("ada");
    await page.getByLabelText("Password").fill("password-sensitive-browser-canary");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabelText("Email code").fill("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    // A reload must not land on a sign-in form for an account already in use.
    await vi.waitFor(() => expect(window.location.pathname).toBe("/"));
    await expect
      .element(page.getByRole("heading", { name: "Add your first device" }))
      .toBeVisible();
  });
});

describe("hosted thread alerts", () => {
  it("keep running while a Hub page or an uncached node switch replaces the workspace", async () => {
    navigateHubPathname("/", { replace: true });
    installHostedNodeHistory(window);
    const target = node("node_bbbbbbbbbbbbbbbbbbbbbb", true, "operator");
    useHostedHubStore.setState({
      accountStatus: "authenticated",
      account,
      session,
      directoryStatus: "ready",
      browserStatus: "current",
      nodes: [target],
    });
    // The switch below stays on its full-page surface: the node never gets a session.
    vi.spyOn(hostedHubController, "selectNode").mockResolvedValue();
    vi.spyOn(hostedHubController, "acquireEnvironment").mockResolvedValue("connecting");

    mounted = await render(<HostedHubRoot />);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sidebar-wrapper"]')).not.toBeNull();
    });
    const alerts = () => document.querySelector('[data-testid="thread-alerts"]');
    await vi.waitFor(() => expect(alerts()).not.toBeNull());
    const mountedAlerts = alerts();

    navigateHub({ kind: "account", section: "overview" });
    await expect.element(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
    expect(alerts()).toBe(mountedAlerts);

    navigateHub({ kind: "nodes" });
    await expect.element(page.getByRole("heading", { name: "Your device" })).toBeVisible();
    expect(alerts()).toBe(mountedAlerts);

    // An in-app switch to a node the store holds no shell for.
    window.history.pushState(null, "", `/node/${target.id}/${target.environmentId}/t_1`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await expect.element(page.getByRole("heading", { name: "Restoring your node" })).toBeVisible();
    expect(alerts()).toBe(mountedAlerts);

    // Signing out ends them, with their toasts and notifications.
    useHostedHubStore.setState({ accountStatus: "signed-out" });
    await vi.waitFor(() => expect(alerts()).toBeNull());
  });
});
