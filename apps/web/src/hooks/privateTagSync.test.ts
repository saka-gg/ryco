import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@ryco/contracts/settings";
import { afterEach, expect, it, vi } from "vite-plus/test";

const persistence = vi.hoisted(() => ({ setClientSettings: vi.fn(), getClientSettings: vi.fn() }));
vi.mock("~/localApi", () => ({ ensureLocalApi: () => ({ persistence }) }));
vi.mock("~/environments/runtime", () => ({ updateEnvironmentServerSettings: vi.fn() }));

const channels: Hint[] = [];
class Hint {
  constructor() {
    channels.push(this);
  }
  receive?: () => Promise<void>;
  addEventListener(name: string, listener: () => Promise<void>) {
    if (name === "message") this.receive = listener;
  }
  postMessage = vi.fn();
}

async function openWindow() {
  vi.resetModules();
  vi.stubGlobal("window", { desktopBridge: {}, BroadcastChannel: Hint, addEventListener: vi.fn() });
  const { persistClientSettingsUpdate } = await import("./useSettings");
  const { getClientSettingsSnapshot, setClientSettingsHydrated } =
    await import("./clientSettingsStore");
  setClientSettingsHydrated(true);
  return { save: persistClientSettingsUpdate, read: getClientSettingsSnapshot };
}

afterEach(() => {
  channels.length = 0;
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("refreshes private tags in the other desktop window without sending them or replacing other preferences", async () => {
  const main = await openWindow();
  const child = await openWindow();
  await child.save({ chatWidth: "full" });
  expect(channels[1]!.postMessage).not.toHaveBeenCalled();
  await main.save({ privateThreadTags: ["work"] });
  expect(channels[0]!.postMessage.mock.calls).toEqual([[null]]);
  persistence.getClientSettings.mockResolvedValueOnce(main.read());
  await channels[1]!.receive!();
  expect(child.read()).toMatchObject({ chatWidth: "full", privateThreadTags: ["work"] });
  expect(persistence.setClientSettings).toHaveBeenCalledTimes(2);
  expect(channels[1]!.postMessage).not.toHaveBeenCalled();
});

it("ignores delayed reads after a newer notification or a local change, and preserves privacy on failure", async () => {
  const child = await openWindow();
  const hint = channels[0]!.receive!;
  let release!: (settings: ClientSettings) => void;
  const startRead = async () => {
    const pending = new Promise<ClientSettings>((resolve) => {
      release = resolve;
    });
    persistence.getClientSettings.mockReturnValueOnce(pending);
    const done = hint();
    await Promise.resolve();
    return { done };
  };
  const first = await startRead();
  persistence.getClientSettings.mockResolvedValueOnce({
    ...DEFAULT_CLIENT_SETTINGS,
    privateThreadTags: ["personal"],
  });
  await hint();
  release(DEFAULT_CLIENT_SETTINGS);
  await first.done;
  expect(child.read().privateThreadTags).toEqual(["personal"]);
  const second = await startRead();
  await child.save({ privateThreadTags: ["work", "personal"] });
  release(DEFAULT_CLIENT_SETTINGS);
  await second.done;
  persistence.getClientSettings.mockRejectedValueOnce(new Error("unavailable"));
  await hint();
  expect(child.read().privateThreadTags).toEqual(["work", "personal"]);
  persistence.setClientSettings.mockRejectedValueOnce(new Error("unavailable"));
  await expect(child.save({ privateThreadTags: [] })).rejects.toThrow("unavailable");
  expect(channels[0]!.postMessage).toHaveBeenCalledTimes(1);
  expect(child.read().privateThreadTags).toEqual(["work", "personal"]);
});

it("never opens the desktop channel in hosted mode", async () => {
  vi.stubEnv("VITE_RYCO_CLIENT_MODE", "hosted-hub");
  await openWindow();
  expect(channels).toHaveLength(0);
});
