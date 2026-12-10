/**
 * Settings values that may be secret references, resolved where they are used.
 *
 * Callers hand the result straight to the one place that needs it (a child process
 * environment, a request header) and keep it out of logs, spans, errors and anything they
 * persist or return to a client.
 *
 * @module secrets/secretSettingValue
 */
import type { ProviderInstanceEnvironment, SecretVariableResolution } from "@ryco/contracts";
import {
  isSecretReference,
  parseSecretReference,
  secretProviderLabel,
} from "@ryco/shared/secretReferences";
import { Data, Effect, Option, Redacted } from "effect";

import { SecretResolutionError } from "./SecretProvider.ts";
import type { SecretResolverShape } from "./SecretResolver.ts";

const noResolver = (reference: string) =>
  new SecretResolutionError({
    provider: parseSecretReference(reference)?.provider ?? null,
    reference,
    state: "unavailable",
    message: `Secret references cannot be read here, so ${reference} was not resolved.`,
  });

/**
 * `value` itself when it is a literal; the secret it names when it is a reference. A stored
 * credential is compared trimmed, as its readers already trim it.
 */
export const resolveSecretSettingValue = (
  resolver: Option.Option<SecretResolverShape>,
  value: string,
): Effect.Effect<string, SecretResolutionError> => {
  const trimmed = value.trim();
  if (!isSecretReference(trimmed)) return Effect.succeed(value);
  if (Option.isNone(resolver)) return Effect.fail(noResolver(trimmed));
  return resolver.value.resolve(trimmed).pipe(Effect.map(Redacted.value));
};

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

/** Whether any variable's value is a secret reference. */
export function environmentHasSecretReferences(
  environment: ProviderInstanceEnvironment | undefined,
): boolean {
  return (environment ?? []).some((variable) => isSecretReference(variable.value));
}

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

export class ProviderEnvironmentSecretError extends Data.TaggedError(
  "ProviderEnvironmentSecretError",
)<{
  readonly variable: string;
  readonly cause: SecretResolutionError;
}> {
  override get message(): string {
    return secretVariableResolutionMessage({
      variable: this.variable,
      reference: this.cause.reference,
      state: "failed",
      message: this.cause.message,
    });
  }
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

/**
 * The environment with every reference replaced by the secret it names, read in order (a locked
 * provider prompts once). Fails on the first variable that does not resolve, naming it.
 */
export const resolveProviderInstanceEnvironment = (
  resolver: Option.Option<SecretResolverShape>,
  environment: ProviderInstanceEnvironment,
): Effect.Effect<ProviderInstanceEnvironment, ProviderEnvironmentSecretError> =>
  Effect.forEach(environment, (variable) =>
    isSecretReference(variable.value)
      ? resolveSecretSettingValue(resolver, variable.value).pipe(
          Effect.map((value) => ({ ...variable, value })),
          Effect.mapError(
            (cause) => new ProviderEnvironmentSecretError({ variable: variable.name, cause }),
          ),
        )
      : Effect.succeed(variable),
  );
