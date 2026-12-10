/**
 * The secret resolver (`SecretResolver.ts`), loaded with the first read.
 *
 * Besides the cache, the shared reads and the recovery signal it keeps, per reference and in
 * memory only:
 *   - a keyed hash of the value last read (HMAC-SHA-256 under a random key made when the
 *     resolver loads), so a read that returns a different value publishes the reference on
 *     `rotations`. The hash never leaves the process and the key is never written anywhere;
 *   - the last failure, for `peek`;
 *   - when a value was last used, so the periodic re-read below skips references nothing uses.
 *
 * A rotated value is noticed by any read after the cached one expired: a use (a provider
 * instance being built, a session's MCP server, a forge request), the user's Check in Settings,
 * a provider reporting it is signed out (`ProviderInstanceRegistryLive.ts`) or the periodic
 * re-read. The periodic re-read ({@link SECRET_REFRESH_INTERVAL_MS}) only touches references
 * used in the last day whose provider reads without asking the user (`readsSilently`): a
 * 1Password service account, Windows Credential Manager. A reference that could raise an unlock
 * prompt is never read on a timer.
 *
 * @module secrets/secretResolverCore
 */
import { createHmac, randomBytes } from "node:crypto";

import type { SecretProviderKind, SecretReferenceStatus } from "@ryco/contracts";
import { parseSecretReference, secretProviderLabel } from "@ryco/shared/secretReferences";
import { Deferred, Effect, PubSub, Redacted, Schedule, type Scope, Stream } from "effect";

import { SecretResolutionError, type SecretProvider } from "./SecretProvider.ts";
import type { SecretReadState, SecretResolverShape } from "./SecretResolver.ts";

/** How long a value read is held (see `SecretResolver.ts`). */
export const SECRET_CACHE_TTL_MS = 2 * 60_000;

const SECRET_CACHE_MAX_ENTRIES = 256;
/** How often references whose provider never prompts are read again to notice a rotation. */
export const SECRET_REFRESH_INTERVAL_MS = 30 * 60_000;
/** A reference not used for this long is no longer read on the timer. */
const SECRET_REFRESH_USED_WITHIN_MS = 24 * 60 * 60_000;

export interface SecretResolverOptions {
  readonly providers?: ReadonlyArray<SecretProvider>;
  readonly ttlMs?: number;
  readonly now?: () => number;
  /** Shared with the boot-time shell, which hands out their streams before this loads. */
  readonly recoveries?: PubSub.PubSub<void>;
  readonly rotations?: PubSub.PubSub<string>;
  /** Background reads (`warm`, the periodic re-read) run here; without it, `warm` reads inline. */
  readonly scope?: Scope.Scope;
  /** The periodic re-read; `0` turns it off. Needs `scope`. */
  readonly refreshEveryMs?: number;
}

/** A provider whose reader loads with its first read; a failed load is retried by the next. */
const loadOnFirstRead = (
  kind: SecretProviderKind,
  load: () => Promise<SecretProvider>,
  readsSilently?: () => boolean,
): SecretProvider => {
  let loaded: Promise<SecretProvider> | null = null;
  return {
    kind,
    ...(readsSilently ? { readsSilently } : {}),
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

const defaultSecretProviders = (
  platform: NodeJS.Platform = process.platform,
): ReadonlyArray<SecretProvider> => [
  loadOnFirstRead(
    "onePassword",
    () =>
      import("./onePasswordSecretProvider.ts").then((module) =>
        module.makeOnePasswordSecretProvider(),
      ),
    // A service account reads without the desktop app, so without a prompt.
    () => (process.env.OP_SERVICE_ACCOUNT_TOKEN ?? "").trim().length > 0,
  ),
  loadOnFirstRead("keychain", () =>
    import("./keychainSecretProvider.ts").then((module) => module.makeKeychainSecretProvider()),
  ),
  // Credential Manager exists only on Windows: elsewhere such a reference fails as unavailable
  // without loading anything.
  ...(platform === "win32"
    ? [
        loadOnFirstRead(
          "windowsCredential",
          () =>
            import("./windowsCredentialSecretProvider.ts").then((module) =>
              module.makeWindowsCredentialSecretProvider(),
            ),
          () => true,
        ),
      ]
    : []),
];

const unsupportedMessage = (kind: SecretProviderKind): string =>
  kind === "windowsCredential"
    ? "Windows Credential Manager references can only be read on a Windows node."
    : `This node cannot read ${secretProviderLabel(kind)} references.`;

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
  const lastFailure = new Map<string, SecretResolutionError>();
  const fingerprints = new Map<string, string>();
  const lastUsedAt = new Map<string, number>();
  const recoveries = options.recoveries ?? (yield* PubSub.unbounded<void>());
  const rotations = options.rotations ?? (yield* PubSub.unbounded<string>());
  // Never leaves this process: a fingerprint means nothing without it.
  const fingerprintKey = randomBytes(32);
  const fingerprintOf = (value: Redacted.Redacted<string>) =>
    createHmac("sha256", fingerprintKey).update(Redacted.value(value)).digest("base64url");

  const remember = (reference: string, value: Redacted.Redacted<string>) => {
    cache.delete(reference);
    cache.set(reference, { value, expiresAt: now() + ttlMs });
    while (cache.size > SECRET_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  /** Records a fresh read; true when it differs from the value read before. */
  const recordFingerprint = (reference: string, value: Redacted.Redacted<string>): boolean => {
    const next = fingerprintOf(value);
    const previous = fingerprints.get(reference);
    fingerprints.delete(reference);
    fingerprints.set(reference, next);
    while (fingerprints.size > SECRET_CACHE_MAX_ENTRIES) {
      const oldest = fingerprints.keys().next().value;
      if (oldest === undefined) break;
      fingerprints.delete(oldest);
      lastUsedAt.delete(oldest);
    }
    return previous !== undefined && previous !== next;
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
              "This value is not a secret reference (op://vault/item/field, keychain://service/account or wincred://target).",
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
            message: unsupportedMessage(parsed.provider),
          }),
        );
      }
      const deferred = Deferred.makeUnsafe<Redacted.Redacted<string>, SecretResolutionError>();
      inflight.set(reference, deferred);
      const providerRead = provider.read(parsed).pipe(
        Effect.tap((value) =>
          Effect.suspend(() => {
            remember(reference, value);
            const rotated = recordFingerprint(reference, value);
            const recovered = lastFailure.delete(reference);
            return Effect.all(
              [
                rotated
                  ? Effect.logInfo("secret reference value changed", {
                      provider: parsed.provider,
                      reference,
                    }).pipe(Effect.andThen(PubSub.publish(rotations, reference)))
                  : Effect.void,
                recovered
                  ? Effect.logInfo("secret reference resolves again", {
                      provider: parsed.provider,
                      reference,
                    }).pipe(Effect.andThen(PubSub.publish(recoveries, undefined)))
                  : Effect.void,
              ],
              { discard: true },
            );
          }),
        ),
        Effect.tapError((error) =>
          Effect.suspend(() => {
            const first = !lastFailure.has(reference);
            lastFailure.set(reference, error);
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
      // The read runs on its own: a caller that goes away (a superseded provider instance build,
      // a closed request) leaves it running for the others waiting, and never stops `op` while
      // its unlock prompt is open.
      return (
        options.scope === undefined
          ? Effect.forkDetach(providerRead)
          : Effect.forkIn(providerRead, options.scope)
      ).pipe(Effect.andThen(Deferred.await(deferred)));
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

  const peek = (reference: string): SecretReadState => {
    const hit = cache.get(reference);
    if (hit !== undefined && hit.expiresAt > now()) return { state: "cached" };
    if (inflight.has(reference)) return { state: "pending" };
    const failure = lastFailure.get(reference);
    return failure === undefined ? { state: "unread" } : { state: "failed", error: failure };
  };

  const inBackground = (effect: Effect.Effect<unknown, SecretResolutionError>) => {
    const quiet = Effect.ignore(effect);
    return options.scope === undefined
      ? quiet
      : Effect.forkIn(quiet, options.scope).pipe(Effect.asVoid);
  };

  const resolver: SecretResolverShape = {
    resolve: (reference) =>
      Effect.suspend(() => {
        lastUsedAt.set(reference, now());
        return read(reference);
      }),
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
    peek: (reference) => Effect.sync(() => peek(reference)),
    warm: (reference) =>
      Effect.suspend(() => {
        const state = peek(reference).state;
        if (state === "cached" || state === "pending") return Effect.void;
        lastUsedAt.set(reference, now());
        return inBackground(read(reference));
      }),
    fingerprint: (reference) => Effect.sync(() => fingerprints.get(reference)),
    recoveries: Stream.fromPubSub(recoveries),
    rotations: Stream.fromPubSub(rotations),
  };

  // Reads again, on a timer, the references in use whose provider never prompts, so a rotated
  // value is noticed without the user doing anything.
  const refreshEveryMs = options.refreshEveryMs ?? SECRET_REFRESH_INTERVAL_MS;
  if (options.scope !== undefined && refreshEveryMs > 0) {
    const refreshSilently = Effect.suspend(() => {
      const cutoff = now() - SECRET_REFRESH_USED_WITHIN_MS;
      const due = [...fingerprints.keys()].filter((reference) => {
        if ((lastUsedAt.get(reference) ?? 0) < cutoff || inflight.has(reference)) return false;
        const kind = parseSecretReference(reference)?.provider;
        return kind !== undefined && providers.get(kind)?.readsSilently?.() === true;
      });
      return Effect.forEach(
        due,
        (reference) =>
          Effect.suspend(() => {
            cache.delete(reference);
            return Effect.ignore(read(reference));
          }),
        { discard: true },
      );
    });
    yield* Effect.forkIn(
      refreshSilently.pipe(
        Effect.repeat(Schedule.spaced(refreshEveryMs)),
        Effect.delay(refreshEveryMs),
      ),
      options.scope,
    );
  }

  return resolver;
});
