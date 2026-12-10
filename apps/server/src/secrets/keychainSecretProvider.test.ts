import { parseSecretReference } from "@ryco/shared/secretReferences";
import { Effect, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { makeKeychainSecretProvider } from "./keychainSecretProvider.ts";
import type { SecretCommandRunner } from "./SecretProvider.ts";

const parsed = parseSecretReference("keychain://ryco/github-token")!;

/** A stub runner standing in for `security` / `secret-tool`: no keychain is read. */
const runner =
  (
    result: { stdout?: string; stderr?: string; code?: number },
    calls: Array<{ command: string; args: ReadonlyArray<string> }> = [],
  ): SecretCommandRunner =>
  async (command, args) => {
    calls.push({ command, args });
    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      code: result.code ?? 0,
      signal: null,
      timedOut: false,
    };
  };

const read = (platform: NodeJS.Platform, run: SecretCommandRunner) =>
  Effect.runPromise(makeKeychainSecretProvider({ platform, run }).read(parsed).pipe(Effect.result));

describe("keychain secret provider", () => {
  it("reads a macOS generic password and drops the newline security adds", async () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const result = await read("darwin", runner({ stdout: "ghp_secret\n" }, calls));
    expect(result._tag === "Success" && Redacted.value(result.success)).toBe("ghp_secret");
    expect(calls).toEqual([
      {
        command: "/usr/bin/security",
        args: ["find-generic-password", "-s", "ryco", "-a", "github-token", "-w"],
      },
    ]);
  });

  it("reads libsecret on Linux", async () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const result = await read("linux", runner({ stdout: "ghp_secret" }, calls));
    expect(result._tag === "Success" && Redacted.value(result.success)).toBe("ghp_secret");
    expect(calls[0]?.args).toEqual(["lookup", "service", "ryco", "account", "github-token"]);
  });

  it("explains a missing item, a locked keychain and an unsupported OS", async () => {
    const missing = await read(
      "darwin",
      runner({
        code: 44,
        stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found.",
      }),
    );
    expect(missing._tag === "Failure" && missing.failure.state).toBe("notFound");
    const locked = await read(
      "darwin",
      runner({ code: 36, stderr: "User interaction is not allowed." }),
    );
    expect(locked._tag === "Failure" && locked.failure.state).toBe("locked");
    const windows = await read("win32", runner({}));
    expect(windows._tag === "Failure" && windows.failure.state).toBe("unavailable");
    expect(windows._tag === "Failure" && windows.failure.message).toContain("wincred://");
  });
});
