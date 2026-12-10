/**
 * Settings values that may be secret references, resolved where they are used.
 *
 * Callers hand the result straight to the one place that needs it (a child process
 * environment, a request header) and keep it out of logs, spans, errors and anything they
 * persist or return to a client.
 *
 * @module secrets/secretSettingValue
 */
import type { ProviderInstanceEnvironment } from "@ryco/contracts";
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

export class ProviderEnvironmentSecretError extends Data.TaggedError(
  "ProviderEnvironmentSecretError",
)<{
  readonly variable: string;
  readonly cause: SecretResolutionError;
}> {
  override get message(): string {
    const provider =
      this.cause.provider === null
        ? "its secret provider"
        : secretProviderLabel(this.cause.provider);
    return `Could not read ${this.variable} from ${provider}: ${this.cause.message}`;
  }
}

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
