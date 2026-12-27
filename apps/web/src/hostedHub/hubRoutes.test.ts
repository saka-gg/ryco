import {
  HUB_APPS_CONNECT_ENTRY_PATH,
  HUB_APPS_CONNECT_PATHNAME,
  HUB_APPS_MCP_PATH,
} from "@ryco/contracts/hub-apps";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createFakeHistoryWindow } from "../../test/fakeHistoryWindow";
import {
  HUB_ROUTE_TOP_SEGMENTS,
  getHubPathname,
  holdHubSignInReturn,
  hubConnectAddress,
  hubRoutePathname,
  hubRouteTitle,
  navigateHub,
  navigateHubPathname,
  opensHubPageAlone,
  parseHubRoute,
  resetHubRoutesForTests,
  takeHubSignInReturn,
  type HubRoute,
} from "./hubRoutes";
import {
  buildHostedNodeHref,
  installHostedNodeHistory,
  resetHostedNodeRoutesForTests,
} from "./nodeRoutes";
import { RESERVED_TOP_SEGMENTS } from "./nodeRouteOrchestrator";

const ALL_ROUTES: readonly HubRoute[] = [
  { kind: "sign-in" },
  { kind: "sign-in-password" },
  { kind: "sign-in-recovery-code" },
  { kind: "sign-up" },
  { kind: "sign-up-verify" },
  { kind: "reset-password" },
  { kind: "invitation" },
  { kind: "setup" },
  { kind: "email-verification" },
  { kind: "nodes" },
  { kind: "nodes-enroll" },
  { kind: "apps" },
  { kind: "connect" },
  { kind: "account", section: "overview" },
  { kind: "account", section: "security" },
  { kind: "account", section: "devices" },
  { kind: "account", section: "appearance" },
];

describe("hub routes", () => {
  it("round-trips every route through its pathname", () => {
    for (const route of ALL_ROUTES) {
      expect(parseHubRoute(hubRoutePathname(route)), hubRoutePathname(route)).toEqual(route);
    }
  });

  it("gives every route a title", () => {
    for (const route of ALL_ROUTES) {
      expect(hubRouteTitle(route).length, hubRoutePathname(route)).toBeGreaterThan(0);
    }
  });

  it("tolerates a trailing slash", () => {
    expect(parseHubRoute("/sign-in/")).toEqual({ kind: "sign-in" });
    expect(parseHubRoute("/account/")).toEqual({ kind: "account", section: "overview" });
  });

  // `/` is the shared home whose meaning depends on account state — directory
  // when signed in, sign-in when not — so it is resolved by the surface, not here.
  it("leaves the node workspace's logical tree alone", () => {
    expect(parseHubRoute("/")).toBeNull();
    expect(parseHubRoute("/draft/abc")).toBeNull();
    expect(parseHubRoute("/env_123/thread_456")).toBeNull();
  });

  // An unknown account subpath must not fall through to the node tree, where
  // the legacy matcher would read it as an environment/thread pair.
  it("resolves an unknown account subpath to the overview", () => {
    expect(parseHubRoute("/account/nonsense")).toEqual({ kind: "account", section: "overview" });
  });

  // The address apps use is a page for the person who pastes it into a browser, and neither it nor
  // anything under the Apps page may read as an environment/thread pair.
  it("opens the Apps page for the MCP address and for anything under it", () => {
    for (const pathname of ["/mcp", "/mcp/", "/mcp/sse", "/apps/hac_1"]) {
      expect(parseHubRoute(pathname), pathname).toEqual({ kind: "apps" });
      expect(buildHostedNodeHref(pathname, "node_abc"), pathname).toBe(pathname);
    }
  });

  // Spelled out in the route module so boot does not carry the apps contract. The Hub's OAuth
  // server sends an app's sign-in to one and tells apps the other.
  it("agrees with the contract on where an app's sign-in and its address are", () => {
    expect(hubRoutePathname({ kind: "connect" })).toBe(HUB_APPS_CONNECT_PATHNAME);
    expect(parseHubRoute(HUB_APPS_MCP_PATH)).toEqual({ kind: "apps" });
  });

  it("knows which signed-in pages show no workspace beside them", () => {
    for (const pathname of [
      "/account",
      "/account/security",
      "/apps",
      "/connect",
      "/nodes/enroll",
    ]) {
      expect(opensHubPageAlone(pathname), pathname).toBe(true);
    }
    // `/nodes` moves home, and a sign-in address opens the workspace once there is a session.
    for (const pathname of ["/", "/nodes", "/sign-in", "/env_1/thread_1", "/settings"]) {
      expect(opensHubPageAlone(pathname), pathname).toBe(false);
    }
  });

  // A compatible Hub builds these three in the mail it sends, from its
  // configured public origin. They are a server contract: a mailed link and the
  // page it lands on must be the same address, so changing one of these strings
  // breaks every link already in someone's inbox.
  it("keeps the Hub server's mail pathnames verbatim", () => {
    expect(hubRoutePathname({ kind: "email-verification" })).toBe("/email-verification");
    expect(hubRoutePathname({ kind: "reset-password" })).toBe("/password-reset");
    expect(hubRoutePathname({ kind: "sign-up-verify" })).toBe("/public-signup/verify");
  });

  it("declares a top segment for every route", () => {
    for (const route of ALL_ROUTES) {
      const segment = hubRoutePathname(route).slice(1).split("/", 1)[0];
      expect(HUB_ROUTE_TOP_SEGMENTS, hubRoutePathname(route)).toContain(segment);
    }
  });

  // The two agreements a Hub address depends on. Either one missing silently
  // reinterprets the address rather than failing loudly.
  it("is never prefixed with the routed node segment", () => {
    for (const route of ALL_ROUTES) {
      const pathname = hubRoutePathname(route);
      expect(buildHostedNodeHref(pathname, "node_abc"), pathname).toBe(pathname);
    }
    // Of the node workspace's own routes, a draft is still scoped; home is not.
    expect(buildHostedNodeHref("/", "node_abc")).toBe("/");
    expect(buildHostedNodeHref("/draft/d1", "node_abc")).toBe("/node/node_abc/draft/d1");
  });

  it("reserves every Hub top segment against the legacy thread matcher", () => {
    for (const segment of HUB_ROUTE_TOP_SEGMENTS) {
      expect(RESERVED_TOP_SEGMENTS.has(segment), segment).toBe(true);
    }
  });
});

describe("signing in for an app that waits", () => {
  const requestId = `har_${"a".repeat(43)}`;
  const otherRequestId = `har_${"b".repeat(43)}`;
  const connectAddress = `/connect?request=${requestId}`;
  let win: ReturnType<typeof createFakeHistoryWindow>;

  const open = (href: string) => {
    win = createFakeHistoryWindow(href);
    vi.stubGlobal("window", win);
    return installHostedNodeHistory();
  };

  beforeEach(() => {
    resetHostedNodeRoutesForTests();
  });

  afterEach(() => {
    resetHubRoutesForTests();
    resetHostedNodeRoutesForTests();
    vi.unstubAllGlobals();
  });

  // The address an older service worker leaves to the Hub, which answers it with the app.
  it("shows a sign-in that arrives under /api at the connect page's own address", () => {
    expect(parseHubRoute(HUB_APPS_CONNECT_ENTRY_PATH)).toEqual({ kind: "connect" });
    const history = open(`${HUB_APPS_CONNECT_ENTRY_PATH}?request=${requestId}`);
    expect(win.location.pathname).toBe("/connect");
    expect(win.location.search).toBe(`?request=${requestId}`);
    expect(history.location.pathname).toBe("/connect");
    expect(history.location.search).toBe(`?request=${requestId}`);
  });

  it("comes back to the exact address, query included, and only once", () => {
    const history = open(connectAddress);
    holdHubSignInReturn(requestId);
    navigateHub({ kind: "sign-in-password" });
    history.flush();
    expect(win.location.pathname).toBe("/sign-in/password");

    navigateHubPathname(takeHubSignInReturn(), { replace: true });
    history.flush();
    expect(win.location.pathname).toBe("/connect");
    expect(win.location.search).toBe(`?request=${requestId}`);
    expect(getHubPathname()).toBe("/connect");

    expect(takeHubSignInReturn()).toBe("/");
  });

  it("keeps the app's sign-in across a reload of a sign-in page", () => {
    const history = open(connectAddress);
    holdHubSignInReturn(requestId);
    navigateHub({ kind: "sign-in-password" });
    navigateHub({ kind: "reset-password" });
    navigateHub({ kind: "sign-in-recovery-code" });
    history.flush();

    // The page's memory is gone; the history entry is what a reload keeps.
    const { state } = win.history;
    resetHubRoutesForTests();
    win.history.replaceState(state, "", "/sign-in/recovery-code");
    expect(takeHubSignInReturn()).toBe(connectAddress);
  });

  it("goes home when nothing waited", () => {
    open("/sign-in");
    expect(takeHubSignInReturn()).toBe("/");
  });

  it("never returns to anything but an app's sign-in", () => {
    open("/sign-in");
    for (const planted of [
      "https://evil.test/",
      "//evil.test",
      "/account/security",
      `har_${"a".repeat(42)}`,
      `${requestId}&next=//evil.test`,
      42,
      { requestId },
    ]) {
      win.history.replaceState({ rycoSignInReturn: planted }, "", "/sign-in");
      expect(takeHubSignInReturn(), JSON.stringify(planted)).toBe("/");
    }
  });

  it("keeps nothing in the entries of signed-in pages", () => {
    const history = open(connectAddress);
    holdHubSignInReturn(requestId);
    navigateHub({ kind: "account", section: "overview" });
    navigateHubPathname("/");
    history.flush();
    expect(JSON.stringify(win.entries().slice(1))).not.toContain(requestId);
  });

  it("holds the latest app when a second one asks", () => {
    open(connectAddress);
    holdHubSignInReturn(requestId);
    holdHubSignInReturn(otherRequestId);
    expect(takeHubSignInReturn()).toBe(hubConnectAddress(otherRequestId));
  });
});
