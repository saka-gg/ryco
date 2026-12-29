import { EnvironmentId, type ServerConfig } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterAgentControlSyncEnvironmentIds,
  readAgentControlEnabled,
  readAgentControlQueueOpen,
} from "./agentControlSyncGate";

const primary = EnvironmentId.make("primary");
const saved = EnvironmentId.make("saved");
const unknown = EnvironmentId.make("unknown");

function configWithAgentControl(enabled: boolean, connectedApps = false): ServerConfig {
  return {
    settings: { agentControl: { enabled }, hubApps: { enabled: connectedApps } },
  } as unknown as ServerConfig;
}

describe("Agent Control sync gate", () => {
  it("reads the flag only from a known config", () => {
    expect(readAgentControlEnabled(null)).toBeNull();
    expect(readAgentControlEnabled(undefined)).toBeNull();
    expect(readAgentControlEnabled(configWithAgentControl(false))).toBe(false);
    expect(readAgentControlEnabled(configWithAgentControl(true))).toBe(true);
  });

  // A connected app that asks first waits in this queue, Agent Control on or not.
  it("opens the queue for either feature, and automations for Agent Control alone", () => {
    expect(readAgentControlQueueOpen(null)).toBeNull();
    expect(readAgentControlQueueOpen(configWithAgentControl(false))).toBe(false);
    expect(readAgentControlQueueOpen(configWithAgentControl(true))).toBe(true);
    expect(readAgentControlQueueOpen(configWithAgentControl(false, true))).toBe(true);
    expect(readAgentControlEnabled(configWithAgentControl(false, true))).toBe(false);
  });

  it("skips only environments whose own config disables the feature", () => {
    const disabled = new Set<EnvironmentId>([saved]);
    expect(
      filterAgentControlSyncEnvironmentIds({
        environmentIds: [primary, saved, unknown],
        isDisabled: (environmentId) => disabled.has(environmentId),
      }),
    ).toEqual([primary, unknown]);
  });
});
