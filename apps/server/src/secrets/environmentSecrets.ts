/**
 * Settings values that may be secret references, as the node's environment and provider
 * instances use them beyond a plain read: the status a forge shows while a reference in its
 * environment variables is read or failed, and the variables of a provider instance's
 * environment that hold references. Loaded through `import()` when a value is a reference, so
 * a node without references never evaluates it (serverBundleBoundaries.test.ts).
 *
 * @module secrets/environmentSecrets
 */
import type {
  ProviderInstanceEnvironment,
  SecretVariableResolution,
  SourceControlProviderAuth,
} from "@ryco/contracts";
import {
  isSecretReference,
  parseSecretReference,
  secretProviderLabel,
} from "@ryco/shared/secretReferences";
import { Effect, Option } from "effect";

import type { SecretResolverShape } from "./SecretResolver.ts";
import {
  noResolver,
  ProviderEnvironmentSecretError,
  resolveSecretSettingValue,
} from "./secretSettingValue.ts";

const providerOf = (reference: string): string => {
  const provider = parseSecretReference(reference)?.provider;
  return provider === undefined ? "its secret provider" : secretProviderLabel(provider);
};

/**
 * What a variable's reference resolution reads as for the user: "Reading X from 1Password…" or
 * "Could not read X from 1Password: why". Names the variable and the provider, never a value.
 */
export function secretVariableResolutionMessage(resolution: SecretVariableResolution): string {
  return resolution.state === "pending"
    ? `Reading ${resolution.variable} from ${providerOf(resolution.reference)}. Answer the unlock prompt on the node if one is open.`
    : `Could not read ${resolution.variable} from ${providerOf(resolution.reference)}: ${resolution.message ?? "it did not resolve."}`;
}

/** The variables whose value is a secret reference. */
export function secretReferenceVariables(
  environment: ProviderInstanceEnvironment | undefined,
): ReadonlyArray<{ readonly name: string; readonly reference: string }> {
  return (environment ?? []).flatMap((variable) => {
    return isSecretReference(variable.value)
      ? [{ name: variable.name, reference: variable.value }]
      : [];
  });
}

/**
 * A node-environment variable (RYCO_FORGEJO_TOKEN, say) whose value may be a secret reference:
 * the value itself, or the secret it names. A failure names the variable.
 */
export const resolveEnvironmentSecret = (
  resolver: Option.Option<SecretResolverShape>,
  variable: string,
  value: string,
): Effect.Effect<string, ProviderEnvironmentSecretError> =>
  resolveSecretSettingValue(resolver, value).pipe(
    Effect.mapError((cause) => new ProviderEnvironmentSecretError({ variable, cause })),
  );

/**
 * Where such a variable stands, for a status read that must not wait for an unlock prompt:
 * `null` when it is a literal or its secret is held now; `pending` while a read runs (one starts
 * when nothing was read yet); `failed` after the last read failed. A failed reference is not
 * read again from here, so showing a status never prompts twice: a request that needs the value
 * does, and so does Check in Settings.
 */
export const environmentSecretResolution = (
  resolver: Option.Option<SecretResolverShape>,
  variable: string,
  value: string | undefined,
): Effect.Effect<SecretVariableResolution | null> =>
  Effect.gen(function* () {
    const reference = value?.trim() ?? "";
    if (!isSecretReference(reference)) return null;
    if (Option.isNone(resolver)) {
      const error = noResolver(reference);
      return { variable, reference, state: "failed", failure: error.state, message: error.message };
    }
    const read = yield* resolver.value.peek(reference);
    switch (read.state) {
      case "cached":
        return null;
      case "failed":
        return {
          variable,
          reference,
          state: "failed",
          failure: read.error.state,
          message: read.error.message,
        };
      case "unread":
        yield* resolver.value.warm(reference);
        return { variable, reference, state: "pending" };
      case "pending":
        return { variable, reference, state: "pending" };
    }
  });

/** The resolutions of `[variable, value]` pairs that are pending or failed. */
export const environmentSecretResolutions = (
  resolver: Option.Option<SecretResolverShape>,
  variables: ReadonlyArray<readonly [variable: string, value: string | undefined]>,
): Effect.Effect<ReadonlyArray<SecretVariableResolution>> =>
  Effect.forEach(variables, ([variable, value]) =>
    environmentSecretResolution(resolver, variable, value),
  ).pipe(Effect.map((all) => all.filter((resolution) => resolution !== null)));

/** Where a forge's auth stands while one of `variables` holds a reference read or failed. */
export const environmentSecretAuth = (
  resolver: Option.Option<SecretResolverShape>,
  variables: ReadonlyArray<readonly [variable: string, value: string | undefined]>,
  host: string,
): Effect.Effect<SourceControlProviderAuth | null> =>
  Effect.map(environmentSecretResolutions(resolver, variables), (waiting) =>
    secretReferenceAuth(waiting, host),
  );

/**
 * The auth a forge reports while a node-environment secret reference it needs is being read
 * (`unknown`) or did not resolve (`unauthenticated`); `null` when none is.
 */
export function secretReferenceAuth(
  waiting: ReadonlyArray<SecretVariableResolution>,
  host: string,
): SourceControlProviderAuth | null {
  const shown = waiting.find((resolution) => resolution.state === "failed") ?? waiting[0];
  if (shown === undefined) return null;
  return {
    status: shown.state === "failed" ? "unauthenticated" : "unknown",
    account: Option.none(),
    host: Option.some(host),
    detail: Option.some(secretVariableResolutionMessage(shown)),
  };
}
