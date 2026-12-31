import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type EnvironmentApi,
  type ServerConfig,
} from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import {
  __resetClientSettingsPersistenceForTests,
  replaceClientSettingsSnapshot,
  setClientSettingsHydrated,
} from "../../hooks/clientSettingsStore";
import { DEFAULT_CLIENT_SETTINGS } from "@ryco/contracts/settings";
import {
  usageLimitBannerItem,
  useUsageLimitPause,
  type UsageLimitBannerThread,
} from "./usageLimitBanner";

const ENVIRONMENT_ID = EnvironmentId.make("environment-usage-limit");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const SERVER_CONFIG = {
  settings: { autoResumeLimitedThreads: false },
  environment: { capabilities: { usageLimitRecovery: true, threadSnooze: true } },
} as unknown as ServerConfig;
const SNOOZE_ELIGIBILITY = { canSnooze: true };

function limitedThread(
  id: string,
  options: { readonly resetPassed?: boolean } = {},
): UsageLimitBannerThread {
  const now = Date.now();
  const resetAt = options.resetPassed ? now - 30_000 : now + 3_600_000;
  return {
    id: ThreadId.make(id),
    title: id,
    modelSelection: { instanceId: CLAUDE, model: "claude-sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
    snoozedUntil: null,
    usageLimit: {
      limitId: `usage-limit:${id}:turn-1`,
      provider: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: CLAUDE,
      turnId: TurnId.make("turn-1"),
      message: "Claude usage limit reached.",
      limitedAt: new Date(now - 60_000).toISOString(),
      resetAt: new Date(resetAt).toISOString(),
      autoResume: null,
      updatedAt: new Date(now - 60_000).toISOString(),
    },
  };
}

function Banner(props: { readonly thread: UsageLimitBannerThread }) {
  const pause = useUsageLimitPause({
    thread: props.thread,
    environmentId: ENVIRONMENT_ID,
    serverConfig: SERVER_CONFIG,
    dispatchAllowed: true,
    snoozeEligibility: SNOOZE_ELIGIBILITY,
  });
  if (!pause) return <div data-testid="usage-limit-none" />;
  const item = usageLimitBannerItem(pause);
  return (
    <div data-testid="usage-limit-banner">
      <p>{item.title}</p>
      <p>{item.description}</p>
      <div data-testid="usage-limit-actions">{item.actions}</div>
    </div>
  );
}

function snoozeButton(): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (candidate) => candidate.textContent === "Snooze until reset",
  );
  if (!button) throw new Error("Snooze until reset is not offered.");
  return button;
}

describe("useUsageLimitPause", () => {
  // Settings another file saved in this origin's storage must not replace the ones a test sets.
  beforeEach(() => setClientSettingsHydrated(true));

  afterEach(() => {
    __resetEnvironmentApiOverridesForTests();
    __resetClientSettingsPersistenceForTests();
  });

  it("explains a limit that stops the thread in one line, without actions, while warnings are off", async () => {
    replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, usageLimitWarnings: false });
    const screen = await render(<Banner thread={limitedThread("thread-compact")} />);
    try {
      await expect.element(screen.getByText("Claude usage limit reached")).toBeVisible();
      await expect.element(screen.getByText(/^Resets /)).toBeVisible();
      expect(screen.container.querySelectorAll("button")).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it("hides the banner after the reset while warnings are off, and shows it while they are on", async () => {
    const thread = limitedThread("thread-reset", { resetPassed: true });
    replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, usageLimitWarnings: false });
    const screen = await render(<Banner thread={thread} />);
    try {
      await expect.element(screen.getByTestId("usage-limit-none")).toBeInTheDocument();
      replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, usageLimitWarnings: true });
      await screen.rerender(<Banner thread={{ ...thread }} />);
      await expect.element(screen.getByText("Usage limit reset")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Resume now" })).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a newer thread's action pending when one from before a thread switch settles", async () => {
    const settles: Array<() => void> = [];
    const dispatchCommand = vi.fn(
      () =>
        new Promise<{ sequence: number }>((resolve) => {
          settles.push(() => resolve({ sequence: 1 }));
        }),
    );
    __setEnvironmentApiOverrideForTests(ENVIRONMENT_ID, {
      orchestration: { dispatchCommand },
    } as unknown as EnvironmentApi);

    const first = limitedThread("thread-first");
    const second = limitedThread("thread-second");
    const screen = await render(<Banner thread={first} />);

    try {
      snoozeButton().click();
      await vi.waitFor(() => expect(snoozeButton().disabled).toBe(true));

      // ChatView keeps the hook across thread switches.
      await screen.rerender(<Banner thread={second} />);
      expect(snoozeButton().disabled).toBe(false);
      snoozeButton().click();
      await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledTimes(2));
      expect(snoozeButton().disabled).toBe(true);

      // The first thread's snooze settles: the second's is still in flight.
      settles[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(snoozeButton().disabled).toBe(true);

      settles[1]?.();
      await vi.waitFor(() => expect(snoozeButton().disabled).toBe(false));
    } finally {
      await screen.unmount();
    }
  });
});
