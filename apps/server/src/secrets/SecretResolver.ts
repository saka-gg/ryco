/**
 * Resolves secret references (`@ryco/contracts`, `secretReference.ts`) on the node, at the moment
 * a value is needed.
 *
 *   - Values are held in memory only, `Redacted`, for `SECRET_CACHE_TTL_MS` (`secretResolverCore.ts`): long enough
 *     that building several provider instances unlocks the vault once, short enough that a
 *     rotated secret reaches the next use. Nothing is written to disk.
 *   - Concurrent reads of one reference share a single provider read.
 *   - A failure is not cached: the next use reads again, so unlocking the provider is enough.
 *   - `recoveries` emits when a reference whose last read failed resolves, so a provider
 *     instance that could not be built (vault locked at startup) is rebuilt.
 *   - `rotations` emits a reference whose value differs from the one read before. The resolver
 *     tells them apart by a keyed hash (HMAC-SHA-256 under a key made at startup and kept in
 *     memory), never by keeping or logging the value.
 *
 * Log lines name the reference and its state, never a value.
 *
 * This module is the boot-time shell: the resolver itself (`secretResolverCore.ts`) and each
 * provider's reader load through `import()` with the first read, so a node without secret
 * references never evaluates them (serverBundleBoundaries.test.ts).
 *
 * @module secrets/SecretResolver
 */
import type { SecretReferenceStatus } from "@ryco/contracts";
import { Context, Effect, Layer, PubSub, Stream, type Redacted } from "effect";

import { onFirstUse } from "../onFirstUse.ts";
import type { SecretResolutionError } from "./SecretProvider.ts";

/** Where a reference stands without reading it. */
export type SecretReadState =
  /** A value is held now; resolving answers at once. */
  | { readonly state: "cached" }
  /** A read runs (an unlock prompt may be waiting for an answer). */
  | { readonly state: "pending" }
  /** Nothing is held and nothing runs: the next use reads. */
  | { readonly state: "unread" }
  /** The last read failed; the next use reads again. */
  | { readonly state: "failed"; readonly error: SecretResolutionError };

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
  /** Where a reference stands, without reading it or loading a reader. */
  readonly peek: (reference: string) => Effect.Effect<SecretReadState>;
  /** Starts a read in the background unless a value is held or a read runs. Never waits. */
  readonly warm: (reference: string) => Effect.Effect<void>;
  /**
   * The keyed hash of the value last read, or `undefined` before a read succeeded. It only tells
   * two values of one reference apart in this process; it reveals nothing about them.
   */
  readonly fingerprint: (reference: string) => Effect.Effect<string | undefined>;
  /** Emits after a reference whose last read failed resolves. */
  readonly recoveries: Stream.Stream<void>;
  /** Emits a reference whose value changed since it was last read. */
  readonly rotations: Stream.Stream<string>;
}

export class SecretResolver extends Context.Service<SecretResolver, SecretResolverShape>()(
  "ryco/secrets/SecretResolver",
) {}

/**
 * The resolver, built with its first use. Only code that met a reference uses it (`peek`,
 * `fingerprint` and `invalidate` included), so a node without references never loads it.
 */
export const SecretResolverLive = Layer.effect(
  SecretResolver,
  Effect.gen(function* () {
    const recoveries = yield* PubSub.unbounded<void>();
    const rotations = yield* PubSub.unbounded<string>();
    const scope = yield* Effect.scope;
    const core = yield* onFirstUse(
      Effect.promise(() => import("./secretResolverCore.ts")).pipe(
        Effect.flatMap((module) => module.makeSecretResolver({ recoveries, rotations, scope })),
      ),
    );
    const use =
      <A extends ReadonlyArray<unknown>, B, E>(
        method: (resolver: SecretResolverShape) => (...args: A) => Effect.Effect<B, E>,
      ) =>
      (...args: A) =>
        Effect.flatMap(core, (resolver) => method(resolver)(...args));
    return SecretResolver.of({
      resolve: use((resolver) => resolver.resolve),
      check: use((resolver) => resolver.check),
      invalidate: use((resolver) => resolver.invalidate),
      peek: use((resolver) => resolver.peek),
      warm: use((resolver) => resolver.warm),
      fingerprint: use((resolver) => resolver.fingerprint),
      recoveries: Stream.fromPubSub(recoveries),
      rotations: Stream.fromPubSub(rotations),
    });
  }),
);
