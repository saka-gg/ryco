import {
  ProviderDriverKind,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
} from "@ryco/contracts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema, Scope } from "effect";

import { SecretResolutionError, type SecretProvider } from "../../secrets/SecretProvider.ts";
import { makeSecretResolver, SecretResolver } from "../../secrets/SecretResolver.ts";
import type { AnyProviderDriver, ProviderInstance } from "../ProviderDriver.ts";
import { makeProviderInstanceRegistry } from "./ProviderInstanceRegistryLive.ts";

const SECRET = "sk-registry-secret-never-shown";
const REFERENCE = "op://Work/Anthropic/credential";
const driverKind = ProviderDriverKind.make("fakeSecrets");

/** A driver that records the environment each `create` receives. */
const makeRecordingDriver = (created: Array<ProviderInstanceEnvironment>): AnyProviderDriver => ({
  driverKind,
  metadata: { displayName: "Fake secrets" },
  configSchema: Schema.Struct({}),
  defaultConfig: () => ({}),
  create: ({ instanceId, displayName, enabled, environment }) =>
    Effect.sync((): ProviderInstance => {
      created.push(environment);
      return {
        instanceId,
        driverKind,
        continuationIdentity: { driverKind, continuationKey: instanceId },
        displayName,
        enabled,
        snapshot: {} as never,
        adapter: {} as never,
        textGeneration: {} as never,
      };
    }),
});

const lockable = () => {
  const state = { locked: true };
  const provider: SecretProvider = {
    kind: "onePassword",
    read: (parsed) =>
      state.locked
        ? Effect.fail(
            new SecretResolutionError({
              provider: "onePassword",
              reference: parsed.reference,
              state: "locked",
              message: "1Password is locked or not signed in on this node.",
            }),
          )
        : Effect.succeed(Redacted.make(SECRET)),
  };
  return { provider, state };
};

const configMap = (enabled = true): ProviderInstanceConfigMap =>
  Object.fromEntries([
    [
      "with_reference",
      {
        driver: driverKind,
        enabled,
        environment: [
          { name: "ANTHROPIC_API_KEY", value: REFERENCE, sensitive: true },
          { name: "PLAIN", value: "visible", sensitive: false },
        ],
        config: {},
      },
    ],
    ["without_reference", { driver: driverKind, config: {} }],
  ]);

describe("ProviderInstanceRegistryLive — secret references", () => {
  it.live("builds with resolved values, and leaves only the instance that cannot read one", () =>
    Effect.gen(function* () {
      const created: Array<ProviderInstanceEnvironment> = [];
      const { provider, state } = lockable();
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const scope = yield* Scope.make();
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [makeRecordingDriver(created)],
        configMap: configMap(),
      }).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(SecretResolver, resolver),
      );

      // Locked: the other instance is live, this one is unavailable with a readable reason.
      expect((yield* registry.listInstances).map((instance) => instance.instanceId)).toEqual([
        "without_reference",
      ]);
      const [unavailable] = yield* registry.listUnavailable;
      expect(unavailable?.instanceId).toBe("with_reference");
      expect(unavailable?.unavailableReason).toBe(
        "Could not read ANTHROPIC_API_KEY from 1Password: 1Password is locked or not signed in on this node.",
      );

      // Unlocked: the same config map builds it, because a secret failure is retried.
      state.locked = false;
      yield* mutator.reconcile(configMap()).pipe(Effect.provideService(SecretResolver, resolver));
      expect(
        (yield* registry.listInstances).map((instance) => instance.instanceId).toSorted(),
      ).toEqual(["with_reference", "without_reference"]);
      expect(yield* registry.listUnavailable).toEqual([]);
      const resolved = created.find((environment) => environment.length === 2);
      expect(resolved?.[0]).toEqual({ name: "ANTHROPIC_API_KEY", value: SECRET, sensitive: true });
      expect(resolved?.[1]?.value).toBe("visible");

      // Nothing the registry publishes holds the value.
      const published = JSON.stringify({
        instances: (yield* registry.listInstances).map((instance) => ({
          id: instance.instanceId,
          name: instance.displayName,
        })),
        unavailable: yield* registry.listUnavailable,
      });
      expect(published).not.toContain(SECRET);
    }),
  );

  it.live("does not read the secrets of a disabled instance", () =>
    Effect.gen(function* () {
      const created: Array<ProviderInstanceEnvironment> = [];
      let reads = 0;
      const provider: SecretProvider = {
        kind: "onePassword",
        read: () =>
          Effect.sync(() => {
            reads += 1;
            return Redacted.make(SECRET);
          }),
      };
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const scope = yield* Scope.make();
      yield* makeProviderInstanceRegistry({
        drivers: [makeRecordingDriver(created)],
        configMap: configMap(false),
      }).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(SecretResolver, resolver),
      );
      expect(reads).toBe(0);
      // The driver got the reference, which merging into a process environment leaves out.
      expect(created.find((environment) => environment.length === 2)?.[0]?.value).toBe(REFERENCE);
    }),
  );
});
