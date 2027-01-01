import {
  ServerSecretStore,
  type ServerSecretStoreShape,
} from "./auth/Services/ServerSecretStore.ts";
import { acquireStorageSettingsLease, storageLifecycleLock } from "./storage/lifecycle.ts";
import { isDeepStrictEqual } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CliProxyHubId,
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  ServerSettingsPatch,
  USAGE_PRICE_OVERRIDE_LIMIT,
} from "@ryco/contracts";
import { createModelSelection } from "@ryco/shared/model";
import { fromLenientJson } from "@ryco/shared/schemaJson";
import { applyServerSettingsPatch } from "@ryco/shared/serverSettings";
import { REDACTED_SETTING_SECRET } from "@ryco/shared/settingsSecrets";
import { resolveStorageRetentionPolicy } from "@ryco/shared/storageRetention";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path, Predicate, Schema } from "effect";
import { ServerConfig } from "./config.ts";
import {
  ServerSettingsLive,
  ServerSettingsService,
  makePersistedSettingsEncoder,
  makeServerSettings,
  redactServerSettingsForClient,
} from "./serverSettings.ts";

const serverSettingsServiceLayer = (store?: ServerSecretStoreShape) =>
  store
    ? Layer.effect(ServerSettingsService, makeServerSettings).pipe(
        Layer.provide(Layer.succeed(ServerSecretStore, store)),
      )
    : ServerSettingsLive;

const makeServerSettingsLayer = (store?: ServerSecretStoreShape) =>
  serverSettingsServiceLayer(store).pipe(
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "ryco-server-settings-test-",
        }),
      ),
    ),
  );

/** Loads settings.json the way a restarted server does: a new service with an empty cache. */
const loadSettingsInFreshService = (store?: ServerSecretStoreShape) =>
  Effect.gen(function* () {
    return yield* (yield* ServerSettingsService).getSettings;
  }).pipe(Effect.provide(Layer.fresh(serverSettingsServiceLayer(store))));

/** Runs `effect` against a new service over the same settings file, as after a restart. */
const inFreshService = <A, E>(
  effect: (settings: typeof ServerSettingsService.Service) => Effect.Effect<A, E>,
  store?: ServerSecretStoreShape,
) =>
  Effect.gen(function* () {
    return yield* effect(yield* ServerSettingsService);
  }).pipe(Effect.provide(Layer.fresh(serverSettingsServiceLayer(store))));

const unreadableSettingsBackups = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { settingsPath } = yield* ServerConfig;
  const directory = path.dirname(settingsPath);
  return (yield* fs.readDirectory(directory))
    .filter((name) => name.includes(".unreadable-"))
    .map((name) => path.join(directory, name));
});

const decodeSettingsFile = Schema.decodeUnknownSync(fromLenientJson(ServerSettings));

const leafAt = (value: unknown, path: ReadonlyArray<string>): unknown =>
  path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], value);

const withLeaf = (value: unknown, path: ReadonlyArray<string>, leaf: unknown): unknown => {
  const [key, ...rest] = path;
  if (key === undefined) return leaf;
  const record = value as Record<string, unknown>;
  return { ...record, [key]: withLeaf(record[key], rest, leaf) };
};

/** Leaf paths inside nested settings structs, e.g. `storageRetention.automatic`. */
const nestedLeafPaths = (
  value: unknown,
  path: ReadonlyArray<string> = [],
): Array<ReadonlyArray<string>> =>
  Predicate.isObject(value) && Object.keys(value).length > 0
    ? Object.entries(value).flatMap(([key, child]) => nestedLeafPaths(child, [...path, key]))
    : path.length > 1
      ? [path]
      : [];

/** A valid value for the leaf at `path` that differs from its default. */
const changedLeaf = (path: ReadonlyArray<string>): unknown => {
  const current = leafAt(DEFAULT_SERVER_SETTINGS, path);
  const candidates =
    typeof current === "boolean"
      ? [!current]
      : typeof current === "number"
        ? [current + 1]
        : typeof current === "string"
          ? // The last ones are values of nested enum settings (`hubApps`).
            [`${current}-changed`, "changed", "approval-required", "device", "ask"]
          : Array.isArray(current)
            ? [current.length > 0 ? [] : ["changed"]]
            : [1, "changed", true];
  const changed = candidates.find((candidate) => {
    const decoded = Schema.decodeUnknownExit(ServerSettings)(
      withLeaf(DEFAULT_SERVER_SETTINGS, path, candidate),
    );
    return Exit.isSuccess(decoded) && isDeepStrictEqual(leafAt(decoded.value, path), candidate);
  });
  assert.isDefined(changed, `no valid changed value for ${path.join(".")}`);
  return changed;
};

const syntheticSecretStore = () => {
  const values = new Map<string, Uint8Array>();
  const mutations: string[] = [];
  let beforeSet: Effect.Effect<void> = Effect.void;
  const store: ServerSecretStoreShape = {
    get: (name) => Effect.sync(() => values.get(name) ?? null),
    set: (name, value) =>
      Effect.gen(function* () {
        yield* beforeSet;
        mutations.push("set:" + name);
        values.set(name, value.slice());
      }),
    remove: (name) =>
      Effect.sync(() => {
        mutations.push("remove:" + name);
        values.delete(name);
      }),
    getOrCreateRandom: (_name, bytes) => Effect.succeed(new Uint8Array(bytes)),
  };
  return {
    store,
    values,
    mutations,
    pauseSet: (effect: Effect.Effect<void>) => {
      beforeSet = effect;
    },
  };
};

it.layer(NodeServices.layer)("server settings", (it) => {
  it.effect("persists concurrent submodule project patches and reloads inheritance resets", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({ worktreeSubmodules: "top-level" });
      yield* Effect.all(
        [
          settings.updateSettings({ projectWorktreeSubmodules: { a: "none" } }),
          settings.updateSettings({ projectWorktreeSubmodules: { b: "recursive" } }),
        ],
        { concurrency: 2 },
      );
      assert.deepEqual((yield* settings.getSettings).projectWorktreeSubmodules, {
        a: "none",
        b: "recursive",
      });
      yield* settings.updateSettings({ projectWorktreeSubmodules: { a: null } });
      const reloaded = yield* Effect.gen(function* () {
        return yield* (yield* ServerSettingsService).getSettings;
      }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
      assert.equal(reloaded.worktreeSubmodules, "top-level");
      assert.deepEqual(reloaded.projectWorktreeSubmodules, { b: "recursive" });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "serializes publication snapshots with settings writes without losing a queued update",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const started = yield* Deferred.make<void>();
        const updated = yield* Deferred.make<void>();
        const writer = yield* settings.withSettingsSnapshot(
          Effect.gen(function* () {
            const before = yield* settings.getSettings;
            const writer = yield* Effect.forkChild(
              Effect.gen(function* () {
                yield* Deferred.succeed(started, undefined);
                yield* settings.updateSettings({ environmentIcon: "cloud" });
                yield* Deferred.succeed(updated, undefined);
              }),
            );
            yield* Deferred.await(started);
            yield* Effect.yieldNow;
            assert.equal(yield* Deferred.isDone(updated), false);
            assert.equal((yield* settings.getSettings).environmentIcon, before.environmentIcon);
            return writer;
          }),
        );
        yield* Fiber.join(writer);
        assert.equal((yield* settings.getSettings).environmentIcon, "cloud");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("canonicalizes root saves and persists independent project resets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "settings-root-" });
      const canonical = yield* fs.realPath(root);
      const settings = yield* ServerSettingsService;
      const saved = yield* settings.updateSettings({
        worktreeRoot: root,
        projectWorktreeRoots: { a: `${root}/a`, b: `${root}/b` },
      });
      assert.equal(saved.worktreeRoot, canonical);
      assert.equal(saved.projectWorktreeRoots.a, `${canonical}/a`);
      yield* settings.updateSettings({ projectWorktreeRoots: { a: null } });
      const { settingsPath } = yield* ServerConfig;
      const persisted = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.equal(persisted.worktreeRoot, canonical);
      assert.deepEqual(persisted.projectWorktreeRoots, { b: `${canonical}/b` });
      const before = yield* fs.readFileString(settingsPath);
      const result = yield* settings
        .updateSettings({ worktreeRoot: "relative/path" })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal(yield* fs.readFileString(settingsPath), before);
      assert.equal((yield* settings.getSettings).worktreeRoot, canonical);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("validates the chats folder like a worktree root and keeps empty as the default", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "settings-chats-root-" });
      const canonical = yield* fs.realPath(root);
      const settings = yield* ServerSettingsService;
      const saved = yield* settings.updateSettings({ chatsRoot: `${root}/chats` });
      assert.equal(saved.chatsRoot, `${canonical}/chats`);
      const rejected = yield* settings
        .updateSettings({ chatsRoot: "relative/chats" })
        .pipe(Effect.flip);
      assert.include(rejected.detail, "Chats folder must be an absolute directory");
      assert.equal((yield* settings.getSettings).chatsRoot, `${canonical}/chats`);
      assert.equal((yield* settings.updateSettings({ chatsRoot: "" })).chatsRoot, "");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("refuses provider and retention publication during a cleanup settings lease", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const lease = yield* storageLifecycleLock.withPermit(
        Effect.sync(acquireStorageSettingsLease),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => lease.release()));
      const before = yield* settings.getSettings;
      const provider = yield* settings
        .updateSettings({
          providerInstances: {
            [ProviderInstanceId.make("late-source")]: {
              driver: ProviderDriverKind.make("cursor"),
              enabled: false,
              config: { usageExportPath: "/fixture/export.json" },
            },
          },
        })
        .pipe(Effect.result);
      assert.equal(provider._tag, "Failure");
      const retention = yield* settings
        .updateSettings({
          storageRetention: { automatic: true, completedWorktreeDays: 30, temporaryDataDays: 7 },
        })
        .pipe(Effect.result);
      assert.equal(retention._tag, "Failure");
      assert.deepEqual(yield* settings.getSettings, before);
      lease.release();
      const after = yield* settings.updateSettings({
        storageRetention: { automatic: true, completedWorktreeDays: 30, temporaryDataDays: 7 },
      });
      assert.isTrue(after.storageRetention.automatic);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "refuses raw sensitive path updates and structural changes before any secret mutations",
    () =>
      Effect.gen(function* () {
        const fake = syntheticSecretStore();
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettingsService;
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig;
          const id = ProviderInstanceId.make("synthetic-sensitive-home");
          const instance = {
            driver: ProviderDriverKind.make("codex"),
            config: {},
            environment: [
              { name: "CODEX_HOME", value: "/fixture/current-home", sensitive: true },
              { name: "USAGE_EXPORT_PATH", value: "/fixture/current-export.json", sensitive: true },
            ],
          };
          yield* settings.updateSettings({ providerInstances: { [id]: instance } });
          const before = yield* settings.getSettings;
          const persisted = yield* fs.readFileString(config.settingsPath);
          const secrets = Array.from(fake.values, ([name, value]) => [name, Array.from(value)]);
          fake.mutations.length = 0;
          const lease = yield* storageLifecycleLock.withPermit(
            Effect.sync(acquireStorageSettingsLease),
          );
          yield* Effect.addFinalizer(() => Effect.sync(lease.release));
          for (const environment of [
            [
              { name: "CODEX_HOME", value: "/fixture/new-home", sensitive: true },
              { name: "USAGE_EXPORT_PATH", value: "/fixture/new-export.json", sensitive: true },
            ],
            [{ name: "CODEX_HOME", value: "/fixture/new-home", sensitive: false }],
            [],
          ]) {
            const rejected = yield* settings
              .updateSettings({ providerInstances: { [id]: { ...instance, environment } } })
              .pipe(Effect.result);
            assert.equal(rejected._tag, "Failure");
            assert.deepEqual(fake.mutations, []);
            assert.deepEqual(
              Array.from(fake.values, ([name, value]) => [name, Array.from(value)]),
              secrets,
            );
            assert.equal(yield* fs.readFileString(config.settingsPath), persisted);
            assert.deepEqual(yield* settings.getSettings, before);
            lease.assertValid();
          }
        }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
      }),
  );
  it.effect("blocks new cleanup admission while an admitted sensitive-path writer is paused", () =>
    Effect.gen(function* () {
      const fake = syntheticSecretStore();
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const id = ProviderInstanceId.make("synthetic-paused-writer");
        const instance = {
          driver: ProviderDriverKind.make("codex"),
          config: {},
          environment: [{ name: "CODEX_HOME", value: "/fixture/old-home", sensitive: true }],
        };
        yield* settings.updateSettings({ providerInstances: { [id]: instance } });
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        fake.pauseSet(
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        const writer = yield* Effect.forkChild(
          settings.updateSettings({
            providerInstances: {
              [id]: {
                ...instance,
                environment: [{ name: "CODEX_HOME", value: "/fixture/new-home", sensitive: true }],
              },
            },
          }),
        );
        yield* Deferred.await(entered);
        const refused = yield* storageLifecycleLock
          .withPermit(Effect.sync(acquireStorageSettingsLease))
          .pipe(Effect.exit);
        assert.equal(refused._tag, "Failure");
        assert.equal(
          (yield* settings.getSettings).providerInstances[id]!.environment![0]!.value,
          "/fixture/old-home",
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(writer);
        const lease = yield* storageLifecycleLock.withPermit(
          Effect.sync(acquireStorageSettingsLease),
        );
        yield* Effect.addFinalizer(() => Effect.sync(lease.release));
        const current = yield* settings.getSettings;
        assert.equal(current.providerInstances[id]!.environment![0]!.value, "/fixture/new-home");
        lease.assertValid();
      }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
    }),
  );

  it.effect("keeps settings mutation admission until a cancelled secret write fully settles", () =>
    Effect.gen(function* () {
      const fake = syntheticSecretStore();
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const id = ProviderInstanceId.make("synthetic-cancelled-writer");
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        fake.pauseSet(
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        const writer = yield* Effect.forkChild(
          settings.updateSettings({
            providerInstances: {
              [id]: {
                driver: ProviderDriverKind.make("codex"),
                config: {},
                environment: [
                  { name: "CODEX_HOME", value: "/fixture/settled-home", sensitive: true },
                ],
              },
            },
          }),
        );
        yield* Deferred.await(entered);
        const cancellation = yield* Effect.forkChild(Fiber.interrupt(writer));
        yield* Effect.yieldNow;
        assert.equal(
          (yield* storageLifecycleLock
            .withPermit(Effect.sync(acquireStorageSettingsLease))
            .pipe(Effect.exit))._tag,
          "Failure",
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(cancellation);
        const lease = yield* storageLifecycleLock.withPermit(
          Effect.sync(acquireStorageSettingsLease),
        );
        yield* Effect.addFinalizer(() => Effect.sync(lease.release));
        assert.equal(
          (yield* settings.getSettings).providerInstances[id]!.environment![0]!.value,
          "/fixture/settled-home",
        );
        lease.assertValid();
      }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
    }),
  );

  it.effect("decodes nested settings patches", () =>
    Effect.sync(() => {
      const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);

      assert.deepEqual(decodePatch({ providers: { codex: { binaryPath: "/tmp/codex" } } }), {
        providers: { codex: { binaryPath: "/tmp/codex" } },
      });

      assert.deepEqual(
        decodePatch({
          textGenerationModelSelection: {
            options: [{ id: "fastMode", value: false }],
          },
        }),
        {
          textGenerationModelSelection: {
            options: [{ id: "fastMode", value: false }],
          },
        },
      );
    }),
  );

  it.effect(
    "decodes legacy object-shaped textGenerationModelSelection.options from settings.json",
    () =>
      Effect.sync(() => {
        const decode = Schema.decodeUnknownSync(ServerSettings);

        const decoded = decode({
          textGenerationModelSelection: {
            provider: ProviderDriverKind.make("codex"),
            model: "gpt-5.4-mini",
            options: { reasoningEffort: "low" },
          },
        });

        assert.deepEqual(decoded.textGenerationModelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          options: [{ id: "reasoningEffort", value: "low" }],
        });
      }),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/usr/local/bin/codex",
            homePath: "/Users/julius/.codex",
          },
          claudeAgent: {
            binaryPath: "/usr/local/bin/claude",
            customModels: ["claude-custom"],
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "/Users/julius/.codex",
        shadowHomePath: "",
        apiBaseUrl: "",
        apiKey: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/usr/local/bin/claude",
        homePath: "",
        customModels: ["claude-custom"],
        launchArgs: "",
        autoCompact: "ryco",
        autoCompactWindow: "",
        steerDelivery: "nextStep",
      });
      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(
          ProviderInstanceId.make("codex"),
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: false },
          ],
        ),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves model when switching providers via textGenerationModelSelection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      // Start with Claude text generation selection
      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
          options: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            "claude-sonnet-4-6",
            [{ id: "effort", value: "high" }],
          ).options!,
        },
      });

      // Switch to Codex — the stale Claude "effort" in options must not
      // cause the update to lose the selected model.
      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
            { id: "reasoningEffort", value: "high" },
          ]).options!,
        },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
          { id: "reasoningEffort", value: "high" },
        ]),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves custom provider instance text generation selections", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("claude_openrouter")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claude_openrouter"),
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("claude_openrouter"),
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "uses explicit provider instance enabled state over legacy provider enabled state",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsService;
        const instanceId = ProviderInstanceId.make("claude_openrouter");

        const next = yield* serverSettings.updateSettings({
          providers: {
            claudeAgent: {
              enabled: false,
            },
          },
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: { customModels: ["openai/gpt-5.5"] },
            },
          },
          textGenerationModelSelection: {
            instanceId,
            model: "openai/gpt-5.5",
          },
        });

        assert.deepEqual(next.textGenerationModelSelection, {
          instanceId,
          model: "openai/gpt-5.5",
        });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("falls back from a disabled default instance whose legacy mirror stays enabled", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      // The settings panel's disable patch: the explicit entry is off, the legacy slot is reset.
      const next = yield* serverSettings.updateSettings({
        providers: { codex: DEFAULT_SERVER_SETTINGS.providers.codex },
        providerInstances: {
          [codex]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: DEFAULT_SERVER_SETTINGS.providers.codex,
          },
        },
        textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      });

      const fallback = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-haiku-5-5",
      };
      assert.deepEqual(next.textGenerationModelSelection, fallback);
      assert.deepEqual((yield* serverSettings.getSettings).textGenerationModelSelection, fallback);
      assert.deepEqual(
        (yield* loadSettingsInFreshService()).textGenerationModelSelection,
        fallback,
      );
      const { settingsPath } = yield* ServerConfig;
      const persisted = decodeSettingsFile(
        yield* (yield* FileSystem.FileSystem).readFileString(settingsPath),
      );
      assert.equal(persisted.textGenerationModelSelection.instanceId, codex);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("falls back to an enabled custom instance when every default slot is off", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providers: Object.fromEntries(
          Object.keys(DEFAULT_SERVER_SETTINGS.providers).map((kind) => [kind, { enabled: false }]),
        ),
        providerInstances: {
          [ProviderInstanceId.make("claude_hub")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
          },
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("claude_hub"),
        model: "claude-haiku-5-5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps the text generation selection when no instance is enabled", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providers: Object.fromEntries(
          Object.keys(DEFAULT_SERVER_SETTINGS.providers).map((kind) => [kind, { enabled: false }]),
        ),
        providerInstances: {
          [ProviderInstanceId.make("claude_hub")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
          },
        },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("treats an explicit Cursor entry without a flag as disabled, like the registry", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const cursor = ProviderInstanceId.make("cursor");
      const next = yield* serverSettings.updateSettings({
        providers: { cursor: { enabled: true } },
        providerInstances: {
          [cursor]: { driver: ProviderDriverKind.make("cursor"), config: {} },
        },
        textGenerationModelSelection: { instanceId: cursor, model: "composer-2" },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves enabled text generation selections for non-built-in drivers", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const instanceId = ProviderInstanceId.make("openrouter_text");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("openrouter"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId,
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId,
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops stale text generation options when resetting model selection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
        model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("replaces provider instance maps when clearing optional fields", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const codexId = ProviderInstanceId.make("codex");

      yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            accentColor: "#7c3aed",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      assert.deepEqual(next.providerInstances[codexId], {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex Work",
        enabled: true,
        config: { homePath: "~/.codex" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims provider path settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "  /opt/homebrew/bin/codex  ",
            homePath: "   ",
          },
          claudeAgent: {
            binaryPath: "  /opt/homebrew/bin/claude  ",
          },
          opencode: {
            binaryPath: "  /opt/homebrew/bin/opencode  ",
            serverUrl: "  http://127.0.0.1:4096  ",
            serverPassword: "  secret-password  ",
          },
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "",
        shadowHomePath: "",
        apiBaseUrl: "",
        apiKey: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/claude",
        homePath: "",
        customModels: [],
        launchArgs: "",
        autoCompact: "ryco",
        autoCompactWindow: "",
        steerDelivery: "nextStep",
      });
      assert.deepEqual(next.providers.opencode, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/opencode",
        serverUrl: "http://127.0.0.1:4096",
        serverPassword: "secret-password",
        customModels: [],
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims observability settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "  ~/Development  ",
        observability: {
          otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
          otlpMetricsUrl: "  http://localhost:4318/v1/metrics  ",
        },
      });

      assert.equal(next.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(next.observability, {
        otlpTracesUrl: "http://localhost:4318/v1/traces",
        otlpMetricsUrl: "http://localhost:4318/v1/metrics",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("defaults blank binary paths to provider executables", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "   ",
          },
          claudeAgent: {
            binaryPath: "",
          },
        },
      });

      assert.equal(next.providers.codex.binaryPath, "codex");
      assert.equal(next.providers.claudeAgent.binaryPath, "claude");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists the node icon and removes the override on Automatic", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const updated = yield* settings.updateSettings({ environmentIcon: "mini-pc" });
      assert.equal(updated.environmentIcon, "mini-pc");
      assert.equal(
        JSON.parse(yield* fs.readFileString(config.settingsPath)).environmentIcon,
        "mini-pc",
      );
      yield* settings.updateSettings({ environmentIcon: null });
      assert.equal((yield* settings.getSettings).environmentIcon, null);
      assert.equal(
        JSON.parse(yield* fs.readFileString(config.settingsPath)).environmentIcon,
        undefined,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists the node auto-settle rule, Off included, and refuses a late hand-over", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const persisted = () =>
        fs
          .readFileString(config.settingsPath)
          .pipe(Effect.map((raw) => JSON.parse(raw).threadAutoSettleAfterDays));
      assert.equal(Object.hasOwn(yield* settings.getSettings, "threadAutoSettleAfterDays"), false);

      yield* settings.updateSettings({
        threadAutoSettleAfterDays: 30,
        expectedThreadAutoSettleAfterDays: "absent",
      });
      assert.equal(yield* persisted(), 30);
      const late = yield* settings
        .updateSettings({
          threadAutoSettleAfterDays: 3,
          expectedThreadAutoSettleAfterDays: "absent",
        })
        .pipe(Effect.flip);
      assert.include(late.detail, "changed elsewhere");
      assert.equal((yield* settings.getSettings).threadAutoSettleAfterDays, 30);

      yield* settings.updateSettings({ threadAutoSettleAfterDays: null });
      assert.equal((yield* settings.getSettings).threadAutoSettleAfterDays, null);
      assert.equal(yield* persisted(), null);

      const overOff = yield* settings
        .updateSettings({
          threadAutoSettleAfterDays: 30,
          expectedThreadAutoSettleAfterDays: "absent",
        })
        .pipe(Effect.flip);
      assert.include(overOff.detail, "changed elsewhere");
      assert.equal((yield* settings.getSettings).threadAutoSettleAfterDays, null);
      yield* settings.updateSettings({
        threadAutoSettleAfterDays: 14,
        expectedThreadAutoSettleAfterDays: null,
      });
      assert.equal(yield* persisted(), 14);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("writes only non-default server settings to disk", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const next = yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
          opencode: {
            serverUrl: "http://127.0.0.1:4096",
            serverPassword: "secret-password",
          },
        },
      });

      assert.equal(next.providers.codex.binaryPath, "/opt/homebrew/bin/codex");

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.deepEqual(JSON.parse(raw), {
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
          opencode: {
            serverUrl: "http://127.0.0.1:4096",
            serverPassword: "secret-password",
          },
        },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("stores sensitive provider instance environment values outside settings.json", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const instanceId = ProviderInstanceId.make("codex_personal");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "OPENROUTER_API_KEY", value: "sk-or-secret", sensitive: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.deepEqual(next.providerInstances[instanceId]?.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "sk-or-secret",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "sk-or-secret");
      assert.deepEqual(JSON.parse(raw).providerInstances.codex_personal.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const roundTripped = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Personal",
            environment: [
              { name: "OPENROUTER_API_KEY", value: "", sensitive: true, valueRedacted: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.equal(
        roundTripped.providerInstances[instanceId]?.environment?.[0]?.value,
        "sk-or-secret",
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("stores sensitive MCP server variables outside settings.json and clients", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;

      const next = yield* serverSettings.updateSettings({
        mcpServers: {
          docs: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.example/docs",
              headers: [
                { name: "Authorization", value: "Bearer mcp-header-secret", sensitive: true },
                { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
              ],
            },
          },
        },
      });
      assert.deepEqual(next.mcpServers.docs?.transport, {
        type: "http",
        url: "https://mcp.example/docs",
        headers: [
          {
            name: "Authorization",
            value: "Bearer mcp-header-secret",
            sensitive: true,
            valueRedacted: true,
          },
          { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
        ],
      });

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "mcp-header-secret");
      assert.notInclude(JSON.stringify(redactServerSettingsForClient(next)), "mcp-header-secret");

      // A client sends the redacted value back with another change: the secret stays.
      const kept = yield* serverSettings.updateSettings({
        mcpServers: {
          docs: {
            enabled: false,
            transport: {
              type: "http",
              url: "https://mcp.example/docs",
              headers: [
                { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
                { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
              ],
            },
          },
        },
      });
      const header =
        kept.mcpServers.docs?.transport.type === "http"
          ? kept.mcpServers.docs.transport.headers[0]
          : undefined;
      assert.equal(header?.value, "Bearer mcp-header-secret");
      assert.equal(kept.mcpServers.docs?.enabled, false);

      // Removing the server drops it and its secret.
      const removed = yield* serverSettings.updateSettings({ mcpServers: { docs: null } });
      assert.isUndefined(removed.mcpServers.docs);
      const readded = yield* serverSettings.updateSettings({
        mcpServers: {
          docs: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.example/docs",
              headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
            },
          },
        },
      });
      const readdedHeader =
        readded.mcpServers.docs?.transport.type === "http"
          ? readded.mcpServers.docs.transport.headers[0]
          : undefined;
      assert.equal(readdedHeader?.value, "");
      assert.isUndefined(readdedHeader?.valueRedacted);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps secret references in settings.json and shows them to clients", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const instanceId = ProviderInstanceId.make("claude_work");
      const reference = "op://Work/Anthropic API/credential";

      // A literal saved first goes to the secret store...
      yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            environment: [{ name: "ANTHROPIC_API_KEY", value: "sk-ant-literal", sensitive: true }],
            config: {},
          },
        },
      });
      assert.lengthOf(fake.values, 1);

      // ...and replacing it with a reference removes it there and keeps the reference as written.
      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            environment: [
              { name: "ANTHROPIC_API_KEY", value: reference, sensitive: true },
              { name: "OTHER_TOKEN", value: "keychain://ryco/other", sensitive: false },
            ],
            config: {},
          },
        },
      });
      assert.deepEqual(next.providerInstances[instanceId]?.environment, [
        { name: "ANTHROPIC_API_KEY", value: reference, sensitive: true },
        { name: "OTHER_TOKEN", value: "keychain://ryco/other", sensitive: false },
      ]);
      assert.lengthOf(fake.values, 0);

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "sk-ant-literal");
      assert.deepEqual(JSON.parse(raw).providerInstances.claude_work.environment[0], {
        name: "ANTHROPIC_API_KEY",
        value: reference,
        sensitive: true,
      });

      // Clients see the reference (not a secret) and no "saved value" marker.
      const client = redactServerSettingsForClient(next);
      assert.deepEqual(client.providerInstances[instanceId]?.environment?.[0], {
        name: "ANTHROPIC_API_KEY",
        value: reference,
        sensitive: true,
      });

      // The same holds for an MCP server variable: the reference is kept, nothing is stored.
      const mcp = yield* serverSettings.updateSettings({
        mcpServers: {
          vault: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "vault-mcp",
              args: [],
              env: [{ name: "VAULT_TOKEN", value: reference, sensitive: true }],
            },
          },
        },
      });
      assert.deepEqual(mcp.mcpServers.vault?.transport, {
        type: "stdio",
        command: "vault-mcp",
        args: [],
        env: [{ name: "VAULT_TOKEN", value: reference, sensitive: true }],
      });
      assert.lengthOf(fake.values, 0);
      assert.include(yield* fileSystem.readFileString(serverConfig.settingsPath), reference);
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("sends clients no OpenCode password, URL credential or telemetry token", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const opencode = ProviderDriverKind.make("opencode");
      const defaultId = ProviderInstanceId.make("opencode");
      const serverUrl = "http://opencode:url-secret@127.0.0.1:4096/?token=query-secret";
      const otlpTracesUrl = "https://collector.example/v1/traces?api_key=otlp-secret";
      yield* serverSettings.updateSettings({
        providers: { opencode: { serverPassword: "legacy-password", serverUrl } },
        observability: { otlpTracesUrl },
      });

      const client = redactServerSettingsForClient(yield* serverSettings.getSettings);
      const visible = JSON.stringify(client);
      for (const secret of ["legacy-password", "url-secret", "query-secret", "otlp-secret"]) {
        assert.notInclude(visible, secret);
      }
      // Clients still see that a value is set and where the endpoints are.
      assert.equal(client.providers.opencode.serverPassword, REDACTED_SETTING_SECRET);
      assert.equal(
        client.providers.opencode.serverUrl,
        `http://${REDACTED_SETTING_SECRET}:${REDACTED_SETTING_SECRET}@127.0.0.1:4096/?token=${REDACTED_SETTING_SECRET}`,
      );
      assert.equal(
        client.observability.otlpTracesUrl,
        `https://collector.example/v1/traces?api_key=${REDACTED_SETTING_SECRET}`,
      );
      assert.equal(client.providers.codex.binaryPath, "codex");

      // An old client echoes its whole redacted copy back while saving something unrelated.
      yield* serverSettings.updateSettings({
        providers: client.providers,
        observability: client.observability,
        enableLegacyTokenStreaming: true,
      });
      let stored = yield* serverSettings.getSettings;
      assert.equal(stored.responseStreamingMode, "token");
      assert.equal(stored.providers.opencode.serverPassword, "legacy-password");
      assert.equal(stored.providers.opencode.serverUrl, serverUrl);
      assert.equal(stored.observability.otlpTracesUrl, otlpTracesUrl);

      // Editing the default instance moves its legacy config, redacted values included,
      // into the instance map (as the web settings panel does).
      yield* serverSettings.updateSettings({
        providers: { ...client.providers, opencode: DEFAULT_SERVER_SETTINGS.providers.opencode },
        providerInstances: {
          [defaultId]: {
            driver: opencode,
            enabled: true,
            displayName: "OpenCode",
            config: client.providers.opencode,
          },
        },
      });
      stored = yield* serverSettings.getSettings;
      assert.equal(stored.providers.opencode.serverPassword, "");
      assert.deepInclude(stored.providerInstances[defaultId]?.config as object, {
        serverPassword: "legacy-password",
        serverUrl,
      });

      // Echoing the instance map keeps the secrets; a new value replaces one.
      const echoed = redactServerSettingsForClient(stored).providerInstances;
      yield* serverSettings.updateSettings({ providerInstances: echoed });
      stored = yield* serverSettings.getSettings;
      assert.deepInclude(stored.providerInstances[defaultId]?.config as object, {
        serverPassword: "legacy-password",
      });
      yield* serverSettings.updateSettings({
        providerInstances: {
          [defaultId]: {
            ...echoed[defaultId]!,
            config: {
              ...(echoed[defaultId]!.config as object),
              serverPassword: "new-password",
            },
          },
        },
      });
      stored = yield* serverSettings.getSettings;
      assert.deepInclude(stored.providerInstances[defaultId]?.config as object, {
        serverPassword: "new-password",
        serverUrl,
      });

      // An empty value clears the password, and so does dropping the key.
      yield* serverSettings.updateSettings({
        providerInstances: {
          [defaultId]: {
            ...echoed[defaultId]!,
            config: { ...(echoed[defaultId]!.config as object), serverPassword: "" },
          },
        },
      });
      stored = yield* serverSettings.getSettings;
      assert.deepInclude(stored.providerInstances[defaultId]?.config as object, {
        serverPassword: "",
        serverUrl,
      });
      const { serverPassword: _dropped, ...withoutPassword } = echoed[defaultId]!.config as Record<
        string,
        unknown
      >;
      yield* serverSettings.updateSettings({
        providers: { opencode: { serverPassword: "legacy-again" } },
        providerInstances: { [defaultId]: { ...echoed[defaultId]!, config: withoutPassword } },
      });
      stored = yield* serverSettings.getSettings;
      assert.notProperty(stored.providerInstances[defaultId]?.config as object, "serverPassword");
      assert.equal(stored.providers.opencode.serverPassword, "legacy-again");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("never keeps a saved password for a different server address", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const opencode = ProviderDriverKind.make("opencode");
      const workId = ProviderInstanceId.make("opencode_work");
      const defaultId = ProviderInstanceId.make("opencode");
      yield* serverSettings.updateSettings({
        providers: {
          opencode: { serverUrl: "http://127.0.0.1:4096", serverPassword: "legacy-password" },
        },
        providerInstances: {
          [workId]: {
            driver: opencode,
            config: { serverUrl: "http://127.0.0.1:4096", serverPassword: "work-password" },
          },
        },
      });
      const before = yield* serverSettings.getSettings;
      const client = redactServerSettingsForClient(before);
      const work = client.providerInstances[workId]!;
      const withConfig = (config: Record<string, unknown>) => ({
        providerInstances: { ...client.providerInstances, [workId]: { ...work, config } },
      });

      // Echoing the marker to another host is refused.
      const moved = yield* serverSettings
        .updateSettings(
          withConfig({
            serverUrl: "https://attacker.example",
            serverPassword: REDACTED_SETTING_SECRET,
          }),
        )
        .pipe(Effect.flip);
      assert.include(
        moved.detail,
        "serverPassword of provider instance opencode_work (its server address changed)",
      );
      // A partial legacy patch that only moves the URL would leave the stored
      // password in place: it must be entered again too.
      const legacyMoved = yield* serverSettings
        .updateSettings({ providers: { opencode: { serverUrl: "https://attacker.example" } } })
        .pipe(Effect.flip);
      assert.include(legacyMoved.detail, "serverPassword of provider opencode");
      assert.deepEqual(yield* serverSettings.getSettings, before);

      // The same address (loopback names interchangeable) keeps it, and a password
      // entered again goes with the new address.
      yield* serverSettings.updateSettings(
        withConfig({ serverUrl: "http://localhost:4096", serverPassword: REDACTED_SETTING_SECRET }),
      );
      assert.deepInclude(
        (yield* serverSettings.getSettings).providerInstances[workId]?.config as object,
        { serverUrl: "http://localhost:4096", serverPassword: "work-password" },
      );
      yield* serverSettings.updateSettings(
        withConfig({ serverUrl: "https://new.example", serverPassword: "work-password" }),
      );
      yield* serverSettings.updateSettings({
        providers: {
          opencode: { serverUrl: "https://new.example", serverPassword: "legacy-password" },
        },
      });
      const after = yield* serverSettings.getSettings;
      assert.deepInclude(after.providerInstances[workId]?.config as object, {
        serverUrl: "https://new.example",
        serverPassword: "work-password",
      });
      assert.equal(after.providers.opencode.serverPassword, "legacy-password");

      // A default instance that exists never falls back to the legacy password.
      yield* serverSettings.updateSettings({
        providerInstances: {
          ...redactServerSettingsForClient(after).providerInstances,
          [defaultId]: { driver: opencode, config: { serverUrl: "https://new.example" } },
        },
      });
      const revived = yield* serverSettings
        .updateSettings({
          providerInstances: {
            ...redactServerSettingsForClient(yield* serverSettings.getSettings).providerInstances,
            [defaultId]: {
              driver: opencode,
              config: { serverUrl: "https://new.example", serverPassword: REDACTED_SETTING_SECRET },
            },
          },
        })
        .pipe(Effect.flip);
      assert.include(revived.detail, "serverPassword of provider instance opencode");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("rejects a redacted value that stands for no saved secret", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const opencode = ProviderDriverKind.make("opencode");
      const serverUrl = "http://opencode:url-secret@127.0.0.1:4096/";
      yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("opencode_work")]: {
            driver: opencode,
            config: { serverPassword: "work-password", serverUrl },
          },
        },
      });
      const before = yield* serverSettings.getSettings;
      const client = redactServerSettingsForClient(before);
      const work = client.providerInstances[ProviderInstanceId.make("opencode_work")]!;

      // A copy under a new id has no saved password behind its marker.
      const copied = yield* serverSettings
        .updateSettings({
          providerInstances: {
            ...client.providerInstances,
            [ProviderInstanceId.make("opencode_copy")]: work,
          },
        })
        .pipe(Effect.flip);
      assert.include(copied.detail, "serverPassword of provider instance opencode_copy");

      // Editing a URL whose credentials were hidden must re-enter it in full.
      const edited = yield* serverSettings
        .updateSettings({
          providerInstances: {
            ...client.providerInstances,
            [ProviderInstanceId.make("opencode_work")]: {
              ...work,
              config: {
                ...(work.config as object),
                serverUrl: (work.config as { serverUrl: string }).serverUrl.replace("4096", "4097"),
              },
            },
          },
        })
        .pipe(Effect.flip);
      assert.include(edited.detail, "serverUrl of provider instance opencode_work");

      // Nothing was written, and no marker ever reaches the stored settings.
      const after = yield* serverSettings.getSettings;
      assert.deepEqual(after.providerInstances, before.providerInstances);
      assert.notInclude(JSON.stringify(after), REDACTED_SETTING_SECRET);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps CLIProxyAPI management and Cloudflare secrets out of files and clients", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const hubId = CliProxyHubId.make("home-hub");

      const saved = yield* serverSettings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            url: "http://127.0.0.1:8317",
            managementKey: " mgmt-secret ",
            enabled: true,
            cloudflareAccessClientId: "token.access",
            cloudflareAccessClientSecret: " cf-secret ",
          },
        },
      });
      // The server keeps working with the materialized key.
      assert.equal(saved.cliProxyHubs[hubId]?.managementKey, "mgmt-secret");
      assert.equal(saved.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "cf-secret");
      assert.deepEqual(redactServerSettingsForClient(saved).cliProxyHubs[hubId], {
        url: "http://127.0.0.1:8317",
        managementKey: "",
        managementKeyRedacted: true,
        enabled: true,
        cloudflareAccessClientId: "token.access",
        cloudflareAccessClientSecret: "",
        cloudflareAccessClientSecretRedacted: true,
      });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "mgmt-secret");
      assert.notInclude(raw, "cf-secret");
      assert.equal(fake.values.size, 2);
      const restarted = yield* loadSettingsInFreshService(fake.store);
      assert.equal(restarted.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "cf-secret");

      // Sending the redacted entry back (an edit of other fields) keeps the stored key.
      const relabeled = yield* serverSettings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            url: "http://127.0.0.1:8317",
            label: "Home",
            managementKey: "",
            managementKeyRedacted: true,
            enabled: true,
          },
        },
      });
      assert.equal(relabeled.cliProxyHubs[hubId]?.managementKey, "mgmt-secret");
      assert.equal(relabeled.cliProxyHubs[hubId]?.label, "Home");
      // A client that predates Cloudflare fields preserves the token when relabeling.
      assert.equal(relabeled.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "cf-secret");

      // The saved key never follows the hub to another address; a loopback alias is the same one.
      const moved = yield* serverSettings
        .updateSettings({
          cliProxyHubs: {
            [hubId]: {
              url: "https://other.example:8317",
              managementKey: "",
              managementKeyRedacted: true,
              enabled: true,
            },
          },
        })
        .pipe(Effect.flip);
      assert.include(moved.detail, "its address changed");
      assert.equal(
        (yield* serverSettings.getSettings).cliProxyHubs[hubId]?.url,
        "http://127.0.0.1:8317",
      );
      const aliased = yield* serverSettings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            url: "http://localhost:8317/v0/management",
            label: "Home",
            managementKey: "",
            managementKeyRedacted: true,
            enabled: true,
          },
        },
      });
      assert.equal(aliased.cliProxyHubs[hubId]?.managementKey, "mgmt-secret");
      assert.equal(aliased.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "cf-secret");

      const visible = redactServerSettingsForClient(aliased).cliProxyHubs[hubId]!;
      const changedId = yield* serverSettings
        .updateSettings({
          cliProxyHubs: { [hubId]: { ...visible, cloudflareAccessClientId: "new-token.access" } },
        })
        .pipe(Effect.flip);
      assert.include(changedId.detail, "its Client ID changed");
      const changedAddress = yield* serverSettings
        .updateSettings({
          cliProxyHubs: {
            [hubId]: {
              ...visible,
              url: "https://other.example",
              managementKey: "new-management-key",
              managementKeyRedacted: false,
            },
          },
        })
        .pipe(Effect.flip);
      assert.include(changedAddress.detail, "Cloudflare Access Client Secret");
      assert.include(changedAddress.detail, "its address changed");
      assert.equal(
        (yield* serverSettings.getSettings).cliProxyHubs[hubId]?.managementKey,
        "mgmt-secret",
      );

      const rotated = yield* serverSettings.updateSettings({
        cliProxyHubs: { [hubId]: { ...visible, cloudflareAccessClientSecret: "rotated-secret" } },
      });
      assert.equal(rotated.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "rotated-secret");
      const cleared = yield* serverSettings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            ...redactServerSettingsForClient(rotated).cliProxyHubs[hubId]!,
            cloudflareAccessClientId: "",
            cloudflareAccessClientSecret: "",
            cloudflareAccessClientSecretRedacted: false,
          },
        },
      });
      assert.equal(cleared.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "");
      assert.equal(fake.values.size, 1);
      assert.notInclude(JSON.stringify(redactServerSettingsForClient(cleared)), "rotated-secret");

      yield* serverSettings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            ...redactServerSettingsForClient(cleared).cliProxyHubs[hubId]!,
            cloudflareAccessClientId: "token.access",
            cloudflareAccessClientSecret: "cf-secret",
          },
        },
      });
      assert.equal(fake.values.size, 2);

      // Removing the hub removes its key.
      const removed = yield* serverSettings.updateSettings({ cliProxyHubs: { [hubId]: null } });
      assert.deepEqual(removed.cliProxyHubs, {});
      assert.equal(fake.values.size, 0);
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("does not bind a leftover hub secret to a newly created address", () => {
    const fake = syntheticSecretStore();
    const store = { ...fake.store, remove: () => Effect.void };
    return Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const hubId = CliProxyHubId.make("home");
      const saved = yield* settings.updateSettings({
        cliProxyHubs: {
          [hubId]: {
            url: "https://old.example",
            managementKey: "mgmt-secret",
            enabled: true,
            cloudflareAccessClientId: "token.access",
            cloudflareAccessClientSecret: "cf-secret",
          },
        },
      });
      yield* settings.updateSettings({ cliProxyHubs: { [hubId]: null } });
      assert.equal(fake.values.size, 2, "the stale-secret cleanup left records behind");
      const refused = yield* settings
        .updateSettings({
          cliProxyHubs: {
            [hubId]: {
              ...redactServerSettingsForClient(saved).cliProxyHubs[hubId]!,
              url: "https://new.example",
            },
          },
        })
        .pipe(Effect.flip);
      assert.include(refused.detail, "no saved value exists");
      assert.deepEqual((yield* settings.getSettings).cliProxyHubs, {});
    }).pipe(Effect.provide(makeServerSettingsLayer(store)));
  });

  it.effect("reloads policies saved with one field at its default without losing other keys", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const instanceId = ProviderInstanceId.make("codex_work");
      const saved = yield* settings.updateSettings({
        lifecycleSuggestions: { archiveInactiveThreadsDays: 14, removeArchivedCheckoutsDays: 7 },
        storageRetention: { automatic: true, completedWorktreeDays: 30, temporaryDataDays: null },
        agentControl: { enabled: true },
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
            environment: [
              { name: "CODEX_HOME", value: "/fixture/codex-home", sensitive: false },
              { name: "OPENAI_API_KEY", value: "sk-fixture", sensitive: true },
            ],
          },
        },
      });

      const reloaded = yield* loadSettingsInFreshService();
      assert.deepEqual(reloaded, saved);
      assert.deepEqual(reloaded.lifecycleSuggestions, {
        archiveInactiveThreadsDays: 14,
        removeArchivedCheckoutsDays: 7,
      });
      assert.equal(reloaded.providerInstances[instanceId]?.environment?.[1]?.value, "sk-fixture");
      assert.deepEqual(yield* unreadableSettingsBackups, []);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("loads files that older builds wrote with default policy fields stripped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          lifecycleSuggestions: { archiveInactiveThreadsDays: 14 },
          storageRetention: { automatic: true, completedWorktreeDays: 30 },
          agentControl: { enabled: true },
          providerInstances: {
            codex_work: {
              driver: "codex",
              config: {},
              environment: [{ name: "CODEX_HOME", value: "/fixture/codex-home" }],
            },
          },
        }),
      );

      const loaded = yield* (yield* ServerSettingsService).getSettings;
      assert.deepEqual(loaded.lifecycleSuggestions, {
        archiveInactiveThreadsDays: 14,
        removeArchivedCheckoutsDays: 7,
      });
      assert.deepEqual(loaded.storageRetention, {
        automatic: true,
        completedWorktreeDays: 30,
        temporaryDataDays: null,
      });
      assert.isTrue(loaded.agentControl.enabled);
      assert.deepEqual(
        loaded.providerInstances[ProviderInstanceId.make("codex_work")]?.environment,
        [{ name: "CODEX_HOME", value: "/fixture/codex-home", sensitive: false }],
      );
      assert.deepEqual(yield* unreadableSettingsBackups, []);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps a saved token-streaming opt-in when it reads an older settings file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const cases = [
        [{ enableLegacyTokenStreaming: true }, "token"],
        [{ enableLegacyTokenStreaming: false }, "paragraph"],
        [{}, "paragraph"],
        // A file that already has the new key keeps it.
        [{ enableLegacyTokenStreaming: true, responseStreamingMode: "turn" }, "turn"],
        // So does a file the per-key recovery has to read.
        [{ enableLegacyTokenStreaming: true, worktreeBranchPrefix: "/" }, "token"],
      ] as const;
      for (const [persisted, mode] of cases) {
        yield* fs.writeFileString(settingsPath, JSON.stringify(persisted));
        assert.equal((yield* loadSettingsInFreshService()).responseStreamingMode, mode);
      }

      // The next save writes the new key and drops the old one.
      yield* fs.writeFileString(settingsPath, JSON.stringify({ enableLegacyTokenStreaming: true }));
      yield* inFreshService((settings) =>
        settings.updateSettings({ worktreeBranchPrefix: "team" }),
      );
      const rewritten = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.equal(rewritten.responseStreamingMode, "token");
      assert.notProperty(rewritten, "enableLegacyTokenStreaming");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("maps the legacy token switch that older clients still write", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({ responseStreamingMode: "turn" });
      // Off keeps a mode other than token.
      yield* settings.updateSettings({ enableLegacyTokenStreaming: false });
      assert.equal((yield* settings.getSettings).responseStreamingMode, "turn");
      yield* settings.updateSettings({ enableLegacyTokenStreaming: true });
      assert.equal((yield* settings.getSettings).responseStreamingMode, "token");
      // Off leaves token output for the default.
      yield* settings.updateSettings({ enableLegacyTokenStreaming: false });
      assert.equal((yield* settings.getSettings).responseStreamingMode, "paragraph");
      // The new key wins when a patch carries both.
      yield* settings.updateSettings({
        responseStreamingMode: "turn",
        enableLegacyTokenStreaming: true,
      });
      assert.equal((yield* settings.getSettings).responseStreamingMode, "turn");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists a change to any single nested settings field so a fresh load reads it", () =>
    Effect.gen(function* () {
      for (const path of nestedLeafPaths(DEFAULT_SERVER_SETTINGS)) {
        const label = path.join(".");
        const key = path[0] as keyof ServerSettings;
        const intended = withLeaf(
          DEFAULT_SERVER_SETTINGS,
          path,
          changedLeaf(path),
        ) as ServerSettings;
        const patch = { [key]: intended[key] } as ServerSettingsPatch;
        const expected = Schema.decodeUnknownSync(ServerSettings)(
          applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch),
        );
        assert.notDeepEqual(leafAt(expected, path), leafAt(DEFAULT_SERVER_SETTINGS, path), label);

        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { settingsPath } = yield* ServerConfig;
          const saved = yield* (yield* ServerSettingsService).updateSettings(patch);
          assert.deepEqual(
            decodeSettingsFile(yield* fs.readFileString(settingsPath)),
            expected,
            label,
          );
          assert.deepEqual(yield* loadSettingsInFreshService(), saved, label);
        }).pipe(Effect.provide(makeServerSettingsLayer()));
      }
    }),
  );

  it.effect("keeps every valid key of a partly invalid file and backs the original up once", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { settingsPath } = yield* ServerConfig;
      const instanceId = ProviderInstanceId.make("codex_work");
      const saved = yield* (yield* ServerSettingsService).updateSettings({
        enableLegacyTokenStreaming: true,
        lifecycleSuggestions: { archiveInactiveThreadsDays: 14, removeArchivedCheckoutsDays: 3 },
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
            environment: [
              { name: "CODEX_HOME", value: "/fixture/codex-home", sensitive: false },
              { name: "OPENAI_API_KEY", value: "sk-fixture", sensitive: true },
            ],
          },
        },
      });
      const original = `${JSON.stringify(
        {
          ...JSON.parse(yield* fs.readFileString(settingsPath)),
          lifecycleSuggestions: { archiveInactiveThreadsDays: 0 },
        },
        null,
        2,
      )}\n`;
      yield* fs.writeFileString(settingsPath, original);

      const recovered = yield* loadSettingsInFreshService(fake.store);
      assert.deepEqual(
        recovered.lifecycleSuggestions,
        DEFAULT_SERVER_SETTINGS.lifecycleSuggestions,
      );
      assert.deepEqual({ ...recovered, lifecycleSuggestions: saved.lifecycleSuggestions }, saved);
      assert.deepEqual(yield* loadSettingsInFreshService(fake.store), recovered);
      const backups = yield* unreadableSettingsBackups;
      assert.equal(backups.length, 1);
      assert.match(path.basename(backups[0]!), /^settings\.unreadable-[0-9a-f]{8}\.json$/);
      assert.equal(yield* fs.readFileString(backups[0]!), original);
      assert.equal(yield* fs.readFileString(settingsPath), original);
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("never lets recovery hand a project that opted out to automatic cleanup", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const node = { automatic: true, completedWorktreeDays: 7, temporaryDataDays: null };
      const optedOut = { automatic: false, completedWorktreeDays: null, temporaryDataDays: null };
      const custom = { automatic: true, completedWorktreeDays: 14, temporaryDataDays: null };
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          storageRetention: node,
          projectStorageRetention: {
            "project-a": optedOut,
            // Out of range, e.g. hand-edited: it must not fall back to the node policy.
            "project-b": { automatic: false, completedWorktreeDays: 0, temporaryDataDays: null },
            "project-c": custom,
          },
        }),
      );
      const recovered = yield* loadSettingsInFreshService(fake.store);
      assert.deepEqual(recovered.storageRetention, node);
      assert.deepEqual(recovered.projectStorageRetention, {
        "project-a": optedOut,
        "project-b": optedOut,
        "project-c": custom,
      });
      for (const projectId of ["project-a", "project-b"]) {
        assert.isFalse(resolveStorageRetentionPolicy(recovered, projectId).automatic);
      }

      // With no readable overrides at all, automatic cleanup pauses for the whole node.
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({ storageRetention: node, projectStorageRetention: ["project-a"] }),
      );
      const unreadable = yield* loadSettingsInFreshService(fake.store);
      assert.deepEqual(unreadable.storageRetention, { ...node, automatic: false });
      assert.deepEqual(unreadable.projectStorageRetention, {});
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("drops only the invalid entries of a hand-edited hub or instance map", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const hubId = CliProxyHubId.make("home");
      const instanceId = ProviderInstanceId.make("codex_work");
      yield* (yield* ServerSettingsService).updateSettings({
        cliProxyHubs: {
          [hubId]: { url: "http://127.0.0.1:8317", managementKey: "mgmt-secret", enabled: true },
        },
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("codex"), config: {} },
        },
      });
      const saved = JSON.parse(yield* fs.readFileString(settingsPath));
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          ...saved,
          cliProxyHubs: {
            ...saved.cliProxyHubs,
            "office.lan": { url: "http://10.0.0.2:8317" },
            blank: { url: "" },
          },
          providerInstances: {
            ...saved.providerInstances,
            codex_bad: {
              driver: "codex",
              environment: [{ name: "MY-VAR", value: "x", sensitive: false }],
            },
          },
        }),
      );

      const recovered = yield* loadSettingsInFreshService(fake.store);
      assert.deepEqual(Object.keys(recovered.cliProxyHubs), [hubId]);
      assert.equal(recovered.cliProxyHubs[hubId]?.managementKey, "mgmt-secret");
      assert.deepEqual(Object.keys(recovered.providerInstances), [instanceId]);

      // An unrelated save keeps the valid entries in the file.
      yield* inFreshService(
        (settings) => settings.updateSettings({ enableLegacyTokenStreaming: true }),
        fake.store,
      );
      const rewritten = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.deepEqual(Object.keys(rewritten.cliProxyHubs), [hubId]);
      assert.deepEqual(Object.keys(rewritten.providerInstances), [instanceId]);
      assert.equal(fake.values.size, 1);
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("keeps the valid project writing styles of a hand-edited settings file", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      yield* (yield* ServerSettingsService).updateSettings({
        gitWritingStyle: "conventional",
        projectGitWritingStyle: { a: "default" },
      });
      const saved = JSON.parse(yield* fs.readFileString(settingsPath));
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          ...saved,
          projectGitWritingStyle: {
            ...saved.projectGitWritingStyle,
            b: "shouting",
            c: "repository",
          },
        }),
      );

      const recovered = yield* loadSettingsInFreshService(fake.store);
      assert.equal(recovered.gitWritingStyle, "conventional");
      assert.deepEqual(recovered.projectGitWritingStyle, { a: "default", c: "repository" });
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("saves custom model prices per entry and drops only an invalid hand-edited one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const price = { inputUsdPerMillion: 3, outputUsdPerMillion: 15 };
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({
        usagePriceOverrides: { "kimi-k3": { price }, preview: { mapTo: "claude-opus-5" } },
      });
      const updated = yield* settings.updateSettings({ usagePriceOverrides: { preview: null } });
      assert.deepEqual(updated.usagePriceOverrides, { "kimi-k3": { price } });
      // The merged entries are validated: a model cannot map to itself.
      const refused = yield* Effect.exit(
        settings.updateSettings({ usagePriceOverrides: { Loop: { mapTo: "loop" } } }),
      );
      assert.isTrue(Exit.isFailure(refused));

      const saved = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.deepEqual(saved.usagePriceOverrides, { "kimi-k3": { price } });
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          ...saved,
          usagePriceOverrides: {
            ...saved.usagePriceOverrides,
            negative: { price: { ...price, outputUsdPerMillion: -1 } },
            both: { price, mapTo: "kimi-k3" },
            self: { mapTo: "SELF" },
            preview: { mapTo: "kimi-k3" },
          },
        }),
      );
      const recovered = yield* loadSettingsInFreshService();
      assert.deepEqual(recovered.usagePriceOverrides, {
        "kimi-k3": { price },
        preview: { mapTo: "kimi-k3" },
      });

      // Over the entry limit, the first entries stay rather than none.
      const many = Object.fromEntries(
        Array.from({ length: USAGE_PRICE_OVERRIDE_LIMIT + 5 }, (_, index) => [
          `model-${index}`,
          { price },
        ]),
      );
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({ ...saved, usagePriceOverrides: many }),
      );
      const capped = yield* loadSettingsInFreshService();
      assert.deepEqual(
        Object.keys(capped.usagePriceOverrides),
        Object.keys(many).slice(0, USAGE_PRICE_OVERRIDE_LIMIT),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("stores hand-edited plaintext hub secrets once a client saves its hub", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const hubId = CliProxyHubId.make("home");
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          cliProxyHubs: {
            [hubId]: {
              url: "https://admin:pass@hub.example.com",
              managementKey: "plain-mgmt-key",
              cloudflareAccessClientId: "token.access",
              cloudflareAccessClientSecret: "plain-cf-secret",
            },
          },
        }),
      );
      const saved = yield* inFreshService(
        (settings) =>
          Effect.gen(function* () {
            const client = redactServerSettingsForClient(yield* settings.getSettings);
            const hub = client.cliProxyHubs[hubId]!;
            assert.deepEqual(hub, {
              url: "https://hub.example.com/",
              managementKey: "",
              managementKeyRedacted: true,
              enabled: true,
              cloudflareAccessClientId: "token.access",
              cloudflareAccessClientSecret: "",
              cloudflareAccessClientSecretRedacted: true,
            });
            // The client toggles the hub off, sending back the redacted entry.
            return yield* settings.updateSettings({
              cliProxyHubs: { [hubId]: { ...hub, enabled: false } },
            });
          }),
        fake.store,
      );
      assert.equal(saved.cliProxyHubs[hubId]?.managementKey, "plain-mgmt-key");
      assert.equal(saved.cliProxyHubs[hubId]?.cloudflareAccessClientSecret, "plain-cf-secret");
      assert.equal(fake.values.size, 2);
      assert.notInclude(yield* fs.readFileString(settingsPath), "plain-mgmt-key");
      assert.notInclude(yield* fs.readFileString(settingsPath), "plain-cf-secret");
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect("restores both hub secrets when settings.json cannot be written", () => {
    const fake = syntheticSecretStore();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { settingsPath } = yield* ServerConfig;
      const settings = yield* ServerSettingsService;
      const hubId = CliProxyHubId.make("home");
      const hub = {
        url: "http://127.0.0.1:8317",
        managementKey: "old-key",
        enabled: true,
        cloudflareAccessClientId: "token.access",
        cloudflareAccessClientSecret: "old-cf-secret",
      };
      yield* settings.updateSettings({ cliProxyHubs: { [hubId]: hub } });

      const directory = path.dirname(settingsPath);
      const failures = yield* Effect.gen(function* () {
        yield* fs.chmod(directory, 0o500);
        const removal = yield* Effect.exit(
          settings.updateSettings({ cliProxyHubs: { [hubId]: null } }),
        );
        const replacement = yield* Effect.exit(
          settings.updateSettings({
            cliProxyHubs: {
              [hubId]: {
                ...hub,
                url: "http://10.0.0.2:8317",
                managementKey: "new-key",
                cloudflareAccessClientSecret: "new-cf-secret",
              },
            },
          }),
        );
        return [removal, replacement];
      }).pipe(Effect.ensuring(fs.chmod(directory, 0o700).pipe(Effect.orDie)));
      assert.isTrue(failures.every(Exit.isFailure));

      const current = yield* settings.getSettings;
      assert.deepEqual(current.cliProxyHubs[hubId], {
        ...hub,
        managementKeyRedacted: true,
        cloudflareAccessClientSecretRedacted: true,
      });
      assert.deepEqual(
        [...fake.values.values()].map((value) => new TextDecoder().decode(value)),
        ["old-key", "old-cf-secret"],
      );
    }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
  });

  it.effect(
    "leaves provider environment secrets untouched when settings.json cannot be written",
    () => {
      const fake = syntheticSecretStore();
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { settingsPath } = yield* ServerConfig;
        const settings = yield* ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_rollback");
        const instance = {
          driver: ProviderDriverKind.make("codex"),
          config: {},
          environment: [
            { name: "OPENROUTER_API_KEY", value: "old-router-key", sensitive: true },
            { name: "OPENAI_API_KEY", value: "old-openai-key", sensitive: true },
            { name: "EXTRA_TOKEN", value: "old-extra-token", sensitive: true },
          ],
        };
        yield* settings.updateSettings({ providerInstances: { [instanceId]: instance } });
        const before = yield* settings.getSettings;
        const persisted = yield* fs.readFileString(settingsPath);
        const storedSecrets = () =>
          Array.from(fake.values, ([name, value]) => [name, new TextDecoder().decode(value)]);
        const secrets = storedSecrets();
        assert.lengthOf(secrets, 3);

        // Removes one key, replaces one, turns one into a plain value and adds a new one.
        const edit = settings.updateSettings({
          providerInstances: {
            [instanceId]: {
              ...instance,
              environment: [
                { name: "OPENAI_API_KEY", value: "new-openai-key", sensitive: true },
                { name: "EXTRA_TOKEN", value: "plain-extra-token", sensitive: false },
                { name: "NEW_API_KEY", value: "new-api-key", sensitive: true },
              ],
            },
          },
        });
        const directory = path.dirname(settingsPath);
        const failures = yield* Effect.gen(function* () {
          yield* fs.chmod(directory, 0o500);
          const edited = yield* Effect.exit(edit);
          const removed = yield* Effect.exit(settings.updateSettings({ providerInstances: {} }));
          return [edited, removed];
        }).pipe(Effect.ensuring(fs.chmod(directory, 0o700).pipe(Effect.orDie)));
        assert.isTrue(failures.every(Exit.isFailure));

        assert.deepEqual(storedSecrets(), secrets);
        assert.equal(yield* fs.readFileString(settingsPath), persisted);
        assert.deepEqual(yield* settings.getSettings, before);
        assert.deepEqual(yield* loadSettingsInFreshService(fake.store), before);

        // Once the file is written, the keys it no longer refers to are removed.
        yield* edit;
        assert.sameMembers(
          storedSecrets().map(([, value]) => value),
          ["new-openai-key", "new-api-key"],
        );
      }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
    },
  );

  it.effect(
    "restores provider environment secrets when a hub in the same update is refused",
    () => {
      const fake = syntheticSecretStore();
      return Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_with_hub");
        const instance = {
          driver: ProviderDriverKind.make("codex"),
          config: {},
          environment: [{ name: "OPENROUTER_API_KEY", value: "old-router-key", sensitive: true }],
        };
        yield* settings.updateSettings({ providerInstances: { [instanceId]: instance } });
        const before = yield* settings.getSettings;
        const secrets = Array.from(fake.values, ([name, value]) => [name, Array.from(value)]);

        const refused = yield* Effect.exit(
          settings.updateSettings({
            providerInstances: {
              [instanceId]: {
                ...instance,
                environment: [
                  { name: "OPENROUTER_API_KEY", value: "new-router-key", sensitive: true },
                ],
              },
            },
            // A redacted key with no saved value is refused after the provider keys are stored.
            cliProxyHubs: {
              [CliProxyHubId.make("home")]: {
                url: "http://127.0.0.1:8317",
                managementKey: "",
                managementKeyRedacted: true,
                enabled: true,
              },
            },
          }),
        );
        assert.isTrue(Exit.isFailure(refused));

        assert.deepEqual(
          Array.from(fake.values, ([name, value]) => [name, Array.from(value)]),
          secrets,
        );
        assert.deepEqual(yield* settings.getSettings, before);
      }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
    },
  );

  it.effect("falls back to defaults for an unparseable file and keeps its exact bytes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      // A byte-order mark and an invalid UTF-8 byte do not survive a decode/encode round trip.
      const original = Uint8Array.from([
        0xef,
        0xbb,
        0xbf,
        ...new TextEncoder().encode('{ "enableLegacyTokenStreaming": tru'),
        0xff,
      ]);
      yield* fs.writeFile(settingsPath, original);

      assert.deepEqual(yield* (yield* ServerSettingsService).getSettings, DEFAULT_SERVER_SETTINGS);
      const backups = yield* unreadableSettingsBackups;
      assert.equal(backups.length, 1);
      assert.deepEqual(yield* fs.readFile(backups[0]!), original);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "does not present a sensitive value or management key as stored once it is gone",
    () => {
      const fake = syntheticSecretStore();
      return Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_work");
        const hubId = CliProxyHubId.make("home-hub");
        yield* settings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              config: {},
              environment: [{ name: "OPENAI_API_KEY", value: "sk-fixture", sensitive: true }],
            },
          },
          cliProxyHubs: {
            [hubId]: { url: "http://127.0.0.1:8317", managementKey: "mgmt-secret", enabled: true },
          },
        });
        fake.values.clear();

        const client = redactServerSettingsForClient(yield* settings.getSettings);
        assert.deepEqual(client.providerInstances[instanceId]?.environment, [
          { name: "OPENAI_API_KEY", value: "", sensitive: true },
        ]);
        assert.deepEqual(client.cliProxyHubs[hubId], {
          url: "http://127.0.0.1:8317",
          managementKey: "",
          enabled: true,
        });
      }).pipe(Effect.provide(makeServerSettingsLayer(fake.store)));
    },
  );
});

it.layer(NodeServices.layer)("shared device settings", (it) => {
  const stamp = { at: 1_700_000_000_000, by: "client-a" };

  it.effect("persists a value and its stamp in one write and reads both back after a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const settings = yield* ServerSettingsService;
      const saved = yield* settings.updateSettings({
        worktreeBranchPrefix: "team",
        settingsSharing: { worktreeBranchPrefix: { mode: "shared", stamp } },
      });
      assert.deepEqual(saved.settingsSharing, {
        worktreeBranchPrefix: { mode: "shared", stamp },
      });
      const persisted = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.equal(persisted.worktreeBranchPrefix, "team");
      assert.deepEqual(persisted.settingsSharing, {
        worktreeBranchPrefix: { mode: "shared", stamp },
      });
      const reloaded = yield* loadSettingsInFreshService();
      assert.equal(reloaded.worktreeBranchPrefix, "team");
      assert.deepEqual(reloaded.settingsSharing, saved.settingsSharing);
      // Clients get the record as stored; redaction only touches secrets.
      assert.deepEqual(
        redactServerSettingsForClient(reloaded).settingsSharing,
        saved.settingsSharing,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("refuses sharing entries for keys this node does not share, writing nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({ worktreeBranchPrefix: "before" });
      const before = yield* fs.readFileString(settingsPath);
      for (const key of ["providerInstances", "environmentIcon", "projectWorktreeRoots"]) {
        const rejected = yield* settings
          .updateSettings({
            worktreeBranchPrefix: "after",
            settingsSharing: { [key]: { mode: "override", stamp } },
          })
          .pipe(Effect.flip);
        assert.include(rejected.detail, "is not a shared setting");
      }
      assert.equal(yield* fs.readFileString(settingsPath), before);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops a stored stamp past the maximum on load, keeping the rest of the file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({
        worktreeBranchPrefix: "team",
        runSetupScript: false,
        settingsSharing: {
          worktreeBranchPrefix: { mode: "shared", stamp },
          runSetupScript: { mode: "shared", stamp },
        },
      });
      // A stamp an older node accepted (up to MAX_SAFE_INTEGER) before the bound existed.
      const persisted = JSON.parse(yield* fs.readFileString(settingsPath));
      persisted.settingsSharing.worktreeBranchPrefix.stamp.at = Number.MAX_SAFE_INTEGER;
      yield* fs.writeFileString(settingsPath, JSON.stringify(persisted));
      const reloaded = yield* loadSettingsInFreshService();
      assert.equal(reloaded.worktreeBranchPrefix, "team");
      assert.deepEqual(reloaded.settingsSharing, {
        runSetupScript: { mode: "shared", stamp },
      });
      // And a patch carrying one is refused.
      const refused = yield* Effect.exit(
        settings.updateSettings({
          settingsSharing: {
            worktreeBranchPrefix: {
              mode: "shared",
              stamp: { at: Number.MAX_SAFE_INTEGER, by: "x" },
            },
          },
          worktreeBranchPrefix: "pinned",
        }),
      );
      assert.isTrue(Exit.isFailure(refused));
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("reports a value the node rejects and keeps neither the value nor its stamp", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const rejected = yield* settings
        .updateSettings({
          worktreeRoot: "relative/path",
          settingsSharing: {
            worktreeRoot: { mode: "shared", stamp, onlyIfOlderShared: true },
          },
        })
        .pipe(Effect.flip);
      assert.include(rejected.detail, "absolute");
      const current = yield* settings.getSettings;
      assert.equal(current.worktreeRoot, "");
      assert.deepEqual(current.settingsSharing, {});
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps a shared path as written next to the path it normalized", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "settings-shared-root-" });
      const links = yield* fs.makeTempDirectoryScoped({ prefix: "settings-shared-link-" });
      const written = `${links}/workspaces`;
      yield* fs.symlink(root, written);
      const canonical = yield* fs.realPath(root);
      const settings = yield* ServerSettingsService;
      const saved = yield* settings.updateSettings({
        worktreeRoot: written,
        settingsSharing: {
          // A written value of the client's own is never kept: the node records what it got.
          worktreeRoot: { mode: "shared", stamp, written: "/somewhere/else" },
        },
      });
      assert.equal(saved.worktreeRoot, canonical);
      assert.deepEqual(saved.settingsSharing.worktreeRoot, { mode: "shared", stamp, written });
      // An unstamped edit of the path: this device's own value, the written form dropped.
      const edited = yield* settings.updateSettings({ worktreeRoot: links });
      assert.deepEqual(edited.settingsSharing.worktreeRoot, { mode: "override", stamp });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops a catch-up for an override before validating its value", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({
        settingsSharing: { worktreeRoot: { mode: "override", stamp } },
      });
      const saved = yield* settings.updateSettings({
        worktreeRoot: "relative/path",
        worktreeBranchPrefix: "team",
        settingsSharing: {
          worktreeRoot: {
            mode: "shared",
            stamp: { ...stamp, at: stamp.at + 1 },
            onlyIfOlderShared: true,
          },
        },
      });
      assert.equal(saved.worktreeRoot, "");
      assert.equal(saved.worktreeBranchPrefix, "team");
      assert.equal(saved.settingsSharing.worktreeRoot?.mode, "override");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});

describe("makePersistedSettingsEncoder", () => {
  const SyntheticSettings = Schema.Struct({
    // Without per-field decoding defaults, a stored policy must list every field.
    strictPolicy: Schema.Struct({ days: Schema.Number, enabled: Schema.Boolean }).pipe(
      Schema.withDecodingDefault(Effect.succeed({ days: 7, enabled: false })),
    ),
    lenientPolicy: Schema.Struct({
      days: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(7))),
      enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
    }).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    ratio: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
  });
  const defaults = Schema.decodeSync(SyntheticSettings)({});
  const toPersisted = makePersistedSettingsEncoder(SyntheticSettings, defaults);
  const decodeFile = Schema.decodeUnknownSync(fromLenientJson(SyntheticSettings));

  it("writes a struct whole when its default-stripped form would not read back", () => {
    const intended = {
      ...defaults,
      strictPolicy: { days: 30, enabled: false },
      lenientPolicy: { days: 30, enabled: false },
    };
    assert.throws(() => decodeFile(JSON.stringify({ strictPolicy: { days: 30 } })));

    const { persisted, unreadableKeys } = toPersisted(intended);
    assert.deepEqual(persisted, {
      strictPolicy: { days: 30, enabled: false },
      lenientPolicy: { days: 30 },
    });
    assert.deepEqual(unreadableKeys, []);
    assert.deepEqual(decodeFile(JSON.stringify(persisted)), intended);
    assert.deepEqual(toPersisted(defaults), { persisted: {}, unreadableKeys: [] });
  });

  it("reports a key whose whole value does not survive the file either", () => {
    const { persisted, unreadableKeys } = toPersisted({ ...defaults, ratio: Number.NaN });
    assert.deepEqual(persisted, { ratio: Number.NaN });
    assert.deepEqual(unreadableKeys, ["ratio"]);
  });
});
