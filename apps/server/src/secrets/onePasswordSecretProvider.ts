/**
 * 1Password through its CLI: `op read --no-newline <op://vault/item/field>`.
 *
 * `op` inherits the node's environment and authenticates the way it would in a shell:
 *   - a service account when `OP_SERVICE_ACCOUNT_TOKEN` is set (headless nodes);
 *   - otherwise the 1Password desktop app's CLI integration, which asks for Touch ID, Windows
 *     Hello or the account password in the app. Reads are serialized so that one prompt unlocks
 *     the reads waiting behind it, and the timeout leaves time to answer it.
 * `OP_ACCOUNT` picks the account when several are signed in. Ryco never signs in, never passes a
 * session token of its own and never reads `op`'s output into a log.
 *
 * `--cache=false` keeps `op` from starting or waiting on its background cache daemon, which a
 * server process that outlives terminals should not leave behind.
 *
 * @module secrets/onePasswordSecretProvider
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

/** Long enough to reach for a fingerprint reader when the app asks. */
export const ONE_PASSWORD_READ_TIMEOUT_MS = 30_000;

/** Where `op` is looked for when it is not on the node's PATH (a desktop launch). */
const FALLBACK_COMMANDS: Partial<Record<NodeJS.Platform, ReadonlyArray<string>>> = {
  darwin: ["/opt/homebrew/bin/op", "/usr/local/bin/op"],
  linux: ["/usr/local/bin/op", "/usr/bin/op"],
};

export interface OnePasswordSecretProviderOptions {
  /** The `op` executables to try in order; defaults to `op` on PATH, then the usual installs. */
  readonly commands?: ReadonlyArray<string>;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly run?: SecretCommandRunner;
}

const defaultRun: SecretCommandRunner = (command, args, options) =>
  runProcess(command, args, {
    timeoutMs: options.timeoutMs,
    env: options.env,
    allowNonZeroExit: true,
    shell: false,
    maxBufferBytes: 1024 * 1024,
  });

/**
 * The state and readable message for a failed `op read`. Matched on the wording `op` 2.x prints;
 * anything else is `unavailable` with `op`'s own first line.
 */
export function classifyOnePasswordFailure(
  reference: string,
  result: Pick<ProcessRunResult, "stderr" | "timedOut">,
): { readonly state: SecretFailureState; readonly message: string } {
  if (result.timedOut) {
    return {
      state: "timeout",
      message: `1Password did not answer for ${reference} in time. Approve the prompt in the 1Password app, then check again.`,
    };
  }
  const stderr = result.stderr.toLowerCase();
  if (
    /authorization prompt dismissed|authorization (?:was )?denied|user (?:cancell?ed|declined)/u.test(
      stderr,
    )
  ) {
    return {
      state: "denied",
      message: `The 1Password prompt for ${reference} was dismissed. Check again and approve it in the 1Password app.`,
    };
  }
  if (
    /not (?:currently )?signed in|no accounts? (?:configured|found)|sign ?in|session expired|locked|connecting to desktop app|cannot connect to (?:the )?1password app|couldn't connect/u.test(
      stderr,
    )
  ) {
    return {
      state: "locked",
      message:
        "1Password is locked or not signed in on this node. Unlock the 1Password app with its CLI integration turned on, or set OP_SERVICE_ACCOUNT_TOKEN for the node, then check again.",
    };
  }
  if (/invalid secret reference|invalid character|could not parse/u.test(stderr)) {
    return {
      state: "invalid",
      message: `1Password does not accept ${reference} as a secret reference.`,
    };
  }
  if (
    /isn't an item|isn't a vault|isn't a field|could not find|no item|not found|doesn't have a field|does not have a field|no such|more than one item matches/u.test(
      stderr,
    )
  ) {
    const detail = firstErrorLine(result.stderr);
    return {
      state: "notFound",
      message: `1Password has nothing at ${reference}${detail ? `: ${detail}` : "."}`,
    };
  }
  const detail = firstErrorLine(result.stderr);
  return {
    state: "unavailable",
    message: `1Password could not read ${reference}${detail ? `: ${detail}` : "."}`,
  };
}

export const makeOnePasswordSecretProvider = (
  options: OnePasswordSecretProviderOptions = {},
): SecretProvider => {
  const commands = options.commands ?? ["op", ...(FALLBACK_COMMANDS[process.platform] ?? [])];
  const timeoutMs = options.timeoutMs ?? ONE_PASSWORD_READ_TIMEOUT_MS;
  const run = options.run ?? defaultRun;
  // One read at a time: a locked app prompts once, and the reads behind it find it unlocked.
  const prompts = Semaphore.makeUnsafe(1);

  const fail = (reference: string, state: SecretFailureState, message: string) =>
    new SecretResolutionError({ provider: "onePassword", reference, state, message });

  const readWith = async (reference: string) => {
    let lastNotFound: unknown;
    for (const command of commands) {
      try {
        return await run(command, ["read", "--no-newline", "--cache=false", reference], {
          timeoutMs,
          env: options.env ?? process.env,
        });
      } catch (cause) {
        if (!isCommandNotFound(cause)) throw cause;
        lastNotFound = cause;
      }
    }
    throw lastNotFound ?? new Error("Command not found: op");
  };

  return {
    kind: "onePassword",
    read: (parsed: ParsedSecretReference) => {
      const reference = parsed.reference;
      if (parsed.provider !== "onePassword") {
        return Effect.fail(
          fail(reference, "invalid", `${reference} is not a 1Password reference.`),
        );
      }
      return Effect.tryPromise({
        try: () => readWith(reference),
        catch: (cause) =>
          isCommandNotFound(cause)
            ? fail(
                reference,
                "unavailable",
                "The 1Password CLI (op) is not installed on this node. Install it and turn on its integration in the 1Password app, then check again.",
              )
            : fail(reference, "unavailable", `1Password could not be run for ${reference}.`),
      }).pipe(
        Effect.flatMap((result) => {
          if (result.code === 0 && !result.timedOut) {
            return result.stdout.length > 0
              ? Effect.succeed(Redacted.make(result.stdout))
              : Effect.fail(
                  fail(reference, "notFound", `The 1Password field ${reference} is empty.`),
                );
          }
          const failure = classifyOnePasswordFailure(reference, result);
          return Effect.fail(fail(reference, failure.state, failure.message));
        }),
        (read) => prompts.withPermit(read),
      );
    },
  };
};
