import { EnvironmentId, ThreadId, type PersistedSavedEnvironmentRecord } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// The manual sharing switch uses the real storage adapter below. Loading the
// React settings hook would also start importing the unrelated RPC graph on
// every simulated window reload. Its tag notifications have their own tests.
vi.mock("./hooks/useSettings", () => ({ useSettings: vi.fn() }));

const testEnvironmentId = EnvironmentId.make("environment-1");

const savedRegistryRecord: PersistedSavedEnvironmentRecord = {
  environmentId: testEnvironmentId,
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.com/",
  wsBaseUrl: "wss://remote.example.com/",
  createdAt: "2026-04-09T00:00:00.000Z",
  lastConnectedAt: null,
  desktopSsh: {
    alias: "devbox",
    hostname: "devbox.example.com",
    username: "julius",
    port: 22,
  },
};

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = {
    localStorage,
  } as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it("shares privacy and recovery state across thread windows while keeping their layouts separate", async () => {
    const localStorage = createLocalStorageStub();
    const sessionStorage = createLocalStorageStub();
    const first = { environmentId: testEnvironmentId, threadId: ThreadId.make("main") };
    const second = { ...first, threadId: ThreadId.make("other") };
    const load = async (threadWindow: boolean) => {
      vi.resetModules();
      const listeners: ((event: { key: string; newValue: string | null }) => void)[] = [];
      vi.stubGlobal("window", {
        localStorage,
        sessionStorage,
        desktopBridge: threadWindow ? { threadWindow: second } : {},
        addEventListener(type: string, listener: (typeof listeners)[number]) {
          if (type === "storage") listeners.push(listener);
        },
      });
      const sharing = await import("./sharingMode");
      const { useOpenChatTabsStore } = await import("./openChatTabsStore");
      const { useChatPanesStore } = await import("./chatPanesStore");
      const { appKV } = await import("./platform/kv");
      const registry = await import("./clientPersistenceStorage");
      return {
        tabs: useOpenChatTabsStore.getState(),
        panes: useChatPanesStore.getState(),
        registry,
        appKV,
        active: () => sharing.useSharingModeStore.getState().manual,
        toggle: sharing.setSharingMode,
        notify: (newValue = localStorage.getItem("ryco:sharing-mode")) => {
          const key = "ryco:sharing-mode";
          for (const listener of listeners) listener({ key, newValue });
        },
      };
    };
    const main = await load(false);
    main.toggle(true);
    main.registry.writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);
    main.tabs.open(first);
    main.panes.setRoot({ kind: "thread", ref: first });

    const child = await load(true);
    expect(child.active()).toBe(true);
    expect(child.registry.readBrowserSavedEnvironmentRegistry()).toEqual([savedRegistryRecord]);
    expect(child.tabs.refs).toEqual([]);
    expect(child.panes.root).toBeNull();
    child.tabs.open(second);
    child.panes.setRoot({ kind: "thread", ref: second });
    await child.appKV.setItem("selection", "saved");

    const reloaded = await load(true);
    expect(reloaded.active()).toBe(true);
    expect(reloaded.tabs.refs).toEqual([second]);
    expect(reloaded.panes.root).toEqual({ kind: "thread", ref: second });
    reloaded.toggle(false);
    main.notify();
    expect(main.active()).toBe(false);
    main.toggle(true);
    reloaded.notify();
    expect(reloaded.active()).toBe(true);
    reloaded.notify(null);
    expect(reloaded.active()).toBe(true);

    const original = await load(false);
    expect(original.tabs.refs).toEqual([first]);
    expect(original.panes.root).toEqual({ kind: "thread", ref: first });
    expect(await original.appKV.getItem("selection")).toBe("saved");
  });

  it("stores browser secrets inline with an explicit browser-local expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-09T00:00:00.000Z"));
    const testWindow = getTestWindow();
    const {
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      readBrowserSavedEnvironmentRegistry,
      readBrowserSavedEnvironmentSecret,
      writeBrowserSavedEnvironmentRegistry,
      writeBrowserSavedEnvironmentSecret,
    } = await import("./clientPersistenceStorage");

    writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);
    expect(writeBrowserSavedEnvironmentSecret(testEnvironmentId, "bearer-token")).toBe(true);
    writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);

    expect(readBrowserSavedEnvironmentRegistry()).toEqual([savedRegistryRecord]);
    expect(readBrowserSavedEnvironmentSecret(testEnvironmentId)).toBe("bearer-token");
    expect(
      JSON.parse(testWindow.localStorage.getItem(SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY)!),
    ).toEqual({
      version: 1,
      records: [
        {
          ...savedRegistryRecord,
          bearerToken: "bearer-token",
          bearerTokenSavedAt: "2026-04-09T00:00:00.000Z",
          bearerTokenExpiresAt: "2026-04-16T00:00:00.000Z",
        },
      ],
    });
  });

  it("reads stored records one by one: an unreadable one never hides the others", async () => {
    const testWindow = getTestWindow();
    const { SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY, readBrowserSavedEnvironmentRegistry } =
      await import("./clientPersistenceStorage");
    const linked = {
      ...savedRegistryRecord,
      environmentId: EnvironmentId.make("environment-linked"),
      // Saved before the node identity proof existed.
      hubLink: { hubEnvironmentId: "env_hub_m4", linkedAt: "2026-10-14T00:00:00.000Z" },
    };
    testWindow.localStorage.setItem(
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        records: [
          savedRegistryRecord,
          { ...savedRegistryRecord, environmentId: "environment-broken", wsBaseUrl: 42 },
          linked,
        ],
      }),
    );

    expect(readBrowserSavedEnvironmentRegistry()).toEqual([savedRegistryRecord, linked]);
  });

  it("keeps a switched-off machine off and its browser credential stored", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-09T00:00:00.000Z"));
    getTestWindow();
    const {
      readBrowserSavedEnvironmentRegistry,
      readBrowserSavedEnvironmentSecret,
      writeBrowserSavedEnvironmentRegistry,
      writeBrowserSavedEnvironmentSecret,
    } = await import("./clientPersistenceStorage");
    const switchedOff = { ...savedRegistryRecord, disabledAt: "2026-04-09T00:00:00.000Z" };

    writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);
    expect(writeBrowserSavedEnvironmentSecret(testEnvironmentId, "bearer-token")).toBe(true);
    writeBrowserSavedEnvironmentRegistry([switchedOff]);

    expect(readBrowserSavedEnvironmentRegistry()).toEqual([switchedOff]);
    expect(readBrowserSavedEnvironmentSecret(testEnvironmentId)).toBe("bearer-token");
  });

  it("migrates legacy browser secrets to the explicit expiry format on read", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-09T00:00:00.000Z"));
    const testWindow = getTestWindow();
    const {
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      readBrowserSavedEnvironmentSecret,
      writeBrowserSavedEnvironmentRegistry,
    } = await import("./clientPersistenceStorage");

    writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);
    testWindow.localStorage.setItem(
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        records: [
          {
            ...savedRegistryRecord,
            bearerToken: "legacy-bearer-token",
          },
        ],
      }),
    );

    expect(readBrowserSavedEnvironmentSecret(testEnvironmentId)).toBe("legacy-bearer-token");
    expect(
      JSON.parse(testWindow.localStorage.getItem(SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY)!),
    ).toEqual({
      version: 1,
      records: [
        {
          ...savedRegistryRecord,
          bearerToken: "legacy-bearer-token",
          bearerTokenSavedAt: "2026-04-09T00:00:00.000Z",
          bearerTokenExpiresAt: "2026-04-16T00:00:00.000Z",
        },
      ],
    });
  });

  it("removes expired browser secrets when they are read or metadata is rewritten", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T00:00:00.000Z"));
    const testWindow = getTestWindow();
    const {
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      readBrowserSavedEnvironmentSecret,
      writeBrowserSavedEnvironmentRegistry,
    } = await import("./clientPersistenceStorage");

    testWindow.localStorage.setItem(
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        records: [
          {
            ...savedRegistryRecord,
            bearerToken: "expired-bearer-token",
            bearerTokenSavedAt: "2026-04-09T00:00:00.000Z",
            bearerTokenExpiresAt: "2026-04-16T00:00:00.000Z",
          },
        ],
      }),
    );

    expect(readBrowserSavedEnvironmentSecret(testEnvironmentId)).toBeNull();
    expect(
      JSON.parse(testWindow.localStorage.getItem(SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY)!),
    ).toEqual({
      version: 1,
      records: [savedRegistryRecord],
    });

    testWindow.localStorage.setItem(
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        records: [
          {
            ...savedRegistryRecord,
            bearerToken: "expired-bearer-token",
            bearerTokenSavedAt: "2026-04-09T00:00:00.000Z",
            bearerTokenExpiresAt: "2026-04-16T00:00:00.000Z",
          },
        ],
      }),
    );

    writeBrowserSavedEnvironmentRegistry([
      {
        ...savedRegistryRecord,
        label: "Renamed remote environment",
      },
    ]);

    expect(
      JSON.parse(testWindow.localStorage.getItem(SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY)!),
    ).toEqual({
      version: 1,
      records: [
        {
          ...savedRegistryRecord,
          label: "Renamed remote environment",
        },
      ],
    });
  });

  it("removes browser secret metadata explicitly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-09T00:00:00.000Z"));
    const testWindow = getTestWindow();
    const {
      SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY,
      removeBrowserSavedEnvironmentSecret,
      writeBrowserSavedEnvironmentRegistry,
      writeBrowserSavedEnvironmentSecret,
    } = await import("./clientPersistenceStorage");

    writeBrowserSavedEnvironmentRegistry([savedRegistryRecord]);
    expect(writeBrowserSavedEnvironmentSecret(testEnvironmentId, "bearer-token")).toBe(true);
    removeBrowserSavedEnvironmentSecret(testEnvironmentId);

    expect(
      JSON.parse(testWindow.localStorage.getItem(SAVED_ENVIRONMENT_REGISTRY_STORAGE_KEY)!),
    ).toEqual({
      version: 1,
      records: [savedRegistryRecord],
    });
  });
});
