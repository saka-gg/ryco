import "../../index.css";

import {
  DEFAULT_CLIENT_SETTINGS,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const state = vi.hoisted(() => ({
  providerInstances: {} as Record<string, ProviderInstanceConfig>,
  updateSettings: vi.fn(),
}));

vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useClientSettingsHydrated: () => true,
  useSettings: () => ({ providerInstances: state.providerInstances }),
  useUpdateSettings: () => ({ updateSettings: state.updateSettings }),
  updateClientModelFavorites: vi.fn(),
}));

import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const mounted: Array<{ unmount: () => Promise<void> }> = [];

const mount = async () => {
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  const screen = await render(
    <AddProviderInstanceDialog open onOpenChange={onOpenChange} onCreated={onCreated} />,
  );
  mounted.push(screen);
  return { screen, onOpenChange, onCreated };
};

/** Picks `driver` and walks to the Config step without touching the optional label. */
async function walkToConfig(driver: string) {
  await page.getByRole("radio", { name: new RegExp(driver) }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Next" }).click();
}

describe("AddProviderInstanceDialog", () => {
  afterEach(async () => {
    state.providerInstances = {};
    state.updateSettings.mockReset();
    for (const screen of mounted.splice(0)) await screen.unmount();
  });

  it("offers one Grok Build driver and saves its stable SDK identity", async () => {
    const { onCreated } = await mount();
    await expect.element(page.getByRole("radio", { name: /Cursor/ })).not.toBeInTheDocument();
    await walkToConfig("Grok Build");
    await expect.element(page.getByText("Binary path")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Add instance" }).click();
    expect(state.updateSettings).toHaveBeenCalledWith({
      providerInstances: {
        cursor_instance: { driver: ProviderDriverKind.make("cursor"), enabled: true },
      },
    });
    expect(onCreated).toHaveBeenCalledWith("cursor_instance");
  });

  it("adds an instance whose optional label was left empty", async () => {
    const { onCreated, onOpenChange } = await mount();
    await walkToConfig("Antigravity");
    await page.getByRole("button", { name: "Add instance" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      providerInstances: {
        antigravity_instance: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
      },
    });
    expect(onCreated).toHaveBeenCalledWith("antigravity_instance");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("numbers the id when an unlabeled instance of the driver exists", async () => {
    state.providerInstances = {
      antigravity_instance: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
    };
    const { onCreated } = await mount();
    await walkToConfig("Antigravity");
    await page.getByRole("button", { name: "Add instance" }).click();

    expect(onCreated).toHaveBeenCalledWith("antigravity_instance_2");
  });

  it("returns to Identity with the error when the typed id is taken", async () => {
    state.providerInstances = {
      grok_work: { driver: ProviderDriverKind.make("grok"), enabled: true },
    };
    await mount();
    await page.getByRole("radio", { name: /Grok/ }).click();
    await page.getByRole("button", { name: "Next" }).click();
    const id = page.getByRole("textbox", { name: /^Instance ID/ });
    await id.fill("grok_work");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Add instance" }).click();

    expect(state.updateSettings).not.toHaveBeenCalled();
    await expect
      .element(page.getByText("An instance named 'grok_work' already exists."))
      .toBeVisible();
    await expect.element(id).toBeVisible();
  });
});
