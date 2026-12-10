import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseSecretReference } from "@ryco/shared/secretReferences";
import { Effect, Redacted } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { makeOnePasswordSecretProvider } from "./onePasswordSecretProvider.ts";
import type { SecretResolutionError } from "./SecretProvider.ts";

/**
 * A fake `op`: it never talks to 1Password. It records its arguments and answers the way `op`
 * 2.x does for the mode the test sets (FAKE_OP_MODE). The real CLI is not used anywhere here.
 */
const FAKE_OP = `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_OP_ARGS"
case "$FAKE_OP_MODE" in
  ok) printf '%s' 'fake-secret-value-123' ;;
  service-account)
    if [ "$OP_SERVICE_ACCOUNT_TOKEN" = "ops_fake" ]; then printf '%s' 'from-service-account'; exit 0; fi
    echo '[ERROR] 2026/12/09 10:00:00 You are not currently signed in. Please run \`op signin --help\` for instructions' >&2; exit 1 ;;
  locked) echo '[ERROR] 2026/12/09 10:00:00 You are not currently signed in. Please run \`op signin --help\` for instructions' >&2; exit 1 ;;
  app-locked) echo '[ERROR] 2026/12/09 10:00:00 error initializing client: connecting to desktop app: read: connection reset, make sure 1Password CLI is installed correctly, then open the 1Password app, select 1Password > Settings > Developer and make sure the "Integrate with 1Password CLI" setting is turned on.' >&2; exit 1 ;;
  dismissed) echo '[ERROR] 2026/12/09 10:00:00 error initializing client: authorization prompt dismissed, please try again' >&2; exit 1 ;;
  missing-item) echo "[ERROR] 2026/12/09 10:00:00 could not read secret 'op://Dev/Missing/credential': could not get item: \\"Missing\\" isn't an item in the \\"Dev\\" vault. Specify the item with its UUID, name, or domain." >&2; exit 1 ;;
  empty) printf '' ;;
  slow) sleep 5; printf '%s' 'too-late' ;;
  *) echo "[ERROR] unexpected failure" >&2; exit 3 ;;
esac
`;

const SECRET = "fake-secret-value-123";
let directory: string;
let fakeOp: string;
let argsFile: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "ryco-fake-op-"));
  fakeOp = join(directory, "op");
  argsFile = join(directory, "args");
  writeFileSync(fakeOp, FAKE_OP);
  chmodSync(fakeOp, 0o755);
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const reference = (value: string) => {
  const parsed = parseSecretReference(value);
  if (parsed === null) throw new Error(`not a reference: ${value}`);
  return parsed;
};

const read = (
  mode: string,
  value = "op://Dev/GitHub/credential",
  options: { readonly env?: NodeJS.ProcessEnv; readonly timeoutMs?: number } = {},
) =>
  Effect.runPromise(
    makeOnePasswordSecretProvider({
      commands: [fakeOp],
      timeoutMs: options.timeoutMs ?? 10_000,
      env: { ...process.env, FAKE_OP_MODE: mode, FAKE_OP_ARGS: argsFile, ...options.env },
    })
      .read(reference(value))
      .pipe(Effect.result),
  );

const failure = (result: Awaited<ReturnType<typeof read>>): SecretResolutionError => {
  if (result._tag !== "Failure") throw new Error("expected a failure");
  return result.failure;
};

describe.skipIf(process.platform === "win32")("1Password secret provider (fake op)", () => {
  it("reads with op read --no-newline and answers the value redacted", async () => {
    const result = await read("ok");
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    expect(Redacted.value(result.success)).toBe(SECRET);
    // Redacted never prints the value.
    expect(String(result.success)).not.toContain(SECRET);
    expect(JSON.stringify(result.success)).not.toContain(SECRET);
    expect(readFileSync(argsFile, "utf8").trim().split("\n")).toEqual([
      "read",
      "--no-newline",
      "--cache=false",
      "op://Dev/GitHub/credential",
    ]);
  });

  it("passes the node's environment to op, so a service account token authenticates", async () => {
    const withToken = await read("service-account", undefined, {
      env: { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" },
    });
    expect(withToken._tag).toBe("Success");
    const without = await read("service-account", undefined, {
      env: { OP_SERVICE_ACCOUNT_TOKEN: "" },
    });
    expect(failure(without).state).toBe("locked");
  });

  it("explains a locked or signed-out 1Password", async () => {
    for (const mode of ["locked", "app-locked"]) {
      const error = failure(await read(mode));
      expect(error.state).toBe("locked");
      expect(error.provider).toBe("onePassword");
      expect(error.message).toMatch(/locked or not signed in/u);
      expect(error.message).toMatch(/OP_SERVICE_ACCOUNT_TOKEN/u);
    }
  });

  it("explains a dismissed prompt", async () => {
    expect(failure(await read("dismissed")).state).toBe("denied");
  });

  it("names a missing item without anything else", async () => {
    const error = failure(await read("missing-item", "op://Dev/Missing/credential"));
    expect(error.state).toBe("notFound");
    expect(error.message).toContain("op://Dev/Missing/credential");
    expect(error.message).toContain("isn't an item");
  });

  it("treats an empty field as not found", async () => {
    expect(failure(await read("empty")).state).toBe("notFound");
  });

  it("times out an unanswered prompt", async () => {
    const error = failure(await read("slow", undefined, { timeoutMs: 300 }));
    expect(error.state).toBe("timeout");
    expect(error.message).not.toContain("too-late");
  });

  it("reports a missing op CLI as unavailable", async () => {
    const result = await Effect.runPromise(
      makeOnePasswordSecretProvider({ commands: [join(directory, "no-such-op")] })
        .read(reference("op://Dev/GitHub/credential"))
        .pipe(Effect.result),
    );
    const error = failure(result);
    expect(error.state).toBe("unavailable");
    expect(error.message).toMatch(/not installed/u);
  });

  it("reports other failures with op's own first line", async () => {
    const error = failure(await read("other"));
    expect(error.state).toBe("unavailable");
    expect(error.message).toContain("unexpected failure");
  });
});
