import "../../index.css";

import {
  AuthRpcError,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeSessionId,
  type CliProxyAccount,
  type CliProxyHubSnapshot,
  type CliProxyReadHubsResult,
  type EnvironmentApi,
  type ServerProviderRateLimits,
} from "@ryco/contracts";
import { act, Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ReactNode } from "react";
import { render as renderUnwrapped } from "vitest-browser-react";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { deriveContextWindowUsage } from "../../lib/contextWindow";
import { syncDocumentPresentationTier } from "../../lib/presentationTier";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { expireCliProxyHubsForTests, resetCliProxyHubsForTests } from "../usage/cliProxyHubsQuery";
import { ContextWindowDetails } from "./ContextWindowDetails";
import { type ContextWindowAccount, ContextWindowMeter } from "./ContextWindowMeter";

/** The popup reads the hubs through the app's atom registry, as under the app root. */
function render(ui: ReactNode) {
  return renderUnwrapped(ui, { wrapper: AppAtomRegistryProvider });
}

const navigate = vi.fn();
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const environmentId = EnvironmentId.make("env-composer");
const instanceId = ProviderInstanceId.make("claude_hub");
// Local limits of an instance routed through a hub describe no account the hub uses.
const localRateLimits: ServerProviderRateLimits = {
  primary: { usedPercent: 3 },
};

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function hubAccount(
  overrides: Partial<CliProxyAccount> & Pick<CliProxyAccount, "authIndex">,
): CliProxyAccount {
  return {
    provider: "claude",
    name: `${overrides.authIndex}.json`,
    status: "active",
    disabled: false,
    unavailable: false,
    cooldowns: [],
    requests: { success: 0, failed: 0, recent: [] },
    quota: { status: "ok", windows: [] },
    ...overrides,
  };
}

function hub(
  routedInstanceIds: ProviderInstanceId[],
  overrides: Partial<CliProxyHubSnapshot> = {},
): CliProxyHubSnapshot {
  const fiveHour = (usedPercent: number) => ({
    id: "five_hour",
    usedPercent,
    windowDurationMins: 300,
  });
  return {
    hubId: "home" as CliProxyHubSnapshot["hubId"],
    label: "Home hub",
    url: "http://127.0.0.1:8317",
    checkedAt: new Date().toISOString(),
    status: "ok",
    accounts: [
      hubAccount({
        authIndex: "a",
        email: "current@example.com",
        lastUsedAt: minutesAgo(1),
        quota: {
          status: "ok",
          planType: "max",
          checkedAt: new Date().toISOString(),
          windows: [fiveHour(42)],
        },
      }),
      hubAccount({
        authIndex: "b",
        email: "other@example.com",
        lastUsedAt: minutesAgo(4),
        quota: { status: "ok", windows: [fiveHour(10)] },
      }),
    ],
    apiKeys: [],
    routedInstanceIds,
    ...overrides,
  };
}

function account(overrides: Partial<ContextWindowAccount> = {}) {
  return {
    environmentId,
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Hub",
    label: "Claude Max Subscription",
    email: "me@example.com",
    checkCliProxyRoute: true,
    ...overrides,
  } satisfies ContextWindowAccount;
}

async function open() {
  await page.getByRole("button", { name: /Context window/ }).click();
  await expect.element(page.getByText("Context window", { exact: true })).toBeVisible();
}

// Escape does not close the popup again after a reopen in this harness; an outside press does.
async function close() {
  await userEvent.click(document.body, { position: { x: 1_000, y: 5 } });
  await expect.element(page.getByText("Context window", { exact: true })).not.toBeInTheDocument();
}

async function reopen() {
  await close();
  await open();
}

/** Reopens once the last read is older than the reuse window, here by marking it stale. */
async function reopenAfterReuseWindow() {
  await close();
  expireCliProxyHubsForTests(environmentId);
  await open();
}

function serveHubs(read: () => Promise<CliProxyReadHubsResult>) {
  const readCliProxyHubs = vi.fn(read);
  __setEnvironmentApiOverrideForTests(environmentId, {
    server: { readCliProxyHubs },
  } as unknown as EnvironmentApi);
  return readCliProxyHubs;
}

/** Whether `element` stays within the popup's inline content inset. */
function insidePopupContent(element: Element): boolean {
  const viewport = document.querySelector('[data-slot="popover-viewport"]')!;
  const style = getComputedStyle(viewport);
  const bounds = viewport.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return (
    box.left >= bounds.left + Number.parseFloat(style.paddingLeft) - 0.5 &&
    box.right <= bounds.right - Number.parseFloat(style.paddingRight) + 0.5
  );
}

describe("ContextWindowMeter account details", () => {
  let mounted: Awaited<ReturnType<typeof render>> | null = null;
  let stopTierSync: (() => void) | null = null;

  beforeEach(async () => {
    await page.viewport(1_280, 800);
    stopTierSync = syncDocumentPresentationTier();
  });

  afterEach(async () => {
    await mounted?.unmount();
    vi.useRealTimers();
    mounted = null;
    stopTierSync?.();
    stopTierSync = null;
    __resetEnvironmentApiOverridesForTests();
    resetCliProxyHubsForTests();
    navigate.mockReset();
    document.body.innerHTML = "";
  });

  it("re-renders the popup body only when a relative label changes", async () => {
    // Profile the body that owns the label clock. The surrounding popover
    // also commits when positioning and entrance animations finish.
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    // The cache read crosses a minute in 2.5 s. The reset label holds for 30 s.
    const observedAt = new Date(Date.now() - 240_000 + 2_500).toISOString();
    let commits = 0;
    mounted = await render(
      <Profiler id="details" onRender={() => (commits += 1)}>
        <ContextWindowDetails
          usage={deriveContextWindowUsage([], "200k")}
          usedPercentage={null}
          normalizedPercentage={0}
          compacting={false}
          onCompactNow={vi.fn()}
          rateLimits={{ primary: { usedPercent: 3, resetsAt: Date.now() / 1000 + 7_230 } }}
          claudeCache={{
            source: "assistant-usage",
            observedAt,
            runtimeSessionId: RuntimeSessionId.make("session-1"),
            providerInstanceId: instanceId,
            model: "claude",
            messageId: "message-1",
            cacheReadInputTokens: 1_000,
            cacheWriteInputTokens: 100,
            directInputTokens: 10,
          }}
          available
          account={account({ checkCliProxyRoute: false })}
        />
      </Profiler>,
    );
    expect(page.getByText("Last request 3m ago", { exact: false }).element()).toBeVisible();
    const settled = commits;
    // A one-second clock would already have committed twice.
    await act(() => vi.advanceTimersByTimeAsync(2_499));
    expect(commits).toBe(settled);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(page.getByText("Last request 4m ago", { exact: false }).element()).toBeVisible();
    expect(commits).toBe(settled + 1);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(commits).toBe(settled + 1);
  });

  it("names the instance and its login with the email blurred", async () => {
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account({ checkCliProxyRoute: false })}
      />,
    );
    await open();

    await expect.element(page.getByText("Account", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Claude Hub", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Claude Max Subscription")).toBeVisible();
    const email = page.getByRole("button", { name: "Toggle account email visibility" });
    await expect.element(email).toBeVisible();
    await expect.element(email).not.toHaveTextContent("me@example.com");
    await expect.element(page.getByText("Short window", { exact: true })).toBeVisible();
  });

  it("lists every window the provider reported, model-scoped ones included", async () => {
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={{
          primary: { usedPercent: 42, windowDurationMins: 300 },
          secondary: { usedPercent: 7, windowDurationMins: 10_080 },
          windows: [
            { id: "five_hour", usedPercent: 42, windowDurationMins: 300 },
            { id: "seven_day", usedPercent: 7, windowDurationMins: 10_080 },
            { id: "seven_day_opus", scope: "Opus", usedPercent: 12, windowDurationMins: 10_080 },
            { id: "cloud_session_credits", scope: "Cloud session credits", usedPercent: 4 },
          ],
          observedAt: minutesAgo(1),
        }}
        checkedAt={minutesAgo(1)}
        available
        account={account({ checkCliProxyRoute: false })}
      />,
    );
    await open();

    for (const label of ["5h", "Weekly", "Weekly · Opus", "Cloud session credits"]) {
      await expect.element(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect.element(page.getByText("12% used")).toBeVisible();
    // Fresh numbers carry no stale note.
    expect(document.body.textContent).not.toContain("Last read");
  });

  it("notes when the shown limits are the last good read of a throttled provider", async () => {
    const stale: ServerProviderRateLimits = {
      primary: { usedPercent: 42, windowDurationMins: 300 },
      observedAt: minutesAgo(12),
      stale: true,
      staleReason: "rateLimited",
    };
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={stale}
        checkedAt={minutesAgo(1)}
        available
        account={account({ checkCliProxyRoute: false })}
      />,
    );
    await open();

    await expect.element(page.getByText("42% used")).toBeVisible();
    await expect
      .element(page.getByText("Last read 12m ago; the provider is limiting usage reads."))
      .toBeVisible();

    await mounted.rerender(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={{ ...stale, staleReason: "unreachable" }}
        checkedAt={minutesAgo(1)}
        available
        account={account({ checkCliProxyRoute: false })}
      />,
    );
    await expect
      .element(page.getByText("Last read 12m ago; the latest usage read failed."))
      .toBeVisible();
  });

  it("keeps realistic and long emails inside the popup", async () => {
    const usage = deriveContextWindowUsage([], "200k");
    mounted = await render(
      <ContextWindowMeter
        usage={usage}
        available
        account={account({ checkCliProxyRoute: false, email: "first.lastname@example.com" })}
      />,
    );
    await open();
    const email = page.getByRole("button", { name: "Toggle account email visibility" });
    await expect.element(email).toBeVisible();
    expect(insidePopupContent(email.element())).toBe(true);
    // The plan label keeps its full width instead of being squeezed by the email.
    const label = page.getByText("Claude Max Subscription").element();
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);

    await mounted.rerender(
      <ContextWindowMeter
        usage={usage}
        available
        account={account({
          checkCliProxyRoute: false,
          email: "a.very.long.mailbox.name.for.testing@subdomain.example.com",
        })}
      />,
    );
    await email.click();
    await expect
      .element(email)
      .toHaveTextContent("a.very.long.mailbox.name.for.testing@subdomain.example.com");
    expect(insidePopupContent(email.element())).toBe(true);
  });

  it("shows the hub's last account and quota instead of the instance's own limits", async () => {
    const readCliProxyHubs = serveHubs(async () => ({ hubs: [hub([instanceId])] }));
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();
    await expect.element(page.getByText("Last request:")).toBeVisible();
    await expect.element(page.getByText("· Max · 1m ago")).toBeVisible();
    await expect.element(page.getByText("Rotating across 2 accounts")).toBeVisible();
    await expect.element(page.getByText("42% used")).toBeVisible();
    await expect.element(page.getByText(/Pool of 2 accounts: 5h 26% used/)).toBeVisible();
    expect(document.body.textContent).not.toContain("current@example.com");
    expect(document.body.textContent).not.toContain("Short window");

    await page.getByRole("button", { name: "All accounts" }).click();
    expect(navigate).toHaveBeenCalledWith({
      to: "/statistics",
      search: expect.objectContaining({ view: "limits", environmentIds: [environmentId] }),
    });

    // Reopening within the reuse window shows the last read without asking the node again.
    await reopen();
    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();
    expect(readCliProxyHubs).toHaveBeenCalledOnce();
  });

  it("shows a Codex instance the hub's Codex accounts, not its Claude ones", async () => {
    const codexHub = hub([instanceId]);
    serveHubs(async () => ({
      hubs: [
        {
          ...codexHub,
          accounts: [
            ...codexHub.accounts,
            hubAccount({
              authIndex: "c",
              provider: "codex",
              email: "codex@example.com",
              lastUsedAt: minutesAgo(2),
              quota: {
                status: "ok",
                planType: "pro",
                checkedAt: new Date().toISOString(),
                windows: [{ id: "five_hour", usedPercent: 77, windowDurationMins: 300 }],
              },
            }),
          ],
        },
      ],
    }));
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        available
        account={account({ driver: ProviderDriverKind.make("codex"), displayName: "Codex Hub" })}
      />,
    );
    await open();

    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();
    await expect.element(page.getByText("77% used")).toBeVisible();
    expect(document.body.textContent).not.toContain("42% used");
  });

  it("shows a compact loading line until the hub read lands", async () => {
    let resolveRead: (result: CliProxyReadHubsResult) => void = () => undefined;
    serveHubs(
      () =>
        new Promise<CliProxyReadHubsResult>((resolve) => {
          resolveRead = resolve;
        }),
    );
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Checking CLIProxyAPI hubs…")).toBeVisible();
    resolveRead({ hubs: [hub([instanceId])] });
    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();
    await expect.element(page.getByText("Checking CLIProxyAPI hubs…")).not.toBeInTheDocument();
  });

  it("reports a routed hub that could not be read and an account whose quota failed", async () => {
    const failedQuota = hubAccount({
      authIndex: "a",
      email: "current@example.com",
      lastUsedAt: minutesAgo(1),
      quota: { status: "failed", message: "Anthropic returned 429.", windows: [] },
    });
    const responses = [
      { hubs: [hub([instanceId], { status: "error", error: "The hub is unreachable." })] },
      { hubs: [hub([instanceId], { accounts: [failedQuota] })] },
    ];
    serveHubs(async () => responses.shift()!);
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();
    await expect.element(page.getByText("The hub is unreachable.")).toBeVisible();
    expect(document.body.textContent).not.toContain("Short window");

    await reopenAfterReuseWindow();
    await expect.element(page.getByText("Anthropic returned 429.")).toBeVisible();
    await expect.element(page.getByText("Last request:")).toBeVisible();
  });

  it("keeps the instance's own limits when no hub routes it", async () => {
    serveHubs(async () => ({ hubs: [hub([])] }));
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Short window", { exact: true })).toBeVisible();
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("Checking"));
    expect(document.body.textContent).not.toContain("Via CLIProxyAPI");
  });

  it("leaves the frozen phone tier without account details or hub reads", async () => {
    await page.viewport(390, 844);
    const readCliProxyHubs = serveHubs(async () => ({ hubs: [hub([instanceId])] }));
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Short window", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Account", { exact: true })).not.toBeVisible();
    expect(readCliProxyHubs).not.toHaveBeenCalled();
  });

  it("offers Compact now where the provider compacts on its own, and only there", async () => {
    const onCompact = vi.fn(async () => {});
    const usage = deriveContextWindowUsage([], "200k");
    mounted = await render(
      <ContextWindowMeter usage={usage} available compactNow={{ blocker: null, onCompact }} />,
    );
    await open();
    // Usage that does not say the provider compacts on its own offers no action.
    expect(document.body.textContent).not.toContain("Automatically compacts");
    expect(document.body.textContent).not.toContain("Compact now");

    await mounted.rerender(
      <ContextWindowMeter
        usage={{ ...usage, compactsAutomatically: true }}
        available
        compactNow={{ blocker: null, onCompact }}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Compact now" })).toBeEnabled();
    await expect
      .element(page.getByText("Summarizes older context. The summary request itself uses tokens."))
      .toBeVisible();

    await mounted.rerender(
      <ContextWindowMeter usage={{ ...usage, compactsAutomatically: true }} available />,
    );
    await expect.element(page.getByRole("button", { name: "Compact now" })).not.toBeInTheDocument();
    expect(onCompact).not.toHaveBeenCalled();
  });

  it("disables Compact now with the reason while it cannot run", async () => {
    const onCompact = vi.fn(async () => {});
    mounted = await render(
      <ContextWindowMeter
        usage={{ ...deriveContextWindowUsage([], "200k"), compactsAutomatically: true }}
        available
        compactNow={{
          blocker: "Wait until the current turn finishes and the session is ready.",
          onCompact,
        }}
      />,
    );
    await open();

    await expect.element(page.getByRole("button", { name: "Compact now" })).toBeDisabled();
    await expect
      .element(page.getByText("Wait until the current turn finishes and the session is ready."))
      .toBeVisible();
    expect(onCompact).not.toHaveBeenCalled();
  });

  it("compacts once per click and shows it pending until the request settles", async () => {
    let settle: () => void = () => undefined;
    const onCompact = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    mounted = await render(
      <ContextWindowMeter
        usage={{ ...deriveContextWindowUsage([], "200k"), compactsAutomatically: true }}
        available
        compactNow={{ blocker: null, onCompact }}
      />,
    );
    await open();

    await page.getByRole("button", { name: "Compact now" }).click();
    const pending = page.getByRole("button", { name: "Compacting…" });
    await expect.element(pending).toBeDisabled();
    expect(onCompact).toHaveBeenCalledOnce();

    // Reopening the popup while the request is in flight keeps it pending.
    await reopen();
    await expect.element(page.getByRole("button", { name: "Compacting…" })).toBeDisabled();

    settle();
    await expect.element(page.getByRole("button", { name: "Compact now" })).toBeEnabled();
    expect(onCompact).toHaveBeenCalledOnce();
  });

  it("hands the pending state to the caller's reason once the request settles", async () => {
    const busy = "Wait until the current turn finishes and the session is ready.";
    const usage = { ...deriveContextWindowUsage([], "200k"), compactsAutomatically: true };
    let settle: () => void = () => undefined;
    const onCompact = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    mounted = await render(
      <ContextWindowMeter usage={usage} available compactNow={{ blocker: null, onCompact }} />,
    );
    await open();
    await page.getByRole("button", { name: "Compact now" }).click();
    // The caller holds the thread busy from the click until its session reports the turn.
    await mounted.rerender(
      <ContextWindowMeter usage={usage} available compactNow={{ blocker: busy, onCompact }} />,
    );
    await expect.element(page.getByRole("button", { name: "Compacting…" })).toBeDisabled();
    expect(document.body.textContent).not.toContain(busy);

    settle();
    await expect.element(page.getByRole("button", { name: "Compact now" })).toBeDisabled();
    await expect.element(page.getByText(busy)).toBeVisible();
    expect(onCompact).toHaveBeenCalledOnce();
  });

  it("leaves Compact now out of the frozen phone tier", async () => {
    await page.viewport(390, 844);
    mounted = await render(
      <ContextWindowMeter
        usage={{ ...deriveContextWindowUsage([], "200k"), compactsAutomatically: true }}
        available
        compactNow={{ blocker: null, onCompact: vi.fn(async () => {}) }}
      />,
    );
    await open();

    await expect.element(page.getByText("Automatically compacts", { exact: false })).toBeVisible();
    expect(document.body.textContent).not.toContain("Compact now");
  });

  it("treats a session the node refuses hub reads as having no hubs", async () => {
    const readCliProxyHubs = serveHubs(async () => {
      throw new AuthRpcError({
        message: "Only owner sessions can call server.readCliProxyHubs.",
        status: 403,
      });
    });
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        rateLimits={localRateLimits}
        available
        account={account()}
      />,
    );
    await open();

    await expect.element(page.getByText("Short window", { exact: true })).toBeVisible();
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("Checking"));
    expect(document.body.textContent).not.toContain("Couldn't read CLIProxyAPI hubs");
    // The answer is reused like any other read instead of asking again on every open.
    await reopen();
    expect(readCliProxyHubs).toHaveBeenCalledOnce();
  });

  it("blurs a last account named after its email", async () => {
    serveHubs(async () => ({
      hubs: [
        hub([instanceId], {
          accounts: [
            hubAccount({
              authIndex: "a",
              name: "claude-current@example.com.json",
              lastUsedAt: minutesAgo(1),
            }),
          ],
        }),
      ],
    }));
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        available
        account={account({ email: undefined })}
      />,
    );
    await open();

    await expect.element(page.getByText("Last request:")).toBeVisible();
    expect(document.body.textContent).not.toContain("current@example.com");
  });

  it("reports a failed hub read inline, drops the earlier hubs and retries on the next open", async () => {
    let failing = false;
    const readCliProxyHubs = serveHubs(async () => {
      if (failing) throw new Error("This action is unavailable for your role.");
      return { hubs: [hub([instanceId])] };
    });
    mounted = await render(
      <ContextWindowMeter
        usage={deriveContextWindowUsage([], "200k")}
        available
        account={account()}
      />,
    );
    await open();
    await expect.element(page.getByText("Via CLIProxyAPI · Home hub")).toBeVisible();

    failing = true;
    await reopenAfterReuseWindow();
    await expect
      .element(
        page.getByText("Couldn't read CLIProxyAPI hubs: This action is unavailable for your role."),
      )
      .toBeVisible();
    expect(document.body.textContent).not.toContain("Via CLIProxyAPI");

    await reopen();
    await vi.waitFor(() => expect(readCliProxyHubs).toHaveBeenCalledTimes(3));
  });
});
