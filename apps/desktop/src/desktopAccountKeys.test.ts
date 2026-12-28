import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { checkDesktopAccountKeyHardware, openDesktopAccountKeys } from "./desktopAccountKeys.ts";
import type { NativeSecurityHelperRunner } from "./nativeSecurityHelper.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) FS.rmSync(root, { recursive: true, force: true });
});

/** A TPM as the Windows helper presents it; `clear()` is what a firmware update does. */
function pc() {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "ryco-account-keys-"));
  roots.push(root);
  let keys = 0;
  let known = new Set<string>();
  const run = vi.fn<NativeSecurityHelperRunner>(async (request) => {
    const point = Buffer.from([4, ...new Uint8Array(64).fill(keys)]).toString("base64");
    if (request.operation === "signing.create") {
      keys += 1;
      const keyRecord = Buffer.from(`key-${String(keys)}`).toString("base64");
      known.add(keyRecord);
      return { ok: true, backing: "tpm", keyRecord, publicKey: point };
    }
    if (request.operation === "signing.inspect") {
      return known.has(request.keyRecord)
        ? { ok: true, backing: "tpm", publicKey: point }
        : { ok: false, error: "key_lost" };
    }
    throw new Error("unexpected");
  });
  return {
    run,
    directory: Path.join(root, "keys"),
    clear: () => (known = new Set()),
    open: (runner: NativeSecurityHelperRunner = run) =>
      openDesktopAccountKeys({
        origin: "https://hub.example",
        variant: "production",
        directory: Path.join(root, "keys"),
        protection: {
          isEncryptionAvailable: () => true,
          encryptString: (text) => Buffer.from(text),
          decryptString: (bytes) => bytes.toString(),
        },
        run: runner,
        platform: "win32",
      }),
  };
}

describe("openDesktopAccountKeys", () => {
  it("keeps one installation and its key across launches", async () => {
    const machine = pc();
    const first = await machine.open();
    await first.security.getSigningKey();
    await first.records.write("hub-session-token", "token");

    const second = await machine.open();
    expect(second.installationId).toBe(first.installationId);
    await second.security.getSigningKey();
    await expect(second.records.read("hub-session-token")).resolves.toBe("token");
    // Its key was asked for once at the second launch, and never made anew.
    expect(machine.run.mock.calls.map(([request]) => request.operation)).toEqual([
      "signing.create",
      "signing.inspect",
    ]);
  });

  it("starts over once the TPM lost the key, and leaves nothing of the old installation", async () => {
    const machine = pc();
    const first = await machine.open();
    await first.security.getSigningKey();
    await first.records.write("hub-session-token", "token");
    machine.clear();

    const second = await machine.open();
    expect(second.installationId).not.toBe(first.installationId);
    await expect(second.records.read("hub-session-token")).resolves.toBeNull();
    expect(FS.readdirSync(machine.directory)).toHaveLength(1);
    await second.security.getSigningKey();
  });

  it("never starts over because the TPM is busy, missing or answers nonsense", async () => {
    const machine = pc();
    const first = await machine.open();
    await first.security.getSigningKey();
    for (const answer of [
      { ok: false, error: "unavailable" },
      { ok: false, error: "operation_failed" },
      { ok: true, backing: "secure-enclave", publicKey: "" },
    ]) {
      expect((await machine.open(async () => answer)).installationId).toBe(first.installationId);
    }
    const crashed = async () => {
      throw new Error("the helper is gone");
    };
    expect((await machine.open(crashed)).installationId).toBe(first.installationId);
  });
});

describe("checkDesktopAccountKeyHardware", () => {
  it("tells a PC without a TPM from one that did not answer", async () => {
    await expect(
      checkDesktopAccountKeyHardware(async () => ({ ok: true, backing: "tpm" })),
    ).resolves.toBeNull();
    const refused = async () => ({ ok: false, error: "unavailable" });
    await expect(checkDesktopAccountKeyHardware(refused)).resolves.toBe("no-tpm");
    for (const answer of [{ ok: false, error: "operation_failed" }, { ok: true }, "nonsense"]) {
      await expect(checkDesktopAccountKeyHardware(async () => answer)).resolves.toBe(
        "check-failed",
      );
    }
    const crashed = async () => {
      throw new Error("the helper is gone");
    };
    await expect(checkDesktopAccountKeyHardware(crashed)).resolves.toBe("check-failed");
  });
});
