import type { ServerConfig } from "@ryco/contracts";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";
import { REDACTED_SETTING_SECRET } from "@ryco/shared/settingsSecrets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { NOW } from "../../../test/support/chatsHost.ts";
import {
  LAPTOP,
  pageOf,
  startSettingsHost,
  STUDIO,
  type SettingsHost,
} from "../../../test/support/settingsHost.ts";
import { testNodeConfig } from "./model/newTaskDefaults.testSupport.ts";

let host: SettingsHost;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = await startSettingsHost();
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
});

const withProviders = (config: ServerConfig): ServerConfig => ({
  ...config,
  providers: testNodeConfig().providers,
});
const about = (page: Parameters<typeof pageOf>[0], instanceId?: string) =>
  pageOf(page, { environmentId: STUDIO, ...(instanceId === undefined ? {} : { instanceId }) });
const prompt = (texts: ReadonlyArray<string>, isOn = false) =>
  ({ kind: "prompt", texts, isOn }) as const;

describe("a machine's system page", () => {
  it("says what runs there, and changes it for an owner", async () => {
    host.addMachine(STUDIO, "Studio", "owner");
    const page = host.openPage(about("machine-system"));
    expect(page.read().state.title).toBe("System");
    expect(page.row("version").value).toBe("0.0.0-test");
    expect(page.row("projects").value).toBe("0");
    const { isOn } = page.row("lower-priority").control as { readonly isOn: boolean };
    await host.change(about("machine-system"), "lower-priority", { kind: "switch", isOn: !isOn });
    expect(host.updateSettings).toHaveBeenCalledWith({ lowerAgentProcessPriority: !isOn });
  });

  it("shows a client everything and lets it change nothing", async () => {
    host.addMachine(STUDIO, "Studio", "client");
    const page = host.openPage(about("machine-system"));
    expect(page.row("read-only").label).toMatch(/owner/);
    expect(page.row("lower-priority").isEnabled).toBe(false);
    await expect(
      host.change(about("machine-system"), "lower-priority", { kind: "switch", isOn: true }),
    ).resolves.toMatchObject({ error: { code: "not-offered" } });
    expect(host.updateSettings).not.toHaveBeenCalled();
  });

  it("keeps what it last knew while the machine is away", () => {
    host.addMachine(STUDIO, "Studio", "owner");
    host.setConnected(STUDIO, false);
    const page = host.openPage(about("machine-system"));
    expect(page.row("version").value).toBe("0.0.0-test");
    expect(page.row("read-only").label).toMatch(/Reconnect/);
  });
});

describe("a machine's work page", () => {
  it("refuses a branch prefix Git would, and keeps what was typed out of the machine", async () => {
    host.addMachine(STUDIO, "Studio", "owner");
    host.openPage(about("machine-work"));
    await expect(
      host.change(about("machine-work"), "branch-prefix", prompt(["not a..branch"])),
    ).resolves.toMatchObject({ error: { message: "Not a valid Git branch name." } });
    expect(host.updateSettings).not.toHaveBeenCalled();
  });
});

describe("a machine's providers", () => {
  it("lists each with its state and opens its page", () => {
    host.addMachine(STUDIO, "Studio", "owner", withProviders);
    const page = host.openPage(about("machine-providers"));
    expect(page.read().state.canRefresh).toBe(true);
    expect(page.row("codex").control).toEqual({
      kind: "open",
      target: { kind: "provider", environmentId: STUDIO, instanceId: "codex" },
    });
  });

  it("never sends a stored secret to the app", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withProviders);
    const reference = about("machine-provider", "codex");
    const page = host.openPage(reference);
    await host.change(reference, "add-variable", prompt(["API_KEY", "s3cret-value"], true));
    const patch = JSON.stringify(host.updateSettings.mock.calls);
    expect(patch).toContain("API_KEY");
    expect(JSON.stringify(page.read())).not.toContain("s3cret-value");
  });

  it("keeps a sign-in stored inside a URL until it is replaced or cleared", async () => {
    host.addMachine(STUDIO, "Studio", "owner", (config) => ({
      ...withProviders(config),
      settings: {
        ...config.settings,
        providerInstances: {
          [ProviderInstanceId.make("open")]: {
            driver: ProviderDriverKind.make("opencode"),
            config: { serverUrl: `https://${REDACTED_SETTING_SECRET}@open.example.test` },
          },
        },
      },
    }));
    const reference = about("machine-provider", "open");
    const page = host.openPage(reference);
    expect(page.row("field.serverUrl")).toMatchObject({
      value: "https://•••@open.example.test",
      control: { removeLabel: "Clear", fields: [{ text: "" }] },
    });
    await host.change(reference, "field.serverUrl", prompt([""]));
    expect(host.updateSettings).not.toHaveBeenCalled();
    await host.change(reference, "field.serverUrl", { kind: "tap" });
    expect(host.updateSettings).toHaveBeenCalledOnce();
    expect(JSON.stringify(host.updateSettings.mock.calls)).not.toContain("open.example.test");
  });

  it("refuses a name that is too long", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withProviders);
    const reference = about("machine-provider", "codex");
    host.openPage(reference);
    await expect(host.change(reference, "name", prompt(["x".repeat(121)]))).resolves.toMatchObject({
      error: { message: "At most 120 characters." },
    });
    expect(host.updateSettings).not.toHaveBeenCalled();
  });

  it("says so when the provider is gone", () => {
    host.addMachine(STUDIO, "Studio", "owner", withProviders);
    expect(host.openPage(about("machine-provider", "nope")).ids()).toEqual(["missing"]);
  });
});

describe("Update everything", () => {
  const UPDATES = pageOf("updates");
  it("names every connected machine and asks nothing of one this phone may not change", () => {
    host.addMachine(STUDIO, "Studio", "client");
    host.addMachine(LAPTOP, "Laptop", "client");
    const page = host.openPage(UPDATES);
    expect(page.read().state.title).toBe("Update everything");
    expect(page.row("update-everything").isEnabled).toBe(false);
    expect(page.ids().some((id) => id.endsWith(".update"))).toBe(false);
  });
});

describe("the Hub's page", () => {
  const HUB = pageOf("hub");
  it("keeps an address that is no Hub's out, and says why", async () => {
    const page = host.openPage(HUB);
    expect(page.row("domain")).toMatchObject({ value: "Not configured", isEnabled: false });
    // Only once it is known which Hub was saved.
    await vi.waitFor(() => expect(page.row("domain").isEnabled).toBe(true));
    await expect(
      host.change(HUB, "domain", prompt(["http://hub.example.test/path"])),
    ).resolves.toMatchObject({ error: { code: "failed" } });
    expect(page.row("domain").value).toBe("Not configured");
  });
});
