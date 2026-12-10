/**
 * The secret reference side of `ProviderInstanceRegistryLive` (see its module docs), loaded with
 * the first instance whose environment holds a reference, so a node without references never
 * evaluates it (serverBundleBoundaries.test.ts):
 *   - building an instance in the background once its references resolve, or publishing it as
 *     failed;
 *   - marking instances built with a rotated value stale and rebuilding them once idle;
 *   - reading an instance's references again when it reports it is signed out.
 *
 * Every state change runs under the registry's reconcile semaphore.
 *
 * @module provider/Layers/providerInstanceSecretBuilds
 */
import {
  ProviderInstanceId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ServerProvider,
} from "@ryco/contracts";
import { Effect, Equal, Fiber, Option, PubSub, Ref, type Scope, Stream } from "effect";
import type * as Semaphore from "effect/Semaphore";

import type { SecretResolverShape } from "../../secrets/SecretResolver.ts";
import {
  secretReferenceVariables,
  secretVariableResolutionMessage,
} from "../../secrets/environmentSecrets.ts";
import { resolveProviderInstanceEnvironment } from "../../secrets/secretSettingValue.ts";
import type { AnyProviderDriver } from "../ProviderDriver.ts";
import { buildUnavailableProviderSnapshot } from "../unavailableProviderSnapshot.ts";
import {
  buildEntry,
  type BuildEntryResult,
  type LiveEntry,
  type ReconcileBuildPlan,
  type ReconcileBuildResult,
  type RegistryState,
} from "./ProviderInstanceRegistryLive.ts";

/** How often a stale instance with a running turn is checked again. */
export const STALE_REBUILD_RETRY_MS = 15_000;
/** At most one re-read of an instance's references per this long after it reports signed out. */
export const SIGNED_OUT_RECHECK_MS = 30 * 60_000;

export interface InstanceSecretBuildsInput<R> {
  readonly state: RegistryState;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly semaphore: Semaphore.Semaphore;
  readonly secretResolver: Option.Option<SecretResolverShape>;
  /** The registry's reconcile body, run here under `semaphore`. */
  readonly reconcile: (configMap: ProviderInstanceConfigMap) => Effect.Effect<void, never, R>;
}

/** An instance whose secret references are being read: unavailable until they resolve. */
const pendingSecretsSnapshot = (
  instanceId: ProviderInstanceId,
  entry: ProviderInstanceConfig,
): ServerProvider => {
  const [first] = secretReferenceVariables(entry.environment);
  const secretResolution = first
    ? { variable: first.name, reference: first.reference, state: "pending" as const }
    : undefined;
  return buildUnavailableProviderSnapshot({
    driverKind: entry.driver,
    instanceId,
    displayName: entry.displayName,
    accentColor: entry.accentColor,
    reason: secretResolution
      ? secretVariableResolutionMessage(secretResolution)
      : "Reading its secret references.",
    secretResolution,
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

export const makeInstanceSecretBuilds = <R>(input: InstanceSecretBuildsInput<R>) => {
  const { state, driversById, parentScope, semaphore, secretResolver } = input;
  // Changed only under the reconcile semaphore.
  /** Background reads of instances' references; `token` tells a superseded one apart. */
  const pending = new Map<
    ProviderInstanceId,
    {
      readonly entry: ProviderInstanceConfig;
      readonly token: object;
      readonly fiber: Fiber.Fiber<void>;
    }
  >();
  /** Live instances built with a secret value that has since changed. */
  const stale = new Set<ProviderInstanceId>();
  let staleRetryScheduled = false;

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
   * revoked the old one is noticed this way, and the rotation rebuilds the instance. At most
   * once per {@link SIGNED_OUT_RECHECK_MS} per instance id, so a rebuilt instance does not read
   * (and maybe prompt) again.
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
          if (pending.get(instanceId)?.token !== token) return;
          pending.delete(instanceId);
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

  /**
   * Starts reading an instance's references in the background (under the semaphore, from
   * `reconcile`) and answers the result it is published with meanwhile: unavailable, pending.
   */
  const start = (
    plan: Extract<ReconcileBuildPlan, { readonly rawInstanceId: string }>,
  ): Effect.Effect<ReconcileBuildResult, never, R> =>
    Effect.gen(function* () {
      const { instanceId, entry } = plan;
      const token = {};
      const fiber = yield* Effect.forkIn(
        resolveThenBuild(instanceId, plan.rawInstanceId, entry, token),
        parentScope,
      );
      pending.set(instanceId, { entry, token, fiber });
      return {
        kind: "built",
        instanceId,
        entry,
        result: { kind: "unavailable", snapshot: pendingSecretsSnapshot(instanceId, entry) },
      };
    });

  /** Whether a read of the instance's references for this very config runs: keep waiting for it. */
  const reading = (instanceId: ProviderInstanceId, entry: ProviderInstanceConfig) => {
    const read = pending.get(instanceId);
    return read !== undefined && Equal.equals(read.entry, entry);
  };

  /** Whether `reconcile` rebuilds a live instance now: it is stale and idle. */
  const rebuildsNow = (instanceId: ProviderInstanceId, live: LiveEntry) =>
    Effect.gen(function* () {
      if (!stale.has(instanceId) || !(yield* isIdle(live))) return false;
      yield* Effect.logInfo("provider instance rebuilt with a rotated secret", { instanceId });
      return true;
    });

  /**
   * After `reconcile` planned its builds: closing instances are no longer stale, and a read for
   * an instance that changed or went away no longer builds it.
   */
  const reconciled = (
    closingIds: ReadonlyArray<ProviderInstanceId>,
    plans: ReadonlyArray<ReconcileBuildPlan>,
  ) =>
    Effect.gen(function* () {
      for (const id of closingIds) stale.delete(id);
      const planned = new Map(plans.map((plan) => [plan.instanceId, plan.kind]));
      for (const id of stale) if (planned.get(id) !== "existing") stale.delete(id);
      for (const [id, read] of pending) {
        if (planned.get(id) === "existingUnavailable") continue;
        pending.delete(id);
        yield* Fiber.interrupt(read.fiber);
      }
    });

  /** Waits until a background read of the instance's references built or failed it. */
  const awaitResolution = (instanceId: ProviderInstanceId): Effect.Effect<void> =>
    Effect.suspend(() => {
      const read = pending.get(instanceId);
      return read === undefined ? Effect.void : Fiber.await(read.fiber).pipe(Effect.asVoid);
    });

  /** Rebuilds the idle stale instances; checks again later while one is busy. */
  const rebuildStale: Effect.Effect<void, never, R> = Effect.gen(function* () {
    if (stale.size === 0) return;
    yield* semaphore.withPermits(1)(Effect.suspend(() => input.reconcile(state.lastConfigMap)));
    if (stale.size === 0 || staleRetryScheduled) return;
    staleRetryScheduled = true;
    yield* Effect.forkIn(
      Effect.sleep(STALE_REBUILD_RETRY_MS).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            staleRetryScheduled = false;
            return rebuildStale;
          }),
        ),
      ),
      parentScope,
    );
  });

  /**
   * Instances built with the old value of `reference` turn stale and are rebuilt with the new
   * one as soon as they are idle.
   */
  const rotated = (reference: string): Effect.Effect<void, never, R> =>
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
            stale.add(instanceId);
            yield* Effect.logInfo("provider instance secret changed; rebuilding when idle", {
              instanceId,
              reference,
            });
          }
        }),
      );
      yield* rebuildStale;
    });

  return { start, reading, rebuildsNow, reconciled, awaitResolution, rotated };
};

export type InstanceSecretBuilds<R> = ReturnType<typeof makeInstanceSecretBuilds<R>>;
