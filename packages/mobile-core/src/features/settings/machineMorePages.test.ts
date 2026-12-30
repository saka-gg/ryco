import type { AcpRegistryAgent, ServerConfig } from "@ryco/contracts";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";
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

const agent = (patch: Partial<AcpRegistryAgent> = {}): AcpRegistryAgent => ({
  id: "goose",
  version: "1.2.3",
  name: "Goose",
  description: "Works on its own.",
  license: "Apache-2.0",
  installable: true,
  installed: false,
  ...patch,
});

const searchAcpRegistry = vi.fn(async (_input: { readonly query: string }) => ({
  agents: [agent()],
}));
const installAcpRegistry = vi.fn(async (input: { readonly agentId: string }) => ({
  ...input,
  version: "1.2.3",
  sha256: "0".repeat(64),
}));
const getAcpRegistryAuthMethods = vi.fn(async (): Promise<ReadonlyArray<object>> => []);
const authenticateAcpRegistry = vi.fn(async () => ({ authenticated: true }));

const STORE = { key: "a".repeat(64), label: "~/.codex", isDefault: true, instanceIds: ["codex"] };
const found = (key: string, patch: object = {}) => ({
  key,
  source: "codex",
  title: `Conversation ${key}`,
  cwd: "/code/demo",
  archived: false,
  messageCount: 2,
  importedThreadId: null,
  quarantined: false,
  ...patch,
});
const sessionImport = {
  sources: vi.fn(async () => [STORE]),
  discover: vi.fn(async (_input: object) => ({
    items: [found("one"), found("two", { quarantined: true })],
    nextOffset: null,
    notices: [],
  })),
  run: vi.fn(async (_input: object) => ({ threadId: "thread", alreadyImported: false })),
  reconcile: vi.fn(async () => ({
    state: "unique",
    candidates: [{ id: "copy", messageCount: 2 }],
    nextCursor: null,
    adoptionToken: "token",
    notice: "One copy matches.",
  })),
  adopt: vi.fn(async () => ({ threadId: "adopted", alreadyImported: true })),
};

let host: SettingsHost;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.clearAllMocks();
  host = await startSettingsHost({
    server: {
      searchAcpRegistry,
      installAcpRegistry,
      getAcpRegistryAuthMethods,
      authenticateAcpRegistry,
    },
    api: { sessionImport },
  });
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
});

const about = (
  page: Parameters<typeof pageOf>[0],
  of: { instanceId?: string; itemId?: string } = {},
) => pageOf(page, { environmentId: STUDIO, ...of });
const withAgent =
  (config: Record<string, unknown>) =>
  (known: ServerConfig): ServerConfig => ({
    ...known,
    settings: {
      ...known.settings,
      providerInstances: {
        [ProviderInstanceId.make("demo")]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          config,
        },
      },
    },
  });
const text = (value: string) => ({ kind: "text", text: value }) as const;
const choose = (choice: string) => ({ kind: "choose", choice }) as const;

describe("the ACP registry of a machine", () => {
  it("asks before it installs an agent, and adds a provider for it", async () => {
    host.addMachine(STUDIO, "Studio", "owner");
    const reference = about("machine-acp-agent");
    const page = host.openPage(reference);
    await vi.waitFor(() => page.row("agent.goose"));
    expect(page.row("agent.goose")).toMatchObject({
      value: "Install 1.2.3",
      confirm: { title: "Install Goose?", message: expect.stringMatching(/machine’s permissions/) },
    });
    await expect(host.tap(reference, "agent.goose")).resolves.toMatchObject({
      value: { isDone: true },
    });
    expect(installAcpRegistry).toHaveBeenCalledWith({ agentId: "goose", version: "1.2.3" });
    expect(JSON.stringify(host.updateSettings.mock.calls)).toContain(
      '"config":{"agentId":"goose","version":"1.2.3"}',
    );
  });

  it("gives an existing provider another agent and keeps its other settings", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withAgent({ customModels: ["m"], source: "local" }));
    searchAcpRegistry.mockResolvedValueOnce({ agents: [agent({ installed: true })] });
    const reference = about("machine-acp-agent", { instanceId: "demo" });
    const page = host.openPage(reference);
    await vi.waitFor(() => page.row("agent.goose"));
    expect(page.row("agent.goose")).toMatchObject({ confirm: null });
    await host.tap(reference, "agent.goose");
    expect(host.updateSettings.mock.calls[0]?.[0]).toMatchObject({
      providerInstances: {
        demo: { config: { customModels: ["m"], agentId: "goose", version: "1.2.3" } },
      },
    });
  });

  it("asks once for what was typed last, and shows why it cannot", async () => {
    host.addMachine(STUDIO, "Studio", "owner");
    const reference = about("machine-acp-agent");
    const page = host.openPage(reference);
    await vi.waitFor(() => page.row("agent.goose"));
    searchAcpRegistry.mockRejectedValueOnce(new Error("No network."));
    host.run("search", { ...reference, text: "g" });
    host.run("search", { ...reference, text: "go" });
    await vi.waitFor(() => expect(page.row("error").label).toBe("No network."));
    expect(searchAcpRegistry.mock.calls.map(([{ query }]) => query)).toEqual(["", "go"]);
  });

  it("installs nothing for a client", async () => {
    host.addMachine(STUDIO, "Studio", "client");
    const reference = about("machine-acp-agent");
    const page = host.openPage(reference);
    await vi.waitFor(() => page.row("agent.goose"));
    expect(page.row("agent.goose").isEnabled).toBe(false);
    await expect(host.tap(reference, "agent.goose")).resolves.toMatchObject({
      error: { code: "not-offered" },
    });
    expect(installAcpRegistry).not.toHaveBeenCalled();
  });
});

describe("signing an ACP agent in", () => {
  const reference = about("machine-provider", { instanceId: "demo" });

  it("starts what the agent runs itself, and only says what the others need", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withAgent({ source: "local", command: "demo" }));
    getAcpRegistryAuthMethods.mockResolvedValueOnce([
      { id: "browser", name: "Demo account" },
      {
        id: "key",
        name: "API key",
        type: "env_var",
        variables: [{ name: "DEMO_KEY", optional: false, secret: true }],
      },
    ]);
    const page = host.openPage(reference);
    expect(getAcpRegistryAuthMethods).not.toHaveBeenCalled();
    await host.tap(reference, "check-sign-in");
    expect(page.row("sign-in.key")).toMatchObject({
      control: { kind: "none" },
      detail: expect.stringMatching(/DEMO_KEY/),
    });
    await host.tap(reference, "sign-in.browser");
    expect(authenticateAcpRegistry).toHaveBeenCalledWith({
      instanceId: "demo",
      methodId: "browser",
    });
    expect(page.section("sign-in")?.footer).toBe("Signed in. Start a chat to check access.");
  });

  it("says why it failed, and starts over for another command", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withAgent({ source: "local", command: "demo" }));
    getAcpRegistryAuthMethods.mockRejectedValueOnce(new Error("The command was not found."));
    const page = host.openPage(reference);
    await host.tap(reference, "check-sign-in");
    expect(page.section("sign-in")?.footer).toBe("The command was not found.");
    await host.change(reference, "executable", { kind: "prompt", texts: ["other"], isOn: false });
    host.addMachine(STUDIO, "Studio", "owner", withAgent({ source: "local", command: "other" }));
    await vi.waitFor(() => expect(page.section("sign-in")?.footer).toBeNull());
  });
});

describe("a machine's usage prices", () => {
  const withPrices = (known: ServerConfig): ServerConfig => ({
    ...known,
    environment: {
      ...known.environment,
      capabilities: { ...known.environment.capabilities, usagePriceOverrides: true },
    },
    settings: {
      ...known.settings,
      usagePriceOverrides: {
        "demo-model": { price: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
      },
    },
  });

  it("lists them, and adds one with the comma of a German keyboard", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withPrices);
    const list = host.openPage(about("machine-usage-prices"));
    expect(list.row("price.demo-model").detail).toBe("$1 in · $2 out");
    const reference = about("machine-usage-price");
    const page = host.openPage(reference);
    expect(page.read().state.action?.isEnabled).toBe(false);
    await host.change(reference, "model", text("other-model"));
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { message: "Enter input and output prices." },
    });
    await host.change(reference, "inputUsdPerMillion", text("3,125"));
    await host.change(reference, "outputUsdPerMillion", text("0,5"));
    // It may as well mean three thousand.
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { message: "Enter prices as numbers from 0 to 1,000,000." },
    });
    await host.change(reference, "inputUsdPerMillion", text("3,12"));
    expect(page.read().state.leaving).not.toBeNull();
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      value: { isDone: true },
    });
    expect(JSON.stringify(host.updateSettings.mock.calls.at(-1))).toContain(
      '"other-model":{"price":{"inputUsdPerMillion":3.12,"outputUsdPerMillion":0.5}}',
    );
  });

  it("refuses a model that is listed, and asks before it removes one", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withPrices);
    const added = about("machine-usage-price");
    host.openPage(added);
    await host.change(added, "model", text("DEMO-model"));
    await host.change(added, "mode", choose("map"));
    await host.change(added, "map-to", text("something"));
    await expect(host.tap(added, "action")).resolves.toMatchObject({
      error: { message: "This model is already listed." },
    });
    const reference = about("machine-usage-price", { itemId: "demo-model" });
    const page = host.openPage(reference);
    expect(page.read().state.leaving).toBeNull();
    expect(page.row("remove").confirm).toMatchObject({ title: "Remove demo-model?" });
    await host.tap(reference, "remove");
    expect(host.updateSettings.mock.calls.at(-1)?.[0]).toMatchObject({
      usagePriceOverrides: { "demo-model": null },
    });
  });

  it("changes nothing on a machine that does not know them", () => {
    host.addMachine(STUDIO, "Studio", "owner");
    const page = host.openPage(about("machine-usage-prices"));
    expect(page.row("unsupported").label).toMatch(/Update this machine/);
    expect(page.row("add").isEnabled).toBe(false);
  });
});

describe("importing a machine's conversations", () => {
  const reference = about("machine-import");
  const withCodex = (known: ServerConfig): ServerConfig => ({
    ...known,
    providers: testNodeConfig().providers,
  });

  it("imports what was chosen into the chosen project, and adopts a proven copy", async () => {
    host.addMachine(STUDIO, "Studio", "owner", withCodex);
    host.addMachine(LAPTOP, "Laptop", "owner");
    host.sync([]);
    const page = host.openPage(reference);
    await vi.waitFor(() => expect(page.row("store").value).toBe("~/.codex"));
    await host.change(reference, "search", text("garden"));
    await host.tap(reference, "find");
    expect(sessionImport.discover).toHaveBeenCalledWith(
      expect.objectContaining({ search: "garden", source: "codex", storeKey: STORE.key }),
    );
    expect(page.read().state.action?.isEnabled).toBe(false);
    await host.tap(reference, "conversation.one");
    const { control } = page.row("project");
    await host.change(
      reference,
      "project",
      choose((control as { choices: ReadonlyArray<{ id: string }> }).choices[0]!.id),
    );
    expect(page.section("conversations")?.title).toBe("1 conversation selected");
    await host.tap(reference, "action");
    expect(sessionImport.run).toHaveBeenCalledOnce();
    expect(page.row("conversation.one").detail).toMatch(/Imported$/);

    expect(page.row("conversation.two").isEnabled).toBe(false);
    await host.tap(reference, "conversation.two.inspect");
    expect(page.row("conversation.two.copies").label).toBe(
      "One copy matches.\nCopy copy · 2 messages",
    );
    await host.tap(reference, "conversation.two.adopt");
    expect(sessionImport.adopt).toHaveBeenCalledWith(
      expect.objectContaining({ adoptionToken: "token" }),
    );
    expect(page.row("conversation.two").detail).toMatch(/imported$/i);
  });

  it("reads nothing for a client", async () => {
    host.addMachine(STUDIO, "Studio", "client", withCodex);
    const page = host.openPage(reference);
    expect(page.row("find").isEnabled).toBe(false);
    expect(page.read().state.action?.isEnabled).toBe(false);
    expect(sessionImport.sources).not.toHaveBeenCalled();
  });
});
