/**
 * Windows Credential Manager: `wincred://<target>` names a generic credential by its target name
 * (what `cmdkey /generic:<target>` and the Credential Manager's "Add a generic credential" write).
 *
 * Windows ships no command that prints a stored password, so the node runs Windows PowerShell
 * with a short script that calls `CredReadW` (advapi32) through P/Invoke and prints the
 * credential blob as base64. The target reaches the script through an environment variable,
 * never through the script text, so no target can change what runs. The script is passed with
 * `-EncodedCommand`; `-NoProfile -NonInteractive` keep a profile or a prompt out of it.
 *
 * Credential Manager never prompts: it is open while the user who stored the credential is
 * signed in, which also means a node running as another account (a service) cannot see it.
 * Loaded only on Windows (`secretResolverCore.ts`); elsewhere a `wincred://` reference fails as
 * unavailable without this module.
 *
 * @module secrets/windowsCredentialSecretProvider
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

export const WINDOWS_CREDENTIAL_READ_TIMEOUT_MS = 30_000;
/** The variable the script reads the target from. */
export const WINDOWS_CREDENTIAL_TARGET_VARIABLE = "RYCO_WINCRED_TARGET";
/** The script's exit status when `CredReadW` reports ERROR_NOT_FOUND (1168). */
export const WINDOWS_CREDENTIAL_NOT_FOUND_EXIT = 3;

/** CRED_TYPE_GENERIC = 1. Prints the blob as base64 on stdout, nothing else. */
export const WINDOWS_CREDENTIAL_READ_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RycoCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr buffer);
}
'@
$pointer = [IntPtr]::Zero
if (-not [RycoCredential]::CredRead($env:${WINDOWS_CREDENTIAL_TARGET_VARIABLE}, 1, 0, [ref]$pointer)) {
  $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  [Console]::Error.WriteLine("CredRead failed with Windows error $code.")
  if ($code -eq 1168) { exit ${WINDOWS_CREDENTIAL_NOT_FOUND_EXIT} }
  exit 4
}
try {
  $credential = [Runtime.InteropServices.Marshal]::PtrToStructure($pointer, [type][RycoCredential+CREDENTIAL])
  $bytes = New-Object byte[] $credential.CredentialBlobSize
  if ($credential.CredentialBlobSize -gt 0) {
    [Runtime.InteropServices.Marshal]::Copy($credential.CredentialBlob, $bytes, 0, $credential.CredentialBlobSize)
  }
  [Console]::Out.Write([Convert]::ToBase64String($bytes))
} finally {
  [RycoCredential]::CredFree($pointer)
}
`;

export interface WindowsCredentialSecretProviderOptions {
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly run?: SecretCommandRunner;
  /** The PowerShell executables to try in order; defaults to the system one, then PATH. */
  readonly commands?: ReadonlyArray<string>;
}

const defaultRun: SecretCommandRunner = (command, args, options) =>
  runProcess(command, args, {
    timeoutMs: options.timeoutMs,
    env: options.env,
    allowNonZeroExit: true,
    shell: false,
    maxBufferBytes: 1024 * 1024,
  });

/** The arguments that run {@link WINDOWS_CREDENTIAL_READ_SCRIPT}. */
export function windowsCredentialReadArgs(): ReadonlyArray<string> {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(WINDOWS_CREDENTIAL_READ_SCRIPT, "utf16le").toString("base64"),
  ];
}

/**
 * The text a credential blob holds. Windows' own tools (`cmdkey`, the Credential Manager window)
 * store UTF-16LE; many cross-platform libraries store UTF-8. A blob that is valid UTF-8 without
 * NUL bytes is read as UTF-8, anything else of even length as UTF-16LE.
 */
export function decodeCredentialBlob(bytes: Uint8Array): string {
  const buffer = Buffer.from(bytes);
  if (buffer.length === 0) return "";
  if (!buffer.includes(0)) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      // Not UTF-8: fall through to UTF-16LE.
    }
  }
  if (buffer.length % 2 === 0) return buffer.toString("utf16le").replace(/\0+$/u, "");
  return buffer.toString("utf8");
}

export function classifyWindowsCredentialFailure(
  reference: string,
  result: Pick<ProcessRunResult, "stderr" | "code" | "timedOut">,
): { readonly state: SecretFailureState; readonly message: string } {
  if (result.timedOut) {
    return {
      state: "timeout",
      message: `Windows Credential Manager did not answer for ${reference} in time.`,
    };
  }
  if (result.code === WINDOWS_CREDENTIAL_NOT_FOUND_EXIT) {
    return {
      state: "notFound",
      message: `Windows Credential Manager has no generic credential for ${reference}. It must belong to the account the node runs as.`,
    };
  }
  const detail = firstErrorLine(result.stderr);
  return {
    state: "unavailable",
    message: `Windows Credential Manager could not read ${reference}${detail ? `: ${detail}` : "."}`,
  };
}

export const makeWindowsCredentialSecretProvider = (
  options: WindowsCredentialSecretProviderOptions = {},
): SecretProvider => {
  const env = options.env ?? process.env;
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  const commands = options.commands ?? [
    `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    "powershell.exe",
  ];
  const timeoutMs = options.timeoutMs ?? WINDOWS_CREDENTIAL_READ_TIMEOUT_MS;
  const run = options.run ?? defaultRun;
  // One PowerShell at a time: each compiles the P/Invoke type, which is the slow part.
  const reads = Semaphore.makeUnsafe(1);

  const fail = (reference: string, state: SecretFailureState, message: string) =>
    new SecretResolutionError({ provider: "windowsCredential", reference, state, message });

  const readWith = async (target: string) => {
    let lastNotFound: unknown;
    for (const command of commands) {
      try {
        return await run(command, windowsCredentialReadArgs(), {
          timeoutMs,
          env: { ...env, [WINDOWS_CREDENTIAL_TARGET_VARIABLE]: target },
        });
      } catch (cause) {
        if (!isCommandNotFound(cause)) throw cause;
        lastNotFound = cause;
      }
    }
    throw lastNotFound ?? new Error("Command not found: powershell.exe");
  };

  return {
    kind: "windowsCredential",
    readsSilently: () => true,
    read: (parsed: ParsedSecretReference) => {
      const reference = parsed.reference;
      if (parsed.provider !== "windowsCredential") {
        return Effect.fail(
          fail(reference, "invalid", `${reference} is not a Windows Credential Manager reference.`),
        );
      }
      return Effect.tryPromise({
        try: () => readWith(parsed.target),
        catch: (cause) =>
          isCommandNotFound(cause)
            ? fail(reference, "unavailable", "Windows PowerShell is missing on this node.")
            : fail(
                reference,
                "unavailable",
                `Windows Credential Manager could not be read for ${reference}.`,
              ),
      }).pipe(
        Effect.flatMap((result) => {
          if (result.code !== 0 || result.timedOut) {
            const failure = classifyWindowsCredentialFailure(reference, result);
            return Effect.fail(fail(reference, failure.state, failure.message));
          }
          const value = decodeCredentialBlob(Buffer.from(result.stdout.trim(), "base64"));
          return value.length > 0
            ? Effect.succeed(Redacted.make(value))
            : Effect.fail(
                fail(reference, "notFound", `The Windows credential ${reference} is empty.`),
              );
        }),
        (read) => reads.withPermit(read),
      );
    },
  };
};
