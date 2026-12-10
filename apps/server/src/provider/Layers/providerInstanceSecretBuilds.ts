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
import { Effect, Option, PubSub, Ref, type Scope, Stream } from "effect";
import type * as Semaphore from "effect/Semaphore";

import type { SecretResolverShape } from "../../secrets/SecretResolver.ts";
import {
  resolveProviderInstanceEnvironment,
  secretReferenceVariables,
  secretVariableResolutionMessage,
} from "../../secrets/secretSettingValue.ts";
import type { AnyProviderDriver } from "../ProviderDriver.ts";
import { buildUnavailableProviderSnapshot } from "../unavailableProviderSnapshot.ts";
import {
  buildEntry,
  type BuildEntryResult,
  type LiveEntry,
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

export const makeInstanceSecretBuilds = <R>(input: InstanceSecretBuildsInput<R>) => {
  const { state, driversById, parentScope, semaphore, secretResolver } = input;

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

  /**
   * Starts reading an instance's references in the background (under the semaphore, from
   * `reconcile`) and answers the snapshot it is published with meanwhile.
   */
  const start = (
    instanceId: ProviderInstanceId,
    rawInstanceId: string,
    entry: ProviderInstanceConfig,
  ): Effect.Effect<ServerProvider, never, R> =>
    Effect.gen(function* () {
      const token = {};
      const fiber = yield* Effect.forkIn(
        resolveThenBuild(instanceId, rawInstanceId, entry, token),
        parentScope,
      );
      state.pending.set(instanceId, { entry, token, fiber });
      return pendingSecretsSnapshot(instanceId, entry);
    });

  /** Rebuilds the idle stale instances; checks again later while one is busy. */
  const rebuildStale: Effect.Effect<void, never, R> = Effect.gen(function* () {
    if (state.stale.size === 0) return;
    yield* semaphore.withPermits(1)(Effect.suspend(() => input.reconcile(state.lastConfigMap)));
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

  return { start, rotated };
};

export type InstanceSecretBuilds<R> = ReturnType<typeof makeInstanceSecretBuilds<R>>;
