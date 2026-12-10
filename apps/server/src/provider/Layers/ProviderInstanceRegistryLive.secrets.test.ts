import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
  type ProviderSession,
  type ServerProvider,
} from "@ryco/contracts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Logger, PubSub, Redacted, Schema, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";

import { SecretResolutionError, type SecretProvider } from "../../secrets/SecretProvider.ts";
import { SecretResolver, type SecretResolverShape } from "../../secrets/SecretResolver.ts";
import { makeSecretResolver } from "../../secrets/secretResolverCore.ts";
import type { AnyProviderDriver, ProviderInstance } from "../ProviderDriver.ts";
import {
  makeProviderInstanceRegistry,
  STALE_REBUILD_RETRY_MS,
} from "./ProviderInstanceRegistryLive.ts";

const SECRET = "sk-registry-secret-never-shown";
const ROTATED = "sk-registry-rotated-never-shown";
const REFERENCE = "op://Work/Anthropic/credential";
const driverKind = ProviderDriverKind.make("fakeSecrets");
const WITH_REFERENCE = ProviderInstanceId.make("with_reference");

interface FakeRuntime {
  /** Every environment `create` received, in order. */
  readonly created: Array<ProviderInstanceEnvironment>;
  /** Sessions every instance's adapter reports. */
  sessions: ReadonlyArray<Pick<ProviderSession, "status">>;
  /** Snapshots instances publish (`auth.status` drives the signed-out re-check). */
  readonly snapshots: PubSub.PubSub<ServerProvider>;
}

/** A driver that records the environment each `create` receives. */
const makeRecordingDriver = (runtime: FakeRuntime): AnyProviderDriver => ({
  driverKind,
  metadata: { displayName: "Fake secrets" },
  configSchema: Schema.Struct({}),
  defaultConfig: () => ({}),
  create: ({ instanceId, displayName, enabled, environment }) =>
    Effect.sync((): ProviderInstance => {
      runtime.created.push(environment);
      return {
        instanceId,
        driverKind,
        continuationIdentity: { driverKind, continuationKey: instanceId },
        displayName,
        enabled,
        snapshot: { streamChanges: Stream.fromPubSub(runtime.snapshots) } as never,
        adapter: {
          listSessions: () => Effect.sync(() => runtime.sessions as ReadonlyArray<ProviderSession>),
        } as never,
        textGeneration: {} as never,
      };
    }),
});

const makeRuntime = () =>
  Effect.map(PubSub.unbounded<ServerProvider>(), (snapshots): FakeRuntime => ({
    created: [],
    sessions: [],
    snapshots,
  }));

/** A 1Password stand-in: `value` is what a read returns, `locked` fails it, `hold` never answers. */
const fakeOnePassword = () => {
  const state = { locked: false, hold: false, reads: 0, value: SECRET };
  const provider: SecretProvider = {
    kind: "onePassword",
    read: (parsed) =>
      Effect.suspend(() => {
        state.reads += 1;
        if (state.hold) return Effect.never;
        if (state.locked) {
          return Effect.fail(
            new SecretResolutionError({
              provider: "onePassword",
              reference: parsed.reference,
              state: "locked",
              message: "1Password is locked or not signed in on this node.",
            }),
          );
        }
        return Effect.succeed(Redacted.make(state.value));
      }),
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

const startRegistry = (runtime: FakeRuntime, resolver: SecretResolverShape, map = configMap()) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const built = yield* makeProviderInstanceRegistry({
      drivers: [makeRecordingDriver(runtime)],
      configMap: map,
    }).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(SecretResolver, resolver),
    );
    // What the hydration layer does with the resolver's rotations.
    yield* Effect.forkIn(resolver.rotations.pipe(Stream.runForEach(built.secrets.rotated)), scope);
    return { ...built, scope };
  });

const liveIds = (registry: {
  readonly listInstances: Effect.Effect<ReadonlyArray<ProviderInstance>>;
}) =>
  registry.listInstances.pipe(
    Effect.map((instances) => instances.map((instance) => instance.instanceId).toSorted()),
  );

/** Lets forked fibers (the rotation subscriber, background reads) run. */
const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true });

/** Every log line the effect writes, as text. */
const captureLogs = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lines: string[] = [];
    const logger = Logger.make(({ message }) => {
      lines.push(JSON.stringify(message));
    });
    const result = yield* effect.pipe(
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    );
    return { result, lines };
  });

describe("ProviderInstanceRegistryLive — secret references", () => {
  it.live("never waits for an unanswered prompt: every other instance is ready", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      onePassword.state.hold = true;
      const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
      // Building the registry returns although the read never answers.
      const { registry, mutator, scope } = yield* startRegistry(runtime, resolver);

      expect(yield* liveIds(registry)).toEqual(["without_reference"]);
      const [pending] = yield* registry.listUnavailable;
      expect(pending?.instanceId).toBe("with_reference");
      expect(pending?.secretResolution).toEqual({
        variable: "ANTHROPIC_API_KEY",
        reference: REFERENCE,
        state: "pending",
      });
      expect(pending?.unavailableReason).toMatch(/^Reading ANTHROPIC_API_KEY from 1Password\./u);

      // A later reconcile (a settings change elsewhere) does not wait or read again either.
      const next = {
        ...configMap(),
        added: { driver: driverKind, config: {} },
      } as ProviderInstanceConfigMap;
      yield* mutator.reconcile(next);
      expect(yield* liveIds(registry)).toEqual(["added", "without_reference"]);
      expect((yield* registry.listUnavailable)[0]?.secretResolution?.state).toBe("pending");
      // One read, still waiting: the reconcile neither restarted nor duplicated it.
      yield* Effect.sleep(20);
      expect(onePassword.state.reads).toBe(1);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.live("builds with resolved values, and leaves only the instance that cannot read one", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      onePassword.state.locked = true;
      const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
      const { registry, mutator, secrets, scope } = yield* startRegistry(runtime, resolver);
      yield* secrets.awaitResolution(WITH_REFERENCE);

      // Locked: the other instance is live, this one failed with a readable reason.
      expect(yield* liveIds(registry)).toEqual(["without_reference"]);
      const [failed] = yield* registry.listUnavailable;
      expect(failed?.instanceId).toBe("with_reference");
      expect(failed?.unavailableReason).toBe(
        "Could not read ANTHROPIC_API_KEY from 1Password: 1Password is locked or not signed in on this node.",
      );
      expect(failed?.secretResolution).toEqual({
        variable: "ANTHROPIC_API_KEY",
        reference: REFERENCE,
        state: "failed",
        failure: "locked",
        message: "1Password is locked or not signed in on this node.",
      });

      // Unlocked: the same config map builds it, because a secret failure is retried.
      onePassword.state.locked = false;
      yield* mutator.reconcile(configMap());
      yield* secrets.awaitResolution(WITH_REFERENCE);
      expect(yield* liveIds(registry)).toEqual(["with_reference", "without_reference"]);
      expect(yield* registry.listUnavailable).toEqual([]);
      const resolved = runtime.created.find((environment) => environment.length === 2);
      expect(resolved?.[0]).toEqual({ name: "ANTHROPIC_API_KEY", value: SECRET, sensitive: true });
      expect(resolved?.[1]?.value).toBe("visible");
      // Settings order is kept although the instance arrived after the other.
      expect((yield* registry.listInstances).map((instance) => instance.instanceId)).toEqual([
        "with_reference",
        "without_reference",
      ]);

      // Nothing the registry publishes holds the value.
      const published = JSON.stringify({
        instances: (yield* registry.listInstances).map((instance) => ({
          id: instance.instanceId,
          name: instance.displayName,
        })),
        unavailable: yield* registry.listUnavailable,
      });
      expect(published).not.toContain(SECRET);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.live("drops a pending read when its instance is removed", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      onePassword.state.hold = true;
      const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
      const { registry, mutator, secrets, scope } = yield* startRegistry(runtime, resolver);
      const rest = Object.fromEntries(
        Object.entries(configMap()).filter(([id]) => id !== WITH_REFERENCE),
      ) as ProviderInstanceConfigMap;
      yield* mutator.reconcile(rest);
      // Nothing is waited for any more, and nothing is published for the removed instance.
      yield* secrets.awaitResolution(WITH_REFERENCE);
      expect(yield* registry.listUnavailable).toEqual([]);
      expect(yield* liveIds(registry)).toEqual(["without_reference"]);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("rebuilds an instance whose secret rotated once no turn is running on it", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      const { result, lines } = yield* captureLogs(
        Effect.gen(function* () {
          const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
          const { registry, secrets, scope } = yield* startRegistry(runtime, resolver);
          yield* secrets.awaitResolution(WITH_REFERENCE);
          const first = yield* registry.getInstance(WITH_REFERENCE);
          expect(first).toBeDefined();

          // A turn runs while the value rotates: the instance keeps serving it.
          runtime.sessions = [{ status: "running" }];
          onePassword.state.value = ROTATED;
          const [status] = yield* resolver.check([REFERENCE], { refresh: true });
          expect(status?.state).toBe("resolved");
          yield* settle;
          expect(yield* registry.getInstance(WITH_REFERENCE)).toBe(first);

          // The turn ends; the next check rebuilds it with the new value.
          runtime.sessions = [{ status: "ready" }];
          yield* TestClock.adjust(STALE_REBUILD_RETRY_MS);
          yield* settle;
          yield* secrets.awaitResolution(WITH_REFERENCE);
          const rebuilt = yield* registry.getInstance(WITH_REFERENCE);
          const unavailable = yield* registry.listUnavailable;
          yield* Scope.close(scope, Exit.void);
          return { first, rebuilt, unavailable };
        }),
      );
      expect(result.rebuilt).toBeDefined();
      expect(result.rebuilt).not.toBe(result.first);
      expect(runtime.created.at(-1)?.[0]?.value).toBe(ROTATED);
      // The instance without references was not touched.
      expect(runtime.created.filter((environment) => environment.length === 0)).toHaveLength(1);
      // Neither value reached a log line or a published snapshot.
      const text = `${lines.join("\n")}${JSON.stringify(result.unavailable)}`;
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(ROTATED);
      expect(lines.some((line) => line.includes("rebuilding when idle"))).toBe(true);
      expect(lines.some((line) => line.includes("rebuilt with a rotated secret"))).toBe(true);
    }),
  );

  it.live("reads the references again when the instance reports it is signed out", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
      const { registry, secrets, scope } = yield* startRegistry(runtime, resolver);
      yield* secrets.awaitResolution(WITH_REFERENCE);
      const first = yield* registry.getInstance(WITH_REFERENCE);
      const readsBefore = onePassword.state.reads;

      onePassword.state.value = ROTATED;
      // Let the instance's signed-out watcher subscribe.
      yield* Effect.sleep(20);
      yield* PubSub.publish(runtime.snapshots, {
        auth: { status: "unauthenticated" },
      } as ServerProvider);
      // The re-read notices the rotation and the idle instance is rebuilt.
      yield* Effect.gen(function* () {
        while ((yield* registry.getInstance(WITH_REFERENCE)) === first) yield* Effect.sleep(5);
      }).pipe(Effect.timeout("2 seconds"));
      yield* secrets.awaitResolution(WITH_REFERENCE);
      expect(onePassword.state.reads).toBeGreaterThan(readsBefore);
      expect(runtime.created.at(-1)?.[0]?.value).toBe(ROTATED);

      // Signed out again right away: no second read (and no second prompt) for a while.
      const readsAfter = onePassword.state.reads;
      yield* PubSub.publish(runtime.snapshots, {
        auth: { status: "unauthenticated" },
      } as ServerProvider);
      yield* Effect.sleep(20);
      expect(onePassword.state.reads).toBe(readsAfter);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.live("does not read the secrets of a disabled instance", () =>
    Effect.gen(function* () {
      const runtime = yield* makeRuntime();
      const onePassword = fakeOnePassword();
      const resolver = yield* makeSecretResolver({ providers: [onePassword.provider] });
      const { scope } = yield* startRegistry(runtime, resolver, configMap(false));
      expect(onePassword.state.reads).toBe(0);
      // The driver got the reference, which merging into a process environment leaves out.
      expect(runtime.created.find((environment) => environment.length === 2)?.[0]?.value).toBe(
        REFERENCE,
      );
      yield* Scope.close(scope, Exit.void);
    }),
  );
});
