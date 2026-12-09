import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findUsageFallbackAccount,
  providerUsageExhaustion,
  usageLimitStateFromServerRateLimits,
  usageLimitStateFromWindows,
} from "./providerUsageLimit.ts";

const NOW_MS = Date.parse("2026-10-04T10:00:00.000Z");
const hour = 3_600_000;

describe("usageLimitStateFromWindows", () => {
  it("needs every exhausted window to reset, so the latest reset wins", () => {
    expect(
      usageLimitStateFromWindows(
        [
          { exhausted: true, resetAtMs: NOW_MS + hour },
          { exhausted: true, resetAtMs: NOW_MS + 5 * hour },
          { exhausted: false, resetAtMs: NOW_MS + 9 * hour },
        ],
        NOW_MS,
      ),
    ).toEqual({ exhausted: true, resetAt: new Date(NOW_MS + 5 * hour).toISOString() });
  });

  it("reports an unknown reset when any exhausted window has none", () => {
    expect(
      usageLimitStateFromWindows(
        [
          { exhausted: true, resetAtMs: NOW_MS + hour },
          { exhausted: true, resetAtMs: null },
        ],
        NOW_MS,
      ),
    ).toEqual({ exhausted: true, resetAt: null });
  });

  it("is not exhausted without an exhausted window", () => {
    expect(usageLimitStateFromWindows([{ exhausted: false, resetAtMs: NOW_MS + hour }])).toEqual({
      exhausted: false,
      resetAt: null,
    });
  });

  it("drops windows that reset at or before now", () => {
    expect(
      usageLimitStateFromWindows(
        [
          { exhausted: true, resetAtMs: NOW_MS },
          { exhausted: true, resetAtMs: NOW_MS - hour },
        ],
        NOW_MS,
      ),
    ).toEqual({ exhausted: false, resetAt: null });
  });
});

describe("usageLimitStateFromServerRateLimits", () => {
  const seconds = (ms: number) => ms / 1000;

  it("reads the Claude five-hour and seven-day probe", () => {
    expect(
      usageLimitStateFromServerRateLimits(
        {
          primary: {
            usedPercent: 100,
            resetsAt: seconds(NOW_MS + 2 * hour),
            windowDurationMins: 300,
          },
          secondary: { usedPercent: 40, resetsAt: seconds(NOW_MS + 90 * hour) },
        },
        NOW_MS,
      ),
    ).toEqual({ exhausted: true, resetAt: new Date(NOW_MS + 2 * hour).toISOString() });
  });

  it("reads the Codex primary and secondary snapshot", () => {
    expect(
      usageLimitStateFromServerRateLimits(
        {
          primary: { usedPercent: 100, resetsAt: seconds(NOW_MS + hour) },
          secondary: { usedPercent: 100, resetsAt: seconds(NOW_MS + 30 * hour) },
        },
        NOW_MS,
      ),
    ).toEqual({ exhausted: true, resetAt: new Date(NOW_MS + 30 * hour).toISOString() });
    expect(usageLimitStateFromServerRateLimits(undefined, NOW_MS)).toEqual({
      exhausted: false,
      resetAt: null,
    });
    expect(
      usageLimitStateFromServerRateLimits(
        { primary: { usedPercent: 100, resetsAt: seconds(NOW_MS - hour) } },
        NOW_MS,
      ),
    ).toEqual({ exhausted: false, resetAt: null });
  });

  it("never treats re-served stale limits as exhausted", () => {
    const exhausted = {
      primary: { usedPercent: 100, resetsAt: seconds(NOW_MS + 2 * hour) },
      secondary: { usedPercent: 100, resetsAt: seconds(NOW_MS + 30 * hour) },
    };
    expect(
      usageLimitStateFromServerRateLimits(
        { ...exhausted, stale: true, staleReason: "rateLimited" },
        NOW_MS,
      ),
    ).toEqual({ exhausted: false, resetAt: null });
    expect(usageLimitStateFromServerRateLimits({ ...exhausted, stale: false }, NOW_MS)).toEqual({
      exhausted: true,
      resetAt: new Date(NOW_MS + 30 * hour).toISOString(),
    });
  });

  it("counts only the account-wide slots, not model-scoped windows", () => {
    expect(
      usageLimitStateFromServerRateLimits(
        {
          primary: { usedPercent: 40, resetsAt: seconds(NOW_MS + 2 * hour) },
          windows: [
            { id: "five_hour", usedPercent: 40, resetsAt: seconds(NOW_MS + 2 * hour) },
            {
              id: "seven_day_opus",
              scope: "Opus",
              usedPercent: 100,
              resetsAt: seconds(NOW_MS + 30 * hour),
            },
          ],
        },
        NOW_MS,
      ),
    ).toEqual({ exhausted: false, resetAt: null });
  });
});

function provider(
  instanceId: string,
  driver: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    status: "ready",
    availability: "available",
    auth: { status: "authenticated" },
    models: [
      {
        slug: "claude-sonnet-4-5",
        name: "Sonnet",
        aliases: ["sonnet"],
        isCustom: false,
        capabilities: null,
      },
    ],
    ...overrides,
  } as ServerProvider;
}

const fullUntil = (resetMs: number, stale = false) =>
  ({
    primary: { usedPercent: 100, resetsAt: resetMs / 1000 },
    ...(stale ? { stale: true } : {}),
  }) as const;

describe("providerUsageExhaustion", () => {
  it("counts a full window until its reset, re-served or fresh", () => {
    const reset = NOW_MS + hour;
    expect(providerUsageExhaustion({ rateLimits: fullUntil(reset, true) }, NOW_MS)).toEqual({
      exhausted: true,
      resetAt: new Date(reset).toISOString(),
    });
    expect(providerUsageExhaustion({ rateLimits: fullUntil(reset) }, reset + 1).exhausted).toBe(
      false,
    );
    // Missing usage is unknown, never full.
    expect(providerUsageExhaustion({}, NOW_MS).exhausted).toBe(false);
  });
});

describe("findUsageFallbackAccount", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-4-5",
    options: [{ id: "effort", value: "high" }],
  };
  const find = (providers: ReadonlyArray<ServerProvider>, exclude: ReadonlyArray<string> = []) =>
    findUsageFallbackAccount({
      driver: ProviderDriverKind.make("claudeAgent"),
      selection,
      providers,
      nowMs: NOW_MS,
      excludeInstanceIds: new Set(exclude),
    })?.selection ?? null;

  it("takes the first other account of the same driver with usage left, keeping the model", () => {
    expect(
      find([
        provider("claudeAgent", "claudeAgent", { rateLimits: fullUntil(NOW_MS + hour) }),
        provider("codex", "codex", {
          models: [{ slug: "claude-sonnet-4-5", name: "x", isCustom: false, capabilities: null }],
        }),
        provider("claude-full", "claudeAgent", { rateLimits: fullUntil(NOW_MS + hour, true) }),
        provider("claude-off", "claudeAgent", { enabled: false }),
        provider("claude-signed-out", "claudeAgent", { auth: { status: "unauthenticated" } }),
        provider("claude-no-model", "claudeAgent", {
          models: [{ slug: "opus", name: "Opus", isCustom: false, capabilities: null }],
        }),
        provider("claude-work", "claudeAgent"),
        provider("claude-spare", "claudeAgent"),
      ]),
    ).toEqual({ ...selection, instanceId: "claude-work" });
  });

  it("matches a model alias, honours exclusions and never crosses drivers", () => {
    expect(
      findUsageFallbackAccount({
        driver: ProviderDriverKind.make("claudeAgent"),
        selection: { ...selection, model: "sonnet" },
        providers: [provider("claude-work", "claudeAgent")],
        nowMs: NOW_MS,
      })?.selection.instanceId,
    ).toBe("claude-work");
    expect(find([provider("claude-work", "claudeAgent")], ["claude-work"])).toBeNull();
    expect(find([provider("codex", "codex")])).toBeNull();
  });

  it("skips an instance signed in to the same account as the limited one", () => {
    const signedIn = (email: string, planType?: string) => ({
      auth: { status: "authenticated" as const, email },
      ...(planType ? { rateLimits: { planType } } : {}),
    });
    const source = provider("claudeAgent", "claudeAgent", signedIn("me@example.com", "max"));
    expect(
      find([source, provider("claude-twin", "claudeAgent", signedIn("ME@example.com"))]),
    ).toBeNull();
    expect(
      find([source, provider("claude-team", "claudeAgent", signedIn("me@example.com", "team"))])
        ?.instanceId,
    ).toBe("claude-team");
    expect(
      find([source, provider("claude-work", "claudeAgent", signedIn("work@example.com"))])
        ?.instanceId,
    ).toBe("claude-work");
  });
});
