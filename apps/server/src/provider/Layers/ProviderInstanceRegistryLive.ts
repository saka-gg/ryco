/**
 * ProviderInstanceRegistryLive — runtime implementation of
 * `ProviderInstanceRegistry` plus its sibling mutator.
 *
 * Materializes every entry in a `ProviderInstanceConfigMap`:
 *
 *   - When the entry's `driver` matches a registered driver, the registry
 *     decodes the opaque `config` envelope through `driver.configSchema`
 *     and calls `driver.create()` inside a fresh child scope. The
 *     resulting `ProviderInstance` is stored keyed by instance id,
 *     alongside its scope so the entry can be torn down independently.
 *   - When the entry's `driver` is unknown to this build (fork, rollback,
 *     in-flight PR branch), the registry emits an `"unavailable"` shadow
 *     `ServerProvider` snapshot instead of failing. This is what makes
 *     downgrades and fork-hopping safe per the
 *     `forward/backward compatibility invariant` in
 *     `packages/contracts/src/providerInstance.ts`.
 *   - When the entry's config fails schema decode, the registry logs and
 *     emits a shadow snapshot with the schema detail — same bucket as an
 *     unknown driver.
 *
 * Unlike the pre-Slice-D layer, the registry now holds mutable state
 * (`Ref`s + `PubSub`) and exposes an internal mutator
 * (`ProviderInstanceRegistryMutator`) whose `reconcile` method diffs a
 * fresh config map against the live state, tearing down removed instances
 * and building new ones without disturbing unaffected instances.
 *
 * Every live instance runs inside its own child `Scope`. The registry's
 * own scope owns all child scopes through one parallel instances scope, so
 * closing the registry tears every instance down concurrently; closing a
 * single instance (via `reconcile` removing it) leaves the rest untouched.
 *
 * Secret references (docs/secret-references.md)
 * ---------------------------------------------
 * An enabled instance whose environment holds secret references is not built inside
 * `reconcile`: reconcile publishes it as unavailable with a `pending` `secretResolution` and
 * reads its references in a background fiber, which builds and publishes the instance once they
 * resolve, or publishes it `failed` (retried by the next reconcile or when a reference
 * recovers). An unanswered unlock prompt therefore delays only that instance: reconcile, every
 * other instance and server startup go on at their normal speed. A newer reconcile that changes
 * or removes the instance interrupts the read's waiter (the read itself keeps running for any
 * other user, see `secretResolverCore.ts`).
 *
 * Each live instance remembers the keyed hash of every value it was built with. When the
 * resolver reports a rotated value (`secretsRotated`), the instances built with the old value
 * are marked stale and rebuilt through `reconcile` as soon as none of their sessions is running
 * a turn (checked again every {@link STALE_REBUILD_RETRY_MS} while one is): a turn is never cut
 * off mid-stream, and idle sessions resume on their next turn as after any settings change.
 * An instance that reports it is signed out reads its references again (at most every
 * {@link SIGNED_OUT_RECHECK_MS}), which is how a rotated key that revoked the old one is noticed.
 *
 * @module provider/Layers/ProviderInstanceRegistryLive
 */
import {
  defaultInstanceIdForDriver,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
  type ProviderDriverKind,
  type ServerProvider,
} from "@ryco/contracts";
import { providerInstanceEnvelopeEnabled } from "@ryco/shared/providerInstanceEnablement";
import { parseSecretReference, secretProviderLabel } from "@ryco/shared/secretReferences";
import { Effect, Equal, Exit, Fiber, Option, PubSub, Ref, Schema, Scope, Stream } from "effect";
import * as Semaphore from "effect/Semaphore";

import { SecretResolver, type SecretResolverShape } from "../../secrets/SecretResolver.ts";
import {
  environmentHasSecretReferences,
  resolveProviderInstanceEnvironment,
  secretReferenceVariables,
} from "../../secrets/secretSettingValue.ts";
import { trackStartupPhase } from "../../startupStallMonitor.ts";
import { buildUnavailableProviderSnapshot } from "../unavailableProviderSnapshot.ts";
import type {
  ConfiguredProviderIdentity,
  ProviderInstanceRegistryShape,
} from "../Services/ProviderInstanceRegistry.ts";
import type { ProviderInstanceRegistryMutatorShape } from "../Services/ProviderInstanceRegistryMutator.ts";
import type { AnyProviderDriver, ProviderInstance } from "../ProviderDriver.ts";

/**
 * Live registry entry: the materialized `ProviderInstance` + the fresh
 * child scope its `create` effect ran in + the original `entry` envelope
 * so `reconcile` can cheaply detect "no-op" updates.
 */
interface LiveEntry {
  readonly instance: ProviderInstance;
  readonly scope: Scope.Closeable;
  readonly entry: ProviderInstanceConfig;
  /** Reference → keyed hash of the value the instance was built with (secret references only). */
  readonly secretFingerprints?: ReadonlyMap<string, string | undefined>;
}

/** A background read of an instance's secret references (see the module docs). */
interface PendingSecrets {
  readonly entry: ProviderInstanceConfig;
  readonly token: object;
  readonly fiber: Fiber.Fiber<void>;
}

/** How often a stale instance with a running turn is checked again. */
export const STALE_REBUILD_RETRY_MS = 15_000;
/** At most one re-read of an instance's references per this long after it reports signed out. */
export const SIGNED_OUT_RECHECK_MS = 30 * 60_000;

interface UnavailableEntry {
  readonly snapshot: ServerProvider;
  readonly entry: ProviderInstanceConfig;
  /**
   * Built again by the next reconcile even with an unchanged config: its secret references did
   * not resolve, and unlocking the provider is enough to fix that.
   */
  readonly retryable?: boolean;
}

/**
 * Internal state shared between the public registry service and the
 * mutator service. Both services are thin shells around these refs.
 */
interface RegistryState {
  readonly entries: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>;
  readonly unavailable: Ref.Ref<ReadonlyMap<ProviderInstanceId, UnavailableEntry>>;
  readonly changes: PubSub.PubSub<void>;
  // The fields below change only under the reconcile semaphore.
  readonly pending: Map<ProviderInstanceId, PendingSecrets>;
  /** Live instances built with a secret value that has since changed. */
  readonly stale: Set<ProviderInstanceId>;
  /** The config map the last reconcile applied. */
  lastConfigMap: ProviderInstanceConfigMap;
  staleRetryScheduled: boolean;
}

type BuildEntryResult =
  | { readonly kind: "live"; readonly live: LiveEntry }
  | {
      readonly kind: "unavailable";
      readonly snapshot: ServerProvider;
      readonly retryable?: boolean;
    };

type ReconcileBuildPlan =
  | { readonly kind: "existing"; readonly instanceId: ProviderInstanceId; readonly live: LiveEntry }
  | {
      readonly kind: "existingUnavailable";
      readonly instanceId: ProviderInstanceId;
      readonly unavailable: UnavailableEntry;
    }
  | {
      readonly kind: "build" | "resolveSecrets";
      readonly instanceId: ProviderInstanceId;
      readonly rawInstanceId: string;
      readonly entry: ProviderInstanceConfig;
    };

type ReconcileBuildResult =
  | { readonly kind: "existing"; readonly instanceId: ProviderInstanceId; readonly live: LiveEntry }
  | {
      readonly kind: "existingUnavailable";
      readonly instanceId: ProviderInstanceId;
      readonly unavailable: UnavailableEntry;
    }
  | {
      readonly kind: "built";
      readonly instanceId: ProviderInstanceId;
      readonly entry: ProviderInstanceConfig;
      readonly result: BuildEntryResult;
    };

/**
 * Structural equality on `ProviderInstanceConfig` envelopes. Used by
 * `reconcile` to skip rebuilds when settings arrive unchanged. Config
 * payloads are opaque `unknown` at the envelope layer; `Equal.equals`
 * falls back to structural equality for plain records, which matches how
 * the schema decode output is constructed.
 */
const entryEqual = (a: ProviderInstanceConfig, b: ProviderInstanceConfig): boolean =>
  Equal.equals(a, b);

const orderChanged = <A>(previousOrder: ReadonlyArray<A>, nextOrder: ReadonlyArray<A>): boolean => {
  if (previousOrder.length !== nextOrder.length) {
    return true;
  }
  for (let i = 0; i < previousOrder.length; i++) {
    if (previousOrder[i] !== nextOrder[i]) {
      return true;
    }
  }
  return false;
};

/** Decode an envelope's opaque config; the single decode path for builds and boot seeding. */
const decodeInstanceConfig = <R>(driver: AnyProviderDriver<R>, entry: ProviderInstanceConfig) =>
  Schema.decodeUnknownEffect(driver.configSchema)(entry.config ?? driver.defaultConfig()).pipe(
    Effect.result,
  );

/** The configured identity of a built instance. */
export const configuredIdentityOfInstance = (
  instance: ProviderInstance,
): ConfiguredProviderIdentity => ({
  instanceId: instance.instanceId,
  driverKind: instance.driverKind,
  displayName: instance.displayName,
  accentColor: instance.accentColor,
  enabled: instance.enabled,
});

/**
 * Identities of the configured instances `reconcile(configMap)` would build, without building
 * them. Unknown drivers and undecodable configs are omitted; they surface as unavailable shadows
 * once the registry reconciles.
 */
export const resolveConfiguredProviderIdentities = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
}): Effect.Effect<ReadonlyArray<ConfiguredProviderIdentity>> =>
  Effect.gen(function* () {
    const driversById = new Map(input.drivers.map((driver) => [driver.driverKind, driver]));
    const identities: Array<ConfiguredProviderIdentity> = [];
    for (const [rawInstanceId, entry] of Object.entries(input.configMap)) {
      const driver = driversById.get(entry.driver);
      if (!driver) continue;
      const decoded = yield* decodeInstanceConfig(driver, entry);
      if (decoded._tag === "Failure") continue;
      identities.push({
        instanceId: ProviderInstanceId.make(rawInstanceId),
        driverKind: entry.driver,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        enabled: providerInstanceEnvelopeEnabled(entry),
      });
    }
    return identities;
  });

/**
 * Build one live entry from a raw config envelope. Returns either a
 * `LiveEntry` plus undefined unavailable shadow, or a shadow snapshot and
 * undefined entry — callers dispatch to the appropriate Ref bucket.
 */
const buildEntry = <R>(input: {
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly instanceId: ProviderInstanceId;
  readonly rawInstanceId: string;
  readonly entry: ProviderInstanceConfig;
  /** The environment with its secret references resolved; the entry's own when it has none. */
  readonly environment: ProviderInstanceEnvironment;
}): Effect.Effect<BuildEntryResult, never, R> =>
  Effect.gen(function* () {
    const { driversById, parentScope, instanceId, rawInstanceId, entry, environment } = input;
    const startedAt = Date.now();
    const driver = driversById.get(entry.driver);
    if (!driver) {
      yield* Effect.logInfo("provider instance registry entry resolved", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        outcome: "unavailable",
        reason: "driver-not-registered",
        durationMs: Date.now() - startedAt,
      });
      return {
        kind: "unavailable" as const,
        snapshot: buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Driver '${entry.driver}' is not registered in this build.`,
        }),
      };
    }

    const decodeResult = yield* decodeInstanceConfig(driver, entry);
    if (decodeResult._tag === "Failure") {
      const issue = decodeResult.failure;
      const detail = issue.message ?? String(issue);
      yield* Effect.logError("Failed to decode provider instance config", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        detail,
        durationMs: Date.now() - startedAt,
      });
      yield* Effect.logInfo("provider instance registry entry resolved", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        outcome: "unavailable",
        reason: "invalid-config",
        durationMs: Date.now() - startedAt,
      });
      return {
        kind: "unavailable" as const,
        snapshot: buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Invalid config for instance '${rawInstanceId}': ${detail}`,
        }),
      };
    }

    const typedConfig = decodeResult.success;
    const enabled = providerInstanceEnvelopeEnabled(entry);

    // A child of the registry's instances scope: closing the registry closes
    // every surviving instance (in parallel, see `makeProviderInstanceRegistry`).
    // `reconcile` closes it directly on remove/replace, which also detaches it
    // from the parent, so replaced instances leave no finalizer behind.
    const childScope = yield* Scope.fork(parentScope);

    const createResult = yield* trackStartupPhase(
      `provider.instance.create:${rawInstanceId}`,
      driver.create({
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        environment,
        enabled,
        config: typedConfig,
      }),
    ).pipe(Effect.provideService(Scope.Scope, childScope), Effect.result);
    if (createResult._tag === "Failure") {
      yield* Effect.logError("Failed to create provider instance", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        detail: createResult.failure.detail,
        durationMs: Date.now() - startedAt,
      });
      yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
      yield* Effect.logInfo("provider instance registry entry resolved", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        outcome: "unavailable",
        reason: "create-failed",
        durationMs: Date.now() - startedAt,
      });
      return {
        kind: "unavailable" as const,
        snapshot: buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Driver '${entry.driver}' failed to create instance: ${createResult.failure.detail}`,
        }),
      };
    }

    yield* Effect.logInfo("provider instance registry entry resolved", {
      instanceId: rawInstanceId,
      driver: entry.driver,
      outcome: "live",
      enabled,
      durationMs: Date.now() - startedAt,
    });

    return {
      kind: "live" as const,
      live: {
        instance: createResult.success,
        scope: childScope,
        entry,
      },
    };
  });

/** An instance whose secret references are being read: unavailable until they resolve. */
const pendingSecretsSnapshot = (
  instanceId: ProviderInstanceId,
  entry: ProviderInstanceConfig,
): ServerProvider => {
  const [first] = secretReferenceVariables(entry.environment);
  const provider = first ? parseSecretReference(first.reference)?.provider : undefined;
  return buildUnavailableProviderSnapshot({
    driverKind: entry.driver,
    instanceId,
    displayName: entry.displayName,
    accentColor: entry.accentColor,
    reason: `Reading ${first?.name ?? "its secret references"} from ${provider ? secretProviderLabel(provider) : "its secret provider"}. Answer the unlock prompt on the node if one is open.`,
    ...(first
      ? {
          secretResolution: {
            variable: first.name,
            reference: first.reference,
            state: "pending" as const,
          },
        }
      : {}),
  });
};

/** Keeps `map` in settings-author order, as `reconcile` builds it. */
const inConfigOrder = <A>(
  map: ReadonlyMap<ProviderInstanceId, A>,
  configMap: ProviderInstanceConfigMap,
): ReadonlyMap<ProviderInstanceId, A> => {
  const ordered = new Map<ProviderInstanceId, A>();
  for (const raw of Object.keys(configMap)) {
    const id = ProviderInstanceId.make(raw);
    const value = map.get(id);
    if (value !== undefined) ordered.set(id, value);
  }
  for (const [id, value] of map) if (!ordered.has(id)) ordered.set(id, value);
  return ordered;
};

/** Whether no session of the instance is starting or running a turn. */
const isIdle = (live: LiveEntry): Effect.Effect<boolean> =>
  live.instance.adapter.listSessions().pipe(
    Effect.map(
      (sessions) =>
        !sessions.some(
          (session) => session.status === "running" || session.status === "connecting",
        ),
    ),
    Effect.orElseSucceed(() => false),
  );

/**
 * Reconcile-only implementation of the mutator, plus the secret reference work that runs beside
 * it (see the module docs). Exposed to the hydration layer; never called directly by the rest
 * of the server. Every effect here runs under `semaphore` except `awaitSecrets`.
 */
const makeReconcile = <R>(input: {
  readonly state: RegistryState;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly semaphore: Semaphore.Semaphore;
  readonly secretResolver: Option.Option<SecretResolverShape>;
}) => {
  const { state, driversById, parentScope, semaphore, secretResolver } = input;

  const needsSecrets = (entry: ProviderInstanceConfig) =>
    providerInstanceEnvelopeEnabled(entry) &&
    driversById.has(entry.driver) &&
    environmentHasSecretReferences(entry.environment);

  /** Publishes the outcome of a background build, keeping settings-author order. */
  const install = (
    instanceId: ProviderInstanceId,
    entry: ProviderInstanceConfig,
    result: BuildEntryResult,
  ) =>
    Effect.gen(function* () {
      const entries = new Map(yield* Ref.get(state.entries));
      const unavailable = new Map(yield* Ref.get(state.unavailable));
      if (result.kind === "live") {
        entries.set(instanceId, result.live);
        unavailable.delete(instanceId);
      } else {
        entries.delete(instanceId);
        unavailable.set(instanceId, {
          snapshot: result.snapshot,
          entry,
          ...(result.retryable === true ? { retryable: true } : {}),
        });
      }
      yield* Ref.set(state.entries, inConfigOrder(entries, state.lastConfigMap));
      yield* Ref.set(state.unavailable, inConfigOrder(unavailable, state.lastConfigMap));
      yield* PubSub.publish(state.changes, undefined);
    });

  /**
   * An instance that reports it is signed out reads its references again: a rotated key that
   * revoked the old one is noticed this way, and the rotation rebuilds the instance.
   */
  const signedOutCheckedAt = new Map<ProviderInstanceId, number>();
  const recheckWhenSignedOut = (live: LiveEntry, references: ReadonlyArray<string>) => {
    if (Option.isNone(secretResolver)) return Effect.void;
    const instanceId = live.instance.instanceId;
    return Effect.forkIn(
      live.instance.snapshot.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.auth.status === "unauthenticated"),
        Stream.runForEach(() =>
          Effect.suspend(() => {
            // Per instance id, so a rebuilt instance does not read (and maybe prompt) again.
            const at = Date.now();
            const lastCheckAt = signedOutCheckedAt.get(instanceId) ?? Number.NEGATIVE_INFINITY;
            if (at - lastCheckAt < SIGNED_OUT_RECHECK_MS) return Effect.void;
            signedOutCheckedAt.set(instanceId, at);
            return secretResolver.value.check(references, { refresh: true });
          }),
        ),
      ),
      live.scope,
    ).pipe(Effect.asVoid);
  };

  /** Reads an instance's references in the background, then builds and publishes it. */
  const resolveThenBuild = (
    instanceId: ProviderInstanceId,
    rawInstanceId: string,
    entry: ProviderInstanceConfig,
    token: object,
  ): Effect.Effect<void, never, R> =>
    Effect.gen(function* () {
      const startedAt = Date.now();
      const environment = entry.environment ?? [];
      const resolved = yield* resolveProviderInstanceEnvironment(secretResolver, environment).pipe(
        Effect.result,
      );
      const references = secretReferenceVariables(environment).map(
        (variable) => variable.reference,
      );
      const fingerprints = new Map<string, string | undefined>();
      if (Option.isSome(secretResolver) && resolved._tag === "Success") {
        for (const reference of references) {
          fingerprints.set(reference, yield* secretResolver.value.fingerprint(reference));
        }
      }
      yield* semaphore.withPermits(1)(
        Effect.gen(function* () {
          // Superseded: a newer reconcile changed or removed the instance.
          if (state.pending.get(instanceId)?.token !== token) return;
          state.pending.delete(instanceId);
          if (resolved._tag === "Failure") {
            const { variable, cause } = resolved.failure;
            yield* Effect.logWarning("provider instance secret reference did not resolve", {
              instanceId: rawInstanceId,
              driver: entry.driver,
              variable,
              state: cause.state,
              durationMs: Date.now() - startedAt,
            });
            return yield* install(instanceId, entry, {
              kind: "unavailable",
              retryable: true,
              snapshot: buildUnavailableProviderSnapshot({
                driverKind: entry.driver,
                instanceId,
                displayName: entry.displayName,
                accentColor: entry.accentColor,
                reason: resolved.failure.message,
                secretResolution: {
                  variable,
                  reference: cause.reference,
                  state: "failed",
                  failure: cause.state,
                  message: cause.message,
                },
              }),
            });
          }
          const result = yield* buildEntry({
            driversById,
            parentScope,
            instanceId,
            rawInstanceId,
            entry,
            environment: resolved.success,
          });
          if (result.kind === "live") {
            const live = { ...result.live, secretFingerprints: fingerprints };
            yield* recheckWhenSignedOut(live, references);
            return yield* install(instanceId, entry, { kind: "live", live });
          }
          yield* install(instanceId, entry, result);
        }),
      );
    });

  const reconcile = (configMap: ProviderInstanceConfigMap): Effect.Effect<void, never, R> =>
    Effect.gen(function* () {
      const startedAt = Date.now();
      state.lastConfigMap = configMap;
      const previousEntries = yield* Ref.get(state.entries);
      const previousUnavailable = yield* Ref.get(state.unavailable);
      const nextRaw = Object.entries(configMap);
      const nextKeys = new Set<ProviderInstanceId>(
        nextRaw.map(([raw]) => ProviderInstanceId.make(raw)),
      );

      // 1. Close scopes for instances that disappeared or whose config
      //    changed. Do this BEFORE creating replacements so an id never maps
      //    to two live scopes at once. A stale instance (built with a secret
      //    value that has since changed) is replaced once it is idle.
      const removedIds: Array<ProviderInstanceId> = [];
      const replacedIds = new Set<ProviderInstanceId>();
      for (const [instanceId, live] of previousEntries) {
        if (!nextKeys.has(instanceId)) {
          removedIds.push(instanceId);
          continue;
        }
        const nextEntry = configMap[instanceId];
        if (nextEntry !== undefined && !entryEqual(live.entry, nextEntry)) {
          replacedIds.add(instanceId);
        } else if (state.stale.has(instanceId) && (yield* isIdle(live))) {
          yield* Effect.logInfo("provider instance rebuilt with a rotated secret", {
            instanceId,
          });
          replacedIds.add(instanceId);
        }
      }
      const closingIds = [...removedIds, ...replacedIds];
      for (const id of closingIds) state.stale.delete(id);
      for (const id of state.stale) if (!previousEntries.has(id)) state.stale.delete(id);
      // Unpublish them first: `getInstance` / `listInstances` read `entries`
      // without the reconcile semaphore, and replacements may take seconds to
      // build. A lookup in that window must fail with "instance not found"
      // (callers retry) instead of handing out an adapter whose scope is
      // closing or closed. No change is published here: the full result is
      // published once, at the end.
      if (closingIds.length > 0) {
        yield* Ref.update(state.entries, (current) => {
          const next = new Map(current);
          for (const id of closingIds) next.delete(id);
          return next;
        });
      }
      yield* Effect.forEach(
        closingIds,
        (id) => {
          const live = previousEntries.get(id);
          return live ? Scope.close(live.scope, Exit.void).pipe(Effect.ignore) : Effect.void;
        },
        { concurrency: "unbounded", discard: true },
      );

      // 2. Build additions and replacements. Walk `nextRaw` so the final
      //    entry order follows settings-author order.
      const builtEntries = new Map<ProviderInstanceId, LiveEntry>();
      const builtUnavailable = new Map<ProviderInstanceId, UnavailableEntry>();

      const buildPlans: ReadonlyArray<ReconcileBuildPlan> = nextRaw.map(
        ([rawInstanceId, entry]) => {
          const instanceId = ProviderInstanceId.make(rawInstanceId);

          const existing = previousEntries.get(instanceId);
          if (existing !== undefined && !replacedIds.has(instanceId)) {
            // No-op update: keep the existing live entry and scope.
            return {
              kind: "existing" as const,
              instanceId,
              live: existing,
            };
          }

          const existingUnavailable = previousUnavailable.get(instanceId);
          const pending = state.pending.get(instanceId);
          if (
            existingUnavailable !== undefined &&
            ((pending !== undefined && entryEqual(pending.entry, entry)) ||
              (existingUnavailable.retryable !== true &&
                entryEqual(existingUnavailable.entry, entry)))
          ) {
            // Unchanged: still unavailable, or its references are still being read.
            return {
              kind: "existingUnavailable" as const,
              instanceId,
              unavailable: existingUnavailable,
            };
          }

          return {
            kind: needsSecrets(entry) ? ("resolveSecrets" as const) : ("build" as const),
            instanceId,
            rawInstanceId,
            entry,
          };
        },
      );

      // A read for an instance that changed or went away no longer builds it.
      const keptPending = new Set(
        buildPlans.flatMap((plan) =>
          plan.kind === "existingUnavailable" && state.pending.has(plan.instanceId)
            ? [plan.instanceId]
            : [],
        ),
      );
      for (const [id, pending] of state.pending) {
        if (keptPending.has(id)) continue;
        state.pending.delete(id);
        yield* Fiber.interrupt(pending.fiber);
      }

      const buildResults: ReadonlyArray<ReconcileBuildResult> = yield* Effect.forEach(
        buildPlans,
        (plan): Effect.Effect<ReconcileBuildResult, never, R> => {
          if (plan.kind === "existing") {
            return Effect.succeed({
              kind: "existing",
              instanceId: plan.instanceId,
              live: plan.live,
            });
          }

          if (plan.kind === "existingUnavailable") {
            return Effect.succeed({
              kind: "existingUnavailable",
              instanceId: plan.instanceId,
              unavailable: plan.unavailable,
            });
          }

          if (plan.kind === "resolveSecrets") {
            return Effect.gen(function* () {
              const token = {};
              const fiber = yield* Effect.forkIn(
                resolveThenBuild(plan.instanceId, plan.rawInstanceId, plan.entry, token),
                parentScope,
              );
              state.pending.set(plan.instanceId, { entry: plan.entry, token, fiber });
              return {
                kind: "built" as const,
                instanceId: plan.instanceId,
                entry: plan.entry,
                result: {
                  kind: "unavailable" as const,
                  snapshot: pendingSecretsSnapshot(plan.instanceId, plan.entry),
                },
              };
            });
          }

          return buildEntry({
            driversById,
            parentScope,
            instanceId: plan.instanceId,
            rawInstanceId: plan.rawInstanceId,
            entry: plan.entry,
            environment: plan.entry.environment ?? [],
          }).pipe(
            Effect.map((result) => ({
              kind: "built" as const,
              instanceId: plan.instanceId,
              entry: plan.entry,
              result,
            })),
          );
        },
        { concurrency: "unbounded" },
      );

      let reusedInstances = 0;
      let createdInstances = 0;
      let unavailableInstances = 0;
      for (const result of buildResults) {
        if (result.kind === "existing") {
          reusedInstances++;
          builtEntries.set(result.instanceId, result.live);
          continue;
        }

        if (result.kind === "existingUnavailable") {
          reusedInstances++;
          unavailableInstances++;
          builtUnavailable.set(result.instanceId, result.unavailable);
          continue;
        }

        if (result.result.kind === "live") {
          createdInstances++;
          builtEntries.set(result.instanceId, result.result.live);
        } else {
          unavailableInstances++;
          builtUnavailable.set(result.instanceId, {
            snapshot: result.result.snapshot,
            entry: result.entry,
            ...(result.result.retryable === true ? { retryable: true } : {}),
          });
        }
      }

      const entriesOrderChanged = orderChanged(
        [...previousEntries.keys()],
        [...builtEntries.keys()],
      );
      const unavailableOrderChanged = orderChanged(
        [...previousUnavailable.keys()],
        [...builtUnavailable.keys()],
      );

      const entriesChanged =
        entriesOrderChanged ||
        removedIds.length > 0 ||
        replacedIds.size > 0 ||
        builtEntries.size !== previousEntries.size;
      const unavailableChanged =
        unavailableOrderChanged ||
        builtUnavailable.size !== previousUnavailable.size ||
        [...builtUnavailable].some(([id, unavailable]) => {
          const prev = previousUnavailable.get(id);
          return prev === undefined || !Equal.equals(prev.snapshot, unavailable.snapshot);
        }) ||
        [...previousUnavailable].some(([id]) => !builtUnavailable.has(id));

      yield* Ref.set(state.entries, builtEntries);
      yield* Ref.set(state.unavailable, builtUnavailable);

      if (entriesChanged || unavailableChanged) {
        yield* PubSub.publish(state.changes, undefined);
      }

      yield* Effect.logInfo("provider instance registry reconcile complete", {
        durationMs: Date.now() - startedAt,
        configuredInstances: nextRaw.length,
        reusedInstances,
        createdInstances,
        unavailableInstances,
        removedInstances: removedIds.length,
        replacedInstances: replacedIds.size,
        entriesChanged,
        unavailableChanged,
      });
    });

  /**
   * Instances built with the old value of `reference` turn stale and are rebuilt with the new
   * one as soon as they are idle.
   */
  const secretsRotated = (reference: string): Effect.Effect<void, never, R> =>
    Effect.gen(function* () {
      if (Option.isNone(secretResolver)) return;
      const current = yield* secretResolver.value.fingerprint(reference);
      yield* semaphore.withPermits(1)(
        Effect.gen(function* () {
          for (const [instanceId, live] of yield* Ref.get(state.entries)) {
            const fingerprints = live.secretFingerprints;
            if (fingerprints?.has(reference) !== true || fingerprints.get(reference) === current) {
              continue;
            }
            state.stale.add(instanceId);
            yield* Effect.logInfo("provider instance secret changed; rebuilding when idle", {
              instanceId,
              reference,
            });
          }
        }),
      );
      yield* rebuildStale;
    });

  /** Rebuilds the idle stale instances; checks again later while one is busy. */
  const rebuildStale: Effect.Effect<void, never, R> = Effect.gen(function* () {
    if (state.stale.size === 0) return;
    yield* semaphore.withPermits(1)(Effect.suspend(() => reconcile(state.lastConfigMap)));
    if (state.stale.size === 0 || state.staleRetryScheduled) return;
    state.staleRetryScheduled = true;
    yield* Effect.forkIn(
      Effect.sleep(STALE_REBUILD_RETRY_MS).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            state.staleRetryScheduled = false;
            return rebuildStale;
          }),
        ),
      ),
      parentScope,
    );
  });

  /** Waits until a background read of the instance's references has built or failed it. */
  const awaitSecrets = (instanceId: ProviderInstanceId): Effect.Effect<void> =>
    Effect.suspend(() => {
      const pending = state.pending.get(instanceId);
      return pending === undefined ? Effect.void : Fiber.await(pending.fiber).pipe(Effect.asVoid);
    });

  return { reconcile, secretsRotated, awaitSecrets };
};

/**
 * Build the registry's runtime state from a concrete configMap. Returns a
 * record containing:
 *
 *   - `registry`: the read-only `ProviderInstanceRegistryShape` to expose
 *     under `ProviderInstanceRegistry`.
 *   - `mutator`: the `ProviderInstanceRegistryMutatorShape` to expose
 *     under `ProviderInstanceRegistryMutator`.
 *   - `reconcile`: the raw reconcile function, provided for convenience so
 *     boot-time layers can hydrate an initial map before publishing the
 *     services.
 *
 * The scope that this effect runs in owns every per-instance child scope
 * created during `reconcile`. Closing that scope closes every live
 * instance.
 */
export const makeProviderInstanceRegistry = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
}): Effect.Effect<
  {
    readonly registry: ProviderInstanceRegistryShape;
    readonly mutator: ProviderInstanceRegistryMutatorShape;
    /** Secret reference hooks for the hydration layer (see the module docs). */
    readonly secrets: {
      /** A referenced value changed: rebuild the instances built with the old one when idle. */
      readonly rotated: (reference: string) => Effect.Effect<void>;
      /** Waits until a background read of the instance's references built or failed it. */
      readonly awaitResolution: (instanceId: ProviderInstanceId) => Effect.Effect<void>;
    };
  },
  never,
  R | Scope.Scope
> =>
  Effect.gen(function* () {
    const driversById = new Map<ProviderDriverKind, AnyProviderDriver<R>>(
      input.drivers.map((driver) => [driver.driverKind, driver]),
    );

    // Capture the enclosing scope so per-instance child scopes can be
    // attached to it at `reconcile` time. Without this, `reconcile`
    // called later (e.g. from the hydration layer) would attach child
    // scopes to the *caller's* scope instead of the registry's.
    const parentScope = yield* Scope.Scope;

    // Capture the driver R context at construction time so `reconcile`
    // can be invoked later without re-providing driver dependencies.
    // The service tag's declared `reconcile: Effect<void>` hides R from
    // consumers — we materialize that here.
    const driverContext = yield* Effect.context<R>();

    const entries = yield* Ref.make<ReadonlyMap<ProviderInstanceId, LiveEntry>>(new Map());
    const unavailable = yield* Ref.make<ReadonlyMap<ProviderInstanceId, UnavailableEntry>>(
      new Map(),
    );
    const changes = yield* PubSub.sliding<void>(1);
    yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

    // Every instance scope hangs off this one, which finalizes its children in
    // parallel: server shutdown pays for the slowest provider teardown (child
    // process exits, SDK stops), not the sum of all of them. Forked after the
    // PubSub finalizer so instances still close before `changes` shuts down.
    const instancesScope = yield* Scope.fork(parentScope, "parallel");

    const state: RegistryState = {
      entries,
      unavailable,
      changes,
      pending: new Map(),
      stale: new Set(),
      lastConfigMap: input.configMap,
      staleRetryScheduled: false,
    };
    const reconcileSemaphore = yield* Semaphore.make(1);
    const core = makeReconcile({
      state,
      driversById,
      parentScope: instancesScope,
      semaphore: reconcileSemaphore,
      secretResolver: yield* Effect.serviceOption(SecretResolver),
    });
    const reconcile: ProviderInstanceRegistryMutatorShape["reconcile"] = (configMap) =>
      reconcileSemaphore
        .withPermits(1)(core.reconcile(configMap))
        .pipe(Effect.provideContext(driverContext));

    // Hydrate the initial configMap synchronously so callers can read
    // `listInstances` immediately after this effect completes.
    yield* reconcile(input.configMap);

    const registry: ProviderInstanceRegistryShape = {
      getInstance: (id) => Ref.get(entries).pipe(Effect.map((map) => map.get(id)?.instance)),
      listInstances: Ref.get(entries).pipe(
        Effect.map(
          (map) =>
            Array.from(map.values(), (live) => live.instance) as ReadonlyArray<ProviderInstance>,
        ),
      ),
      listUnavailable: Ref.get(unavailable).pipe(
        Effect.map(
          (map) =>
            Array.from(map.values(), (entry) => entry.snapshot) as ReadonlyArray<ServerProvider>,
        ),
      ),
      // Getters: each read constructs a fresh Stream / Effect descriptor
      // so multiple consumers don't share a single already-started
      // Channel or subscription. Matches the pattern `ProviderRegistry`
      // uses for its own `streamChanges`.
      get streamChanges() {
        return Stream.fromPubSub(changes);
      },
      // Synchronous subscribe — callers that need to consume changes
      // from a forked fibre must acquire the subscription in their own
      // fibre first (via `yield* registry.subscribeChanges`) and only
      // then fork a consumer loop on `Stream.fromSubscription(...)` /
      // `PubSub.take(...)`. See the shape docs for the race this avoids.
      get subscribeChanges() {
        return PubSub.subscribe(changes);
      },
    };

    const mutator: ProviderInstanceRegistryMutatorShape = { reconcile };
    const secrets = {
      rotated: (reference: string) =>
        core.secretsRotated(reference).pipe(Effect.provideContext(driverContext)),
      awaitResolution: core.awaitSecrets,
    };

    return { registry, mutator, secrets };
  });

export { defaultInstanceIdForDriver };
