/**
 * The OS keychain: `keychain://service/account` names a generic password.
 *
 *   - macOS: `security find-generic-password -s <service> -a <account> -w` (the login keychain;
 *     macOS may ask once to let Ryco's process read the item).
 *   - Linux: libsecret's `secret-tool lookup service <service> account <account>`.
 *   - Windows: not read; Credential Manager has its own form, `wincred://target`
 *     (`windowsCredentialSecretProvider.ts`), and a `keychain://` reference fails as
 *     `unavailable` pointing at it.
 *
 * @module secrets/keychainSecretProvider
 */
import type { ParsedSecretReference } from "@ryco/shared/secretReferences";
import { Effect, Redacted } from "effect";
import * as Semaphore from "effect/Semaphore";

import { runProcess, type ProcessRunResult } from "../processRunner.ts";
import {
  firstErrorLine,
  isCommandNotFound,
  SecretResolutionError,
  type SecretCommandRunner,
  type SecretFailureState,
  type SecretProvider,
} from "./SecretProvider.ts";

export const KEYCHAIN_READ_TIMEOUT_MS = 30_000;

/** `security`'s exit status for errSecItemNotFound. */
const MACOS_ITEM_NOT_FOUND_EXIT = 44;

export interface KeychainSecretProviderOptions {
  readonly platform?: NodeJS.Platform;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly run?: SecretCommandRunner;
  /** Overrides the platform's command, for tests. */
  readonly command?: string;
}

const defaultRun: SecretCommandRunner = (command, args, options) =>
  runProcess(command, args, {
    timeoutMs: options.timeoutMs,
    env: options.env,
    allowNonZeroExit: true,
    shell: false,
    maxBufferBytes: 1024 * 1024,
  });

export function classifyKeychainFailure(
  platform: NodeJS.Platform,
  reference: string,
  result: Pick<ProcessRunResult, "stderr" | "stdout" | "code" | "timedOut">,
): { readonly state: SecretFailureState; readonly message: string } {
  if (result.timedOut) {
    return {
      state: "timeout",
      message: `The keychain did not answer for ${reference} in time. Allow access when the system asks, then check again.`,
    };
  }
  const stderr = result.stderr.toLowerCase();
  if (/user (?:canceled|cancelled)|denied/u.test(stderr)) {
    return {
      state: "denied",
      message: `Access to ${reference} was denied. Check again and allow Ryco to read the item.`,
    };
  }
  if (/interaction is not allowed|locked|unlock/u.test(stderr)) {
    return {
      state: "locked",
      message: "The keychain is locked. Unlock it, then check again.",
    };
  }
  const notFound =
    platform === "darwin"
      ? result.code === MACOS_ITEM_NOT_FOUND_EXIT || /could not be found/u.test(stderr)
      : result.code === 1 && result.stderr.trim().length === 0;
  if (notFound) {
    return {
      state: "notFound",
      message: `The keychain has no item for ${reference}.`,
    };
  }
  const detail = firstErrorLine(result.stderr);
  return {
    state: "unavailable",
    message: `The keychain could not read ${reference}${detail ? `: ${detail}` : "."}`,
  };
}

export const makeKeychainSecretProvider = (
  options: KeychainSecretProviderOptions = {},
): SecretProvider => {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? KEYCHAIN_READ_TIMEOUT_MS;
  const run = options.run ?? defaultRun;
  const prompts = Semaphore.makeUnsafe(1);

  const fail = (reference: string, state: SecretFailureState, message: string) =>
    new SecretResolutionError({ provider: "keychain", reference, state, message });

  const invocation = (
    service: string,
    account: string,
  ): { readonly command: string; readonly args: ReadonlyArray<string> } | null => {
    if (platform === "darwin") {
      return {
        command: options.command ?? "/usr/bin/security",
        args: ["find-generic-password", "-s", service, "-a", account, "-w"],
      };
    }
    if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
      return {
        command: options.command ?? "secret-tool",
        args: ["lookup", "service", service, "account", account],
      };
    }
    return null;
  };

  return {
    kind: "keychain",
    read: (parsed: ParsedSecretReference) => {
      const reference = parsed.reference;
      if (parsed.provider !== "keychain") {
        return Effect.fail(fail(reference, "invalid", `${reference} is not a keychain reference.`));
      }
      const command = invocation(parsed.service, parsed.account);
      if (command === null) {
        return Effect.fail(
          fail(
            reference,
            "unavailable",
            platform === "win32"
              ? "Windows nodes read Credential Manager instead: write the reference as wincred://target."
              : "Keychain references are not supported on this node's operating system yet.",
          ),
        );
      }
      return Effect.tryPromise({
        try: () =>
          run(command.command, command.args, { timeoutMs, env: options.env ?? process.env }),
        catch: (cause) =>
          isCommandNotFound(cause)
            ? fail(
                reference,
                "unavailable",
                platform === "darwin"
                  ? "The macOS security tool is missing on this node."
                  : "libsecret's secret-tool is not installed on this node.",
              )
            : fail(reference, "unavailable", `The keychain could not be read for ${reference}.`),
      }).pipe(
        Effect.flatMap((result) => {
          if (result.code === 0 && !result.timedOut) {
            // `security -w` ends the password with a newline it adds itself.
            const value =
              platform === "darwin" ? result.stdout.replace(/\r?\n$/u, "") : result.stdout;
            return value.length > 0
              ? Effect.succeed(Redacted.make(value))
              : Effect.fail(
                  fail(reference, "notFound", `The keychain item ${reference} is empty.`),
                );
          }
          const failure = classifyKeychainFailure(platform, reference, result);
          return Effect.fail(fail(reference, failure.state, failure.message));
        }),
        (read) => prompts.withPermit(read),
      );
    },
  };
};
