/**
 * One secret manager the node reads references from (`@ryco/contracts`, `secretReference.ts`).
 *
 * A provider reads one reference and answers the value `Redacted`, or a
 * {@link SecretResolutionError} whose message says what the user can do about it. Neither ever
 * carries the value in a message, a log line or a span attribute: only `Redacted.value` at the
 * one place a value is handed to a child process or a request header reveals it.
 *
 * @module secrets/SecretProvider
 */
import type { SecretProviderKind, SecretReferenceState } from "@ryco/contracts";
import type { ParsedSecretReference } from "@ryco/shared/secretReferences";
import { Data, type Effect, type Redacted } from "effect";

import type { ProcessRunResult } from "../processRunner.ts";

export type SecretFailureState = Exclude<SecretReferenceState, "resolved">;

export class SecretResolutionError extends Data.TaggedError("SecretResolutionError")<{
  readonly provider: SecretProviderKind | null;
  readonly reference: string;
  readonly state: SecretFailureState;
  /** Readable, names the reference, never the value. */
  readonly message: string;
}> {}

export interface SecretProvider {
  readonly kind: SecretProviderKind;
  /**
   * Reads one reference of this provider's kind. Reads that could raise a prompt (an unlock, a
   * biometric check) are serialized by the provider, so one prompt unlocks the rest.
   */
  readonly read: (
    reference: ParsedSecretReference,
  ) => Effect.Effect<Redacted.Redacted<string>, SecretResolutionError>;
  /**
   * Whether a read can never ask the user anything now (a 1Password service account, Windows
   * Credential Manager). Only such references are read again on a timer to notice a rotation.
   * Absent means it may prompt.
   */
  readonly readsSilently?: () => boolean;
}

/** Runs a provider's CLI; `runProcess` on the node, a stub in tests. */
export type SecretCommandRunner = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly timeoutMs: number; readonly env: NodeJS.ProcessEnv },
) => Promise<ProcessRunResult>;

/** The first line of a CLI's error output, bounded, for a message the user reads. */
export function firstErrorLine(stderr: string): string {
  const line =
    stderr
      .split(/\r?\n/u)
      .map((part) =>
        part.replace(/^\[ERROR\]\s*(?:\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s*)?/u, "").trim(),
      )
      .find((part) => part.length > 0) ?? "";
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** A spawn failure because the command does not exist (see `processRunner.ts`). */
export function isCommandNotFound(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return (
    cause.message.startsWith("Command not found:") ||
    (cause as NodeJS.ErrnoException).code === "ENOENT"
  );
}
