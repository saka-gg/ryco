import { describe, expect, it } from "vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@ryco/contracts";

import {
  moveUsageFallbackProvider,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "./usageFallbackSettings.ts";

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

const providers = [
  provider("claudeAgent", "claudeAgent", "Claude"),
  provider("codex", "codex", "Codex"),
  provider("grok", "grok", "Grok"),
];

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
