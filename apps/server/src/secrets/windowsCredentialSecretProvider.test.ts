import { parseSecretReference } from "@ryco/shared/secretReferences";
import { Effect, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { SecretCommandRunner } from "./SecretProvider.ts";
import {
  decodeCredentialBlob,
  makeWindowsCredentialSecretProvider,
  WINDOWS_CREDENTIAL_READ_SCRIPT,
  WINDOWS_CREDENTIAL_TARGET_VARIABLE,
} from "./windowsCredentialSecretProvider.ts";

const SECRET = "sk-wincred-secret-never-shown";
const parsed = parseSecretReference("wincred://git:https://github.com")!;

interface Call {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly target: string | undefined;
}

/** A fake runner standing in for PowerShell: Credential Manager is never read. */
const runner =
  (
    result: { stdout?: string; stderr?: string; code?: number; timedOut?: boolean },
    calls: Array<Call> = [],
  ): SecretCommandRunner =>
  async (command, args, options) => {
    calls.push({ command, args, target: options.env[WINDOWS_CREDENTIAL_TARGET_VARIABLE] });
    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      code: result.code ?? 0,
      signal: null,
      timedOut: result.timedOut ?? false,
    };
  };

const read = (run: SecretCommandRunner, commands?: ReadonlyArray<string>) =>
  Effect.runPromise(
    makeWindowsCredentialSecretProvider({
      run,
      env: { SystemRoot: "C:\\Windows" },
      ...(commands ? { commands } : {}),
    })
      .read(parsed)
      .pipe(Effect.result),
  );

const base64 = (text: string, encoding: BufferEncoding) =>
  Buffer.from(text, encoding).toString("base64");

describe("Windows Credential Manager secret provider", () => {
  it("runs the system PowerShell with the target in the environment, not in the script", async () => {
    const calls: Array<Call> = [];
    const result = await read(runner({ stdout: base64(SECRET, "utf16le") }, calls));
    expect(result._tag === "Success" && Redacted.value(result.success)).toBe(SECRET);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.command).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(call?.args.slice(0, 5)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
    ]);
    expect(call?.target).toBe("git:https://github.com");
    const script = Buffer.from(call?.args[5] ?? "", "base64").toString("utf16le");
    expect(script).toBe(WINDOWS_CREDENTIAL_READ_SCRIPT);
    expect(script).not.toContain("github.com");
    expect(script).toContain(`$env:${WINDOWS_CREDENTIAL_TARGET_VARIABLE}`);
  });

  it("falls back to powershell.exe on PATH when the system copy is missing", async () => {
    const calls: Array<string> = [];
    const run: SecretCommandRunner = async (command) => {
      calls.push(command);
      if (command.includes("System32")) throw new Error(`Command not found: ${command}`);
      return { stdout: base64(SECRET, "utf8"), stderr: "", code: 0, signal: null, timedOut: false };
    };
    const result = await read(run);
    expect(result._tag === "Success" && Redacted.value(result.success)).toBe(SECRET);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe("powershell.exe");
  });

  it("decodes UTF-16LE blobs (cmdkey) and UTF-8 blobs (cross-platform libraries)", () => {
    expect(decodeCredentialBlob(Buffer.from("tökén", "utf16le"))).toBe("tökén");
    expect(decodeCredentialBlob(Buffer.from("tökén", "utf8"))).toBe("tökén");
    expect(decodeCredentialBlob(Buffer.from("密码密码", "utf16le"))).toBe("密码密码");
    expect(decodeCredentialBlob(new Uint8Array())).toBe("");
  });

  it("explains a missing credential, a timeout, an empty blob and a missing PowerShell", async () => {
    const missing = await read(
      runner({ code: 3, stderr: "CredRead failed with Windows error 1168." }),
    );
    expect(missing._tag === "Failure" && missing.failure.state).toBe("notFound");
    const timeout = await read(runner({ code: 1, timedOut: true }));
    expect(timeout._tag === "Failure" && timeout.failure.state).toBe("timeout");
    const empty = await read(runner({ stdout: "" }));
    expect(empty._tag === "Failure" && empty.failure.state).toBe("notFound");
    const other = await read(runner({ code: 4, stderr: "CredRead failed with Windows error 5." }));
    expect(other._tag === "Failure" && other.failure.state).toBe("unavailable");
    expect(other._tag === "Failure" && other.failure.message).toContain("Windows error 5");
    const noPowerShell = await read(async (command) => {
      throw new Error(`Command not found: ${command}`);
    });
    expect(noPowerShell._tag === "Failure" && noPowerShell.failure.state).toBe("unavailable");
  });

  it("never puts the value into an error message", async () => {
    // A PowerShell that printed the blob and still failed: the message names the reference only.
    const result = await read(runner({ code: 4, stdout: base64(SECRET, "utf16le"), stderr: "" }));
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(result._tag === "Failure" && result.failure.message).toContain(parsed.reference);
  });

  it("reads silently, so it may be re-read on a timer", () => {
    expect(makeWindowsCredentialSecretProvider({ run: runner({}) }).readsSilently?.()).toBe(true);
  });
});
