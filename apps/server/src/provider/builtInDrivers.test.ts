import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId } from "@ryco/contracts";

import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import { deriveProviderInstanceConfigMap } from "./Layers/ProviderInstanceRegistryHydration.ts";
import { AGENT_CONTROL_PROVIDER_SUPPORT } from "../agentControl/ProviderInjection.ts";

describe("BUILT_IN_DRIVERS", () => {
  it("registers only Grok Build under the existing cursor id", () => {
    const build = BUILT_IN_DRIVERS.find((driver) => driver.driverKind === "cursor");
    expect(build?.metadata).toMatchObject({
      displayName: "Grok Build",
      supportsMultipleInstances: true,
      agentControl: AGENT_CONTROL_PROVIDER_SUPPORT.cursor,
    });
    expect(build?.defaultConfig()).toMatchObject({ enabled: false, apiEndpoint: "" });
    expect(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === "grok")).toBe(false);
  });

  it("advertises the audited Agent Control support matrix in driver metadata", () => {
    const decisions = Object.fromEntries(
      BUILT_IN_DRIVERS.map((driver) => [driver.driverKind, driver.metadata.agentControl]),
    );
    expect(decisions).toMatchObject({
      codex: AGENT_CONTROL_PROVIDER_SUPPORT.codex,
      claudeAgent: AGENT_CONTROL_PROVIDER_SUPPORT.claudeAgent,
      cursor: AGENT_CONTROL_PROVIDER_SUPPORT.cursor,
      copilot: AGENT_CONTROL_PROVIDER_SUPPORT.copilot,
      opencode: AGENT_CONTROL_PROVIDER_SUPPORT.opencode,
      pi: AGENT_CONTROL_PROVIDER_SUPPORT.pi,
    });
  });

  it("registers Pi, off by default, with Agent Control through its extension", () => {
    const pi = BUILT_IN_DRIVERS.find((driver) => driver.driverKind === "pi");

    expect(pi?.metadata.displayName).toBe("Pi");
    expect(pi?.metadata.agentControl).toMatchObject({
      supported: true,
      http: "native",
      stdio: "unsupported",
      credentialIsolation: "scoped-header",
    });
    expect(pi?.defaultConfig()).toEqual({ enabled: false, binaryPath: "pi", customModels: [] });
  });

  it("keeps cursor settings and skips the retired CLI when hydrating defaults", () => {
    const instances = deriveProviderInstanceConfigMap(DEFAULT_SERVER_SETTINGS);
    expect(instances[ProviderInstanceId.make("cursor")]).toEqual({
      driver: "cursor",
      config: DEFAULT_SERVER_SETTINGS.providers.cursor,
    });
    expect(instances[ProviderInstanceId.make("grok")]).toBeUndefined();
  });
});
