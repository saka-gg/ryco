import "../../index.css";

import type { OpinionatedPluginCatalogItem, OpinionatedPluginStatus } from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const checkOpinionatedPlugins = vi.hoisted(() =>
  vi.fn(
    async (
      _input: unknown,
    ): Promise<{
      readonly statuses: ReadonlyArray<OpinionatedPluginStatus>;
    }> => ({ statuses: [] }),
  ),
);
const PLUGINS = vi.hoisted((): ReadonlyArray<OpinionatedPluginCatalogItem> => [
  {
    id: "caveman",
    name: "Caveman",
    summary: "Shorter answers",
    description: "Shorter answers",
    impact: "tool-output",
    scope: "global",
    homepageUrl: "https://example.com/caveman",
    supportedDrivers: [],
    installNotes: [],
  },
]);
vi.mock("../../environmentApi", () => ({
  readEnvironmentApi: () => ({
    server: { checkOpinionatedPlugins, listOpinionatedPlugins: async () => ({ plugins: PLUGINS }) },
  }),
}));

import { OpinionatedPluginsSettingsPanel } from "./OpinionatedPluginsSettings";
import { SharedSettingsModeProvider } from "./sharedSettings/sharedSettingsMode";
import { SharedSettingsSourceProvider } from "./sharedSettings/sharedSettingsSource";
import {
  createTestSharedSettings,
  TestDeviceTarget,
  type TestSharedSettings,
} from "./sharedSettings/sharedSettingsTestSource";

let mounted: Awaited<ReturnType<typeof render>> | null = null;
let network: TestSharedSettings | null = null;

async function show(next: TestSharedSettings) {
  network = next;
  next.runner.start();
  mounted = await render(
    <SharedSettingsSourceProvider value={next.source}>
      <SharedSettingsModeProvider
        value={{ mode: { kind: "all" }, showDevice: null, targetLabel: null }}
      >
        <TestDeviceTarget network={next} id="laptop">
          <OpinionatedPluginsSettingsPanel />
        </TestDeviceTarget>
      </SharedSettingsModeProvider>
    </SharedSettingsSourceProvider>,
  );
}

beforeEach(async () => {
  checkOpinionatedPlugins.mockClear();
  checkOpinionatedPlugins.mockResolvedValue({ statuses: [] });
  await page.viewport(1_280, 900);
});

afterEach(async () => {
  network?.runner.stop();
  network = null;
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = "";
});

describe("token saving settings", () => {
  it("is one switch while off, and shows the mode and the plugins once on, everywhere", async () => {
    const devices = createTestSharedSettings([{ id: "laptop" }, { id: "studio" }]);
    await show(devices);

    const control = page.getByRole("switch", { name: "Token saving" });
    await expect.element(control).not.toBeChecked();
    expect(document.body.textContent).not.toContain("Default token mode");
    expect(document.body.textContent).not.toContain("Caveman");

    await control.click();
    await expect.poll(() => devices.settings("laptop").tokenSaving).toBe(true);
    await expect.poll(() => devices.settings("studio").tokenSaving).toBe(true);
    await expect.element(page.getByText("Default token mode", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Caveman", { exact: true }).first()).toBeVisible();
  });

  it("names the hook that runs on its own while off, and how to remove it", async () => {
    checkOpinionatedPlugins.mockResolvedValue({
      statuses: [
        {
          pluginId: "rtk",
          targetKind: "global",
          state: "installed",
          canInstall: true,
          checkedAt: "2026-12-28T08:00:00.000Z",
          manualSteps: [],
          removalCommands: ["rtk init -g --uninstall"],
        },
      ],
    });
    await show(createTestSharedSettings([{ id: "laptop" }]));
    await expect.element(page.getByText("rtk init -g --uninstall", { exact: true })).toBeVisible();
    expect(checkOpinionatedPlugins).toHaveBeenCalledWith({ pluginId: "rtk" });
  });
});
