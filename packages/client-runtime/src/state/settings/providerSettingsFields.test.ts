import { describe, expect, it } from "vite-plus/test";
import { REDACTED_SETTING_SECRET } from "@ryco/shared/settingsSecrets";

import { getProviderDriverDefinition } from "./providerDrivers.ts";
import {
  deriveProviderSettingsFields,
  nextProviderConfigWithFieldValue,
  providerSettingsTextFieldDisplay,
  readProviderConfigBoolean,
  readProviderConfigString,
} from "./providerSettingsFields.ts";

describe("provider settings fields", () => {
  it("derives visible provider config fields from the client definition schema", () => {
    const codex = getProviderDriverDefinition("codex");

    expect(codex).toBeDefined();
    expect(deriveProviderSettingsFields(codex!).map((field) => field.key)).toEqual([
      "binaryPath",
      "homePath",
      "shadowHomePath",
      "apiBaseUrl",
      "apiKey",
    ]);
  });

  it("sources labels and descriptions from schema annotations", () => {
    const opencode = getProviderDriverDefinition("opencode");
    expect(opencode).toBeDefined();

    const serverPassword = deriveProviderSettingsFields(opencode!).find(
      (field) => field.key === "serverPassword",
    );

    expect(serverPassword).toMatchObject({
      label: "Server password",
      description: "Stored in plain text on disk.",
      control: "password",
    });
  });

  it("derives a select with its choices and default from the schema", () => {
    const claude = getProviderDriverDefinition("claudeAgent");
    expect(claude).toBeDefined();
    const fields = deriveProviderSettingsFields(claude!);

    expect(fields.map((field) => field.key)).toEqual([
      "binaryPath",
      "homePath",
      "autoCompact",
      "autoCompactWindow",
      "steerDelivery",
      "launchArgs",
    ]);
    expect(fields.find((field) => field.key === "autoCompact")).toEqual({
      key: "autoCompact",
      control: "select",
      label: "Automatic compaction",
      clearWhenEmpty: "omit",
      options: [
        { value: "ryco", label: "At 80% between turns (Ryco)" },
        { value: "claudeCode", label: "When Claude Code decides" },
      ],
      defaultStringValue: "ryco",
    });
    expect(fields.find((field) => field.key === "autoCompactWindow")).toMatchObject({
      control: "text",
      label: "Compact within (tokens)",
    });
    expect(fields.find((field) => field.key === "steerDelivery")).toMatchObject({
      control: "select",
      label: "Steered messages",
      options: [
        { value: "nextStep", label: "Join at the next step" },
        { value: "now", label: "Interrupt the current step" },
      ],
      defaultStringValue: "nextStep",
    });
  });

  it("stores a non-default select choice and omits the default", () => {
    const claude = getProviderDriverDefinition("claudeAgent");
    const autoCompact = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "autoCompact",
    )!;

    expect(
      nextProviderConfigWithFieldValue({ launchArgs: "--chrome" }, autoCompact, "claudeCode"),
    ).toEqual({ launchArgs: "--chrome", autoCompact: "claudeCode" });
    expect(
      nextProviderConfigWithFieldValue(
        { launchArgs: "--chrome", autoCompact: "claudeCode" },
        autoCompact,
        "ryco",
      ),
    ).toEqual({ launchArgs: "--chrome" });
    expect(
      nextProviderConfigWithFieldValue({ autoCompact: "claudeCode" }, autoCompact, "ryco"),
    ).toBeUndefined();
  });

  it("exposes a single Grok Build SDK provider without a CLI path", () => {
    expect(getProviderDriverDefinition("grok")).toBeUndefined();
    const grok = getProviderDriverDefinition("cursor");

    expect(grok).toMatchObject({ label: "Grok Build", badgeLabel: "Early Access" });
    expect(deriveProviderSettingsFields(grok!).map((field) => field.key)).not.toContain(
      "binaryPath",
    );
  });

  it("exposes ACP Registry without editable installation identity fields", () => {
    const registry = getProviderDriverDefinition("acpRegistry");

    expect(registry).toMatchObject({ label: "ACP Registry" });
    // Installation identity must come from the explicit verified install flow.
    expect(deriveProviderSettingsFields(registry!)).toEqual([]);
  });

  it("preserves unknown config keys while omitting empty configurable fields", () => {
    const opencode = getProviderDriverDefinition("opencode");
    expect(opencode).toBeDefined();

    const serverUrl = deriveProviderSettingsFields(opencode!).find(
      (field) => field.key === "serverUrl",
    );
    expect(serverUrl).toBeDefined();

    const next = nextProviderConfigWithFieldValue(
      { forkOwned: 1, serverUrl: "http://127.0.0.1:4096" },
      serverUrl!,
      "",
    );

    expect(next).toEqual({ forkOwned: 1 });
  });

  it("reads non-string config values as blank strings", () => {
    expect(readProviderConfigString({ binaryPath: 123 }, "binaryPath")).toBe("");
  });

  it("omits false boolean fields when clearWhenEmpty is omit", () => {
    const next = nextProviderConfigWithFieldValue(
      { forkOwned: 1, experimental: true },
      {
        key: "experimental",
        control: "switch",
        label: "Experimental",
        clearWhenEmpty: "omit",
        defaultBooleanValue: false,
      },
      false,
    );

    expect(next).toEqual({ forkOwned: 1 });
  });

  it("omits true boolean fields when true is the default", () => {
    const next = nextProviderConfigWithFieldValue(
      { forkOwned: 1, experimental: false },
      {
        key: "experimental",
        control: "switch",
        label: "Experimental",
        clearWhenEmpty: "omit",
        defaultBooleanValue: true,
      },
      true,
    );

    expect(next).toEqual({ forkOwned: 1 });
  });

  it("stores false boolean fields when true is the default", () => {
    const next = nextProviderConfigWithFieldValue(
      undefined,
      {
        key: "experimental",
        control: "switch",
        label: "Experimental",
        clearWhenEmpty: "omit",
        defaultBooleanValue: true,
      },
      false,
    );

    expect(next).toEqual({ experimental: false });
  });

  it("preserves false boolean fields when clearWhenEmpty is persist", () => {
    const next = nextProviderConfigWithFieldValue(
      undefined,
      {
        key: "experimental",
        control: "switch",
        label: "Experimental",
        clearWhenEmpty: "persist",
      },
      false,
    );

    expect(next).toEqual({ experimental: false });
  });

  it("reads non-boolean config values as false booleans", () => {
    expect(readProviderConfigBoolean({ experimental: "true" }, "experimental")).toBe(false);
  });

  it("reads missing boolean config values from the supplied default", () => {
    expect(readProviderConfigBoolean({}, "experimental", true)).toBe(true);
  });

  it("shows a saved secret as configured without exposing its marker", () => {
    expect(
      providerSettingsTextFieldDisplay({ control: "password" }, REDACTED_SETTING_SECRET),
    ).toEqual({ inputValue: "", savedSecret: true, hiddenCredentials: false });
    expect(providerSettingsTextFieldDisplay({ control: "password" }, "")).toEqual({
      inputValue: "",
      savedSecret: false,
      hiddenCredentials: false,
    });
    expect(providerSettingsTextFieldDisplay({ control: "password" }, "typed")).toEqual({
      inputValue: "typed",
      savedSecret: false,
      hiddenCredentials: false,
    });
    const url = `http://${REDACTED_SETTING_SECRET}:${REDACTED_SETTING_SECRET}@127.0.0.1:4096/`;
    expect(providerSettingsTextFieldDisplay({ control: "text" }, url)).toEqual({
      inputValue: url,
      savedSecret: false,
      hiddenCredentials: true,
    });
  });
});
