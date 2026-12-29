import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  EnvironmentId,
  type ClientSettings,
  type PersistedSavedEnvironmentRecord,
} from "@ryco/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  decodeClientSettingsPayload,
  readClientSettings,
  readAppKeybindings,
  writeAppKeybindings,
  readSavedEnvironmentRegistry,
  readSavedEnvironmentSecret,
  removeSavedEnvironmentSecret,
  writeClientSettings,
  writeSavedEnvironmentRegistry,
  writeSavedEnvironmentSecret,
  type DesktopSecretStorage,
} from "./clientPersistence.ts";

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempPath(fileName: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-client-persistence-test-"));
  tempDirectories.push(directory);
  return path.join(directory, fileName);
}

function makeSecretStorage(available: boolean): DesktopSecretStorage {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${value}`, "utf8"),
    decryptString: (value) => {
      const decoded = value.toString("utf8");
      if (!decoded.startsWith("enc:")) {
        throw new Error("invalid secret");
      }
      return decoded.slice("enc:".length);
    },
  };
}

const clientSettings: ClientSettings = {
  confirmThreadArchive: true,
  confirmThreadDelete: false,
  temporaryChatRule: { afterMinutes: 60, onClose: false, onSettle: false },
  confirmThreadUnpin: false,
  diffIgnoreWhitespace: true,
  diffWordWrap: true,
  changeRequestLinkTarget: "ryco",
  followUpBehavior: "queue",
  sendShortcut: "enter",
  claudeResumeReview: false,
  usageLimitWarnings: true,
  privateThreadTags: [],
  chatWidth: "comfortable",
  deviceAutoShowFloating: true,
  whatsNewAfterUpdate: true,
  favorites: [],
  providerModelPreferences: {},
  sidebarProjectGroupingMode: "repository_path",
  sidebarProjectGroupingOverrides: {
    "environment-1:/tmp/project-a": "separate",
  },
  sidebarProjectSortOrder: "manual",
  sidebarAutoSettleAfterDays: null,
  sidebarThreadSortOrder: "created_at",
  timestampFormat: "24-hour",
  preferredEditor: null,
  gitStatusPollIntervalMs: 0,
  sourceControlRefreshMode: "automatic",
  notifyOnTurnCompleteWhenUnfocused: true,
  threadNotificationSound: false,
  threadNotificationToasts: true,
  dictationSource: "device",
  dictationLanguage: "",
  dictationOpenRouterModel: "openai/whisper-large-v3-turbo",
  readAloudVoice: "",
  readAloudRate: 1,
  readAloudSkipCode: true,
  language: "system",
};

const savedRegistryRecord: PersistedSavedEnvironmentRecord = {
  environmentId: EnvironmentId.make("environment-1"),
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.com/",
  wsBaseUrl: "wss://remote.example.com/",
  createdAt: "2026-04-09T00:00:00.000Z",
  lastConnectedAt: "2026-04-09T01:00:00.000Z",
  desktopSsh: {
    alias: "devbox",
    hostname: "devbox.example.com",
    username: "julius",
    port: 22,
  },
};

describe("clientPersistence", () => {
  it("retains local onboarding completion independently of the backend URL", () => {
    const settingsPath = makeTempPath("client-settings.json");
    const completed = {
      ...clientSettings,
      localOnboardingCompletedEnvironmentIds: [EnvironmentId.make("desktop-local")],
    };
    writeClientSettings(settingsPath, completed);
    expect(readClientSettings(settingsPath)?.localOnboardingCompletedEnvironmentIds).toEqual([
      "desktop-local",
    ]);
  });
  it("persists and reloads client settings", () => {
    const settingsPath = makeTempPath("client-settings.json");

    writeClientSettings(settingsPath, clientSettings);

    expect(readClientSettings(settingsPath)).toEqual(clientSettings);
  });

  it("reads a settings file that still holds a setting since removed", () => {
    const settingsPath = makeTempPath("client-settings.json");
    writeClientSettings(settingsPath, clientSettings);
    const document = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    document.settings.dismissedProviderUpdateNotificationKeys = ["codex:0.1.0"];
    fs.writeFileSync(settingsPath, JSON.stringify(document));
    expect(readClientSettings(settingsPath)).toEqual(clientSettings);
  });

  it("decodes a renderer's settings payload with the schema it is read back with", () => {
    expect(decodeClientSettingsPayload(clientSettings)).toEqual(clientSettings);
    // Decoding defaults fill what an older renderer left out, as on read.
    expect(decodeClientSettingsPayload({}).chatWidth).toBe("comfortable");
  });

  it.each([
    { name: "null", payload: null },
    { name: "a string", payload: "settings" },
    { name: "an unknown option value", payload: { ...clientSettings, chatWidth: "huge" } },
    { name: "a wrongly typed field", payload: { ...clientSettings, diffWordWrap: "yes" } },
  ])("refuses a settings payload that is $name", ({ payload }) => {
    const settingsPath = makeTempPath("client-settings.json");
    writeClientSettings(settingsPath, clientSettings);
    expect(() => writeClientSettings(settingsPath, decodeClientSettingsPayload(payload))).toThrow(
      "Invalid client settings payload.",
    );
    expect(readClientSettings(settingsPath)).toEqual(clientSettings);
  });

  it.skipIf(process.platform === "win32")(
    "writes the settings and registry files owner-only, leaving no temp file",
    () => {
      const registryPath = makeTempPath("saved-environments.json");
      const settingsPath = path.join(path.dirname(registryPath), "client-settings.json");
      writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);
      writeClientSettings(settingsPath, clientSettings);
      expect(fs.statSync(registryPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(settingsPath).mode & 0o777).toBe(0o600);
      expect(fs.readdirSync(path.dirname(registryPath)).toSorted()).toEqual([
        "client-settings.json",
        "saved-environments.json",
      ]);
    },
  );

  it("persists and reloads saved environment metadata", () => {
    const registryPath = makeTempPath("saved-environments.json");

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([savedRegistryRecord]);
  });

  it("keeps a Hub link through metadata rewrites and secret writes", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const linked: PersistedSavedEnvironmentRecord = {
      ...savedRegistryRecord,
      environmentId: EnvironmentId.make("environment-linked"),
      hubLink: { hubEnvironmentId: "env_hub_m4", linkedAt: "2026-10-14T00:00:00.000Z" },
    };

    writeSavedEnvironmentRegistry(registryPath, [linked]);
    writeSavedEnvironmentSecret({
      registryPath,
      environmentId: linked.environmentId,
      secret: "bearer-token",
      secretStorage: makeSecretStorage(true),
    });
    writeSavedEnvironmentRegistry(registryPath, [linked]);

    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([linked]);
  });

  it("reads stored records one by one and leaves out a Hub link it cannot verify", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const linked = {
      ...savedRegistryRecord,
      environmentId: "environment-linked",
      hubLink: { hubEnvironmentId: "env_hub_m4", linkedAt: "2026-10-14T00:00:00.000Z" },
    };
    fs.writeFileSync(
      registryPath,
      JSON.stringify({
        records: [
          { ...savedRegistryRecord, encryptedBearerToken: "ZW5jOnRva2Vu" },
          { ...savedRegistryRecord, environmentId: "environment-broken", label: null },
          { ...linked, environmentId: "environment-bad-link", hubLink: { linkedAt: "never" } },
          linked,
        ],
      }),
    );

    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([savedRegistryRecord, linked]);
  });

  it("keeps a switched-off machine off and its credential stored through rewrites", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const secretStorage = makeSecretStorage(true);
    const switchedOff: PersistedSavedEnvironmentRecord = {
      ...savedRegistryRecord,
      disabledAt: "2026-10-31T09:00:00.000Z",
    };

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);
    writeSavedEnvironmentSecret({
      registryPath,
      environmentId: savedRegistryRecord.environmentId,
      secret: "bearer-token",
      secretStorage,
    });
    writeSavedEnvironmentRegistry(registryPath, [switchedOff]);

    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([switchedOff]);
    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage,
      }),
    ).toBe("bearer-token");

    // Switched on again: the record is written without the field.
    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);
    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([savedRegistryRecord]);
  });

  it("persists encrypted saved environment secrets when encryption is available", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const secretStorage = makeSecretStorage(true);

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    expect(
      writeSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secret: "bearer-token",
        secretStorage,
      }),
    ).toBe(true);

    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage,
      }),
    ).toBe("bearer-token");

    expect(JSON.parse(fs.readFileSync(registryPath, "utf8"))).toEqual({
      records: [
        {
          ...savedRegistryRecord,
          encryptedBearerToken: Buffer.from("enc:bearer-token", "utf8").toString("base64"),
        },
      ],
    });
  });

  it("preserves existing secrets when encryption is unavailable", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const availableSecretStorage = makeSecretStorage(true);

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    writeSavedEnvironmentSecret({
      registryPath,
      environmentId: savedRegistryRecord.environmentId,
      secret: "bearer-token",
      secretStorage: availableSecretStorage,
    });

    expect(
      writeSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secret: "next-token",
        secretStorage: makeSecretStorage(false),
      }),
    ).toBe(false);

    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage: availableSecretStorage,
      }),
    ).toBe("bearer-token");
  });

  it("removes saved environment secrets", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const secretStorage = makeSecretStorage(true);

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    writeSavedEnvironmentSecret({
      registryPath,
      environmentId: savedRegistryRecord.environmentId,
      secret: "bearer-token",
      secretStorage,
    });

    removeSavedEnvironmentSecret({
      registryPath,
      environmentId: savedRegistryRecord.environmentId,
    });

    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage,
      }),
    ).toBeNull();
  });

  it("treats malformed secrets documents as empty", () => {
    const registryPath = makeTempPath("saved-environments.json");
    fs.writeFileSync(registryPath, "{}\n", "utf8");

    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage: makeSecretStorage(true),
      }),
    ).toBeNull();

    expect(() =>
      removeSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
      }),
    ).not.toThrow();
  });

  it("returns false when writing a secret without metadata", () => {
    const registryPath = makeTempPath("saved-environments.json");

    expect(
      writeSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secret: "bearer-token",
        secretStorage: makeSecretStorage(true),
      }),
    ).toBe(false);
  });

  it("preserves encrypted secrets when metadata is rewritten", () => {
    const registryPath = makeTempPath("saved-environments.json");
    const secretStorage = makeSecretStorage(true);

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    writeSavedEnvironmentSecret({
      registryPath,
      environmentId: savedRegistryRecord.environmentId,
      secret: "bearer-token",
      secretStorage,
    });

    writeSavedEnvironmentRegistry(registryPath, [savedRegistryRecord]);

    expect(readSavedEnvironmentRegistry(registryPath)).toEqual([savedRegistryRecord]);
    expect(
      readSavedEnvironmentSecret({
        registryPath,
        environmentId: savedRegistryRecord.environmentId,
        secretStorage,
      }),
    ).toBe("bearer-token");
  });
});

describe("installation-owned app keybindings", () => {
  it("survives a relaunch and general preference writes without using node files", () => {
    const file = makeTempPath("app-keybindings.json");
    const preferences = {
      rules: [{ key: "mod+x", command: "terminal.toggle" }],
      disabledCommands: ["chat.new"],
    };
    expect(readAppKeybindings(file)).toBeNull();
    writeAppKeybindings(file, JSON.stringify(preferences));
    writeClientSettings(path.join(path.dirname(file), "client-settings.json"), clientSettings);
    expect(JSON.parse(readAppKeybindings(file)!)).toEqual(preferences);
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual([
      "app-keybindings.json",
      "client-settings.json",
    ]);
  });
  it("writes entries from a newer version unchanged", () => {
    const file = makeTempPath("app-keybindings.json");
    const document = JSON.stringify({
      version: 2,
      rules: [
        { key: "mod+shift+t", command: "view.futureCommand", extra: 1 },
        { key: "mod+x", command: "terminal.toggle" },
      ],
      disabledCommands: ["future.command", "chat.new"],
    });
    writeAppKeybindings(file, document);
    expect(JSON.stringify(JSON.parse(readAppKeybindings(file)!))).toBe(document);
  });
  it.each([
    { name: "broken JSON", payload: "{broken" },
    {
      name: "rules that are not a list",
      payload: JSON.stringify({ rules: "x", disabledCommands: [] }),
    },
    {
      name: "too many rules",
      payload: JSON.stringify({
        rules: Array.from({ length: 257 }, () => ({ key: "mod+x", command: "terminal.toggle" })),
        disabledCommands: [],
      }),
    },
  ])("retains the previous document when a new payload has $name", ({ payload }) => {
    const file = makeTempPath("app-keybindings.json");
    const preferences = { rules: [], disabledCommands: [] };
    writeAppKeybindings(file, JSON.stringify(preferences));
    expect(() => writeAppKeybindings(file, payload)).toThrow();
    expect(JSON.parse(readAppKeybindings(file)!)).toEqual(preferences);
  });
});
