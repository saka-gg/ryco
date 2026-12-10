/**
 * Resolves secret references (`@ryco/contracts`, `secretReference.ts`) on the node, at the moment
 * a value is needed.
 *
 *   - Values are held in memory only, `Redacted`, for {@link SECRET_CACHE_TTL_MS}: long enough
 *     that building several provider instances unlocks the vault once, short enough that a
 *     rotated secret reaches the next use. Nothing is written to disk.
 *   - Concurrent reads of one reference share a single provider read.
 *   - A failure is not cached: the next use reads again, so unlocking the provider is enough.
 *   - `recoveries` emits when a reference whose last read failed resolves, so a provider
 *     instance that could not be built (vault locked at startup) is rebuilt.
 *
 * Log lines name the reference and its state, never a value.
 *
 * Each provider's reader (its CLI calls and output parsing) loads through `import()` with the
 * first reference of its kind, so a node without secret references never evaluates them
 * (serverBundleBoundaries.test.ts).
 *
 * @module secrets/SecretResolver
 */
import type { SecretProviderKind, SecretReferenceStatus } from "@ryco/contracts";
import { parseSecretReference, secretProviderLabel } from "@ryco/shared/secretReferences";
import { Context, Deferred, Effect, Layer, PubSub, Stream, type Redacted } from "effect";

import { SecretResolutionError, type SecretProvider } from "./SecretProvider.ts";

export const SECRET_CACHE_TTL_MS = 2 * 60_000;
const SECRET_CACHE_MAX_ENTRIES = 256;

export interface SecretResolverShape {
  /** The value `reference` names. Fails with a readable error when it is no reference. */
  readonly resolve: (
    reference: string,
  ) => Effect.Effect<Redacted.Redacted<string>, SecretResolutionError>;
  /** Whether each reference resolves now, without its value. `refresh` skips the cache. */
  readonly check: (
    references: ReadonlyArray<string>,
    options?: { readonly refresh?: boolean },
  ) => Effect.Effect<ReadonlyArray<SecretReferenceStatus>>;
  /** Forgets cached values: the given references, or all. */
  readonly invalidate: (references?: ReadonlyArray<string>) => Effect.Effect<void>;
  /** Emits after a reference whose last read failed resolves. */
  readonly recoveries: Stream.Stream<void>;
}

export class SecretResolver extends Context.Service<SecretResolver, SecretResolverShape>()(
  "ryco/secrets/SecretResolver",
) {}

export interface SecretResolverOptions {
  readonly providers?: ReadonlyArray<SecretProvider>;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/** A provider whose reader loads with its first read; a failed load is retried by the next. */
const loadOnFirstRead = (
  kind: SecretProviderKind,
  load: () => Promise<SecretProvider>,
): SecretProvider => {
  let loaded: Promise<SecretProvider> | null = null;
  return {
    kind,
    read: (reference) =>
      Effect.tryPromise({
        try: () =>
          (loaded ??= load().catch((error: unknown) => {
            loaded = null;
            throw error;
          })),
        catch: () =>
          new SecretResolutionError({
            provider: kind,
            reference: reference.reference,
            state: "unavailable",
            message: `This node could not load its ${secretProviderLabel(kind)} reader.`,
          }),
      }).pipe(Effect.flatMap((provider) => provider.read(reference))),
  };
};

const defaultSecretProviders = (): ReadonlyArray<SecretProvider> => [
  loadOnFirstRead("onePassword", () =>
    import("./onePasswordSecretProvider.ts").then((module) =>
      module.makeOnePasswordSecretProvider(),
    ),
  ),
  loadOnFirstRead("keychain", () =>
    import("./keychainSecretProvider.ts").then((module) => module.makeKeychainSecretProvider()),
  ),
];

export const makeSecretResolver = Effect.fn("makeSecretResolver")(function* (
  options: SecretResolverOptions = {},
) {
  const providers = new Map(
    (options.providers ?? defaultSecretProviders()).map((provider) => [provider.kind, provider]),
  );
  const ttlMs = options.ttlMs ?? SECRET_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const cache = new Map<
    string,
    { readonly value: Redacted.Redacted<string>; readonly expiresAt: number }
  >();
  const inflight = new Map<
    string,
    Deferred.Deferred<Redacted.Redacted<string>, SecretResolutionError>
  >();
  const failing = new Set<string>();
  const recoveries = yield* PubSub.unbounded<void>();

  const remember = (reference: string, value: Redacted.Redacted<string>) => {
    cache.delete(reference);
    cache.set(reference, { value, expiresAt: now() + ttlMs });
    while (cache.size > SECRET_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const read = (reference: string) =>
    Effect.suspend(() => {
      const parsed = parseSecretReference(reference);
      if (parsed === null) {
        return Effect.fail(
          new SecretResolutionError({
            provider: null,
            reference,
            state: "invalid",
            message:
              "This value is not a secret reference (op://vault/item/field or keychain://service/account).",
          }),
        );
      }
      const hit = cache.get(reference);
      if (hit !== undefined && hit.expiresAt > now()) return Effect.succeed(hit.value);
      if (hit !== undefined) cache.delete(reference);
      const pending = inflight.get(reference);
      if (pending !== undefined) return Deferred.await(pending);

      const provider = providers.get(parsed.provider);
      if (provider === undefined) {
        return Effect.fail(
          new SecretResolutionError({
            provider: parsed.provider,
            reference,
            state: "unavailable",
            message: `This node cannot read ${parsed.provider} references.`,
          }),
        );
      }
      const deferred = Deferred.makeUnsafe<Redacted.Redacted<string>, SecretResolutionError>();
      inflight.set(reference, deferred);
      return provider.read(parsed).pipe(
        Effect.tap((value) =>
          Effect.suspend(() => {
            remember(reference, value);
            if (!failing.delete(reference)) return Effect.void;
            return Effect.logInfo("secret reference resolves again", {
              provider: parsed.provider,
              reference,
            }).pipe(Effect.andThen(PubSub.publish(recoveries, undefined)));
          }),
        ),
        Effect.tapError((error) =>
          Effect.suspend(() => {
            const first = !failing.has(reference);
            failing.add(reference);
            return first
              ? Effect.logWarning("secret reference did not resolve", {
                  provider: error.provider,
                  reference,
                  state: error.state,
                })
              : Effect.void;
          }),
        ),
        Effect.onExit((exit) =>
          Effect.suspend(() => {
            if (inflight.get(reference) === deferred) inflight.delete(reference);
            return Deferred.done(deferred, exit);
          }),
        ),
      );
    });

  const statusOf = (reference: string) =>
    read(reference).pipe(
      Effect.match({
        onSuccess: (): SecretReferenceStatus => ({
          reference,
          provider: parseSecretReference(reference)?.provider ?? null,
          state: "resolved",
        }),
        onFailure: (error): SecretReferenceStatus => ({
          reference,
          provider: error.provider,
          state: error.state,
          message: error.message,
        }),
      }),
    );

  const resolver: SecretResolverShape = {
    resolve: read,
    check: (references, checkOptions) =>
      Effect.gen(function* () {
        const unique = [...new Set(references)];
        if (checkOptions?.refresh === true) for (const reference of unique) cache.delete(reference);
        const statuses = yield* Effect.forEach(unique, statusOf, { concurrency: 4 });
        const byReference = new Map(statuses.map((status) => [status.reference, status]));
        return references.map((reference) => byReference.get(reference)!);
      }),
    invalidate: (references) =>
      Effect.sync(() => {
        if (references === undefined) cache.clear();
        else for (const reference of references) cache.delete(reference);
      }),
    recoveries: Stream.fromPubSub(recoveries),
  };
  return resolver;
});

export const SecretResolverLive = Layer.effect(SecretResolver, makeSecretResolver());
