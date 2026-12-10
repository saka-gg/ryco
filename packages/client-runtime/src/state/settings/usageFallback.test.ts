import { describe, expect, it } from "vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@ryco/contracts";

import type { NewDraftUsageFallback } from "./projectPreferences.ts";
import {
  describeNewDraftUsageFallback,
  moveUsageFallbackProvider,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "./usageFallback.ts";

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
  models: [
    { slug: "claude-sonnet-4-5", name: "Sonnet 4.5", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});

const providers = [
  provider("claudeAgent", "claudeAgent", "Claude"),
  provider("codex", "codex", "Codex"),
  provider("grok", "grok", "Grok"),
];
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-5" };
const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4", options: [] };
const resetAt = "2026-10-04T12:00:00.000Z";

describe("describeNewDraftUsageFallback", () => {
  const base = { from: claude, resetAt, skipped: [] };

  it("offers another provider, says until when, and what was skipped", () => {
    const fallback: NewDraftUsageFallback = {
      ...base,
      kind: "provider",
      action: "offered",
      to: codex,
      skipped: [
        { instanceId: ProviderInstanceId.make("grok"), reason: "signed-out", resetAt: null },
      ],
    };
    const copy = describeNewDraftUsageFallback(fallback, providers, "en-GB");
    expect(copy.title).toBe("Claude · Sonnet 4.5 is out of usage");
    expect(copy.description).toMatch(/^It resets .+\. No other Claude account has usage left; /);
    expect(copy.description).toContain("Codex · GPT-5.4 has.");
    expect(copy.description).toContain("Skipped: Grok (signed out).");
    expect(copy.action).toEqual({ label: "Use Codex · GPT-5.4", selection: codex });
    expect(copy.shownForInstanceId).toBe("claudeAgent");
  });

  it("offers the default back after a switch and shows on the new instance", () => {
    const copy = describeNewDraftUsageFallback(
      { ...base, resetAt: null, kind: "provider", action: "switched", to: codex },
      providers,
    );
    expect(copy.description).toBe(
      "No other Claude account has usage left, so this thread uses Codex · GPT-5.4. Its reset time is unknown.",
    );
    expect(copy.action?.label).toBe("Use Claude · Sonnet 4.5 anyway");
    expect(copy.shownForInstanceId).toBe("codex");
  });

  it("says plainly when nothing else can take the thread", () => {
    const copy = describeNewDraftUsageFallback(
      {
        ...base,
        kind: "provider",
        action: "none",
        to: null,
        skipped: [
          { instanceId: ProviderInstanceId.make("codex"), reason: "out-of-usage", resetAt: null },
        ],
      },
      providers,
    );
    expect(copy.action).toBeNull();
    expect(copy.description).toContain("No other provider with usage left can take this thread.");
    expect(copy.description).toContain("Skipped: Codex (out of usage).");
  });
});

describe("fallback provider order", () => {
  const value = {
    order: [ProviderInstanceId.make("grok"), ProviderInstanceId.make("gone")],
    excluded: [],
  };

  it("lists the saved order first, then the node's order, without unknown instances", () => {
    expect(usageFallbackProviderRows(providers, value).map((row) => row.instanceId)).toEqual([
      "grok",
      "claudeAgent",
      "codex",
    ]);
  });

  it("moves a row and saves the whole order; excluding keeps the order", () => {
    const rows = usageFallbackProviderRows(providers, value);
    const moved = moveUsageFallbackProvider(rows, value, ProviderInstanceId.make("codex"), -1);
    expect(moved.order).toEqual(["grok", "codex", "claudeAgent"]);
    expect(moveUsageFallbackProvider(rows, value, ProviderInstanceId.make("grok"), -1)).toBe(value);
    const excluded = setUsageFallbackProviderExcluded(moved, ProviderInstanceId.make("grok"), true);
    expect(excluded).toEqual({ order: moved.order, excluded: ["grok"] });
    expect(
      setUsageFallbackProviderExcluded(excluded, ProviderInstanceId.make("grok"), false).excluded,
    ).toEqual([]);
  });
});
