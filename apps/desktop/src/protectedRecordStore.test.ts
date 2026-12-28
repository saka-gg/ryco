import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  createDesktopProtectedRecordStore,
  desktopProtectedRecordExists,
} from "./protectedRecordStore.ts";

describe("records on Windows", () => {
  const open = (directory: string, platform: NodeJS.Platform) =>
    createDesktopProtectedRecordStore({
      directory,
      namespace: "a".repeat(64),
      protection: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (bytes) => bytes.toString(),
      },
      platform,
    });

  it("relies on the profile and the encryption, where there are no file modes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "ryco-records-"));
    try {
      const store = open(directory, "win32");
      await store.create("signing", "key");
      await store.write("hub-session-token", "one");
      await store.write("hub-session-token", "two");
      // What Node reports for every folder and file on Windows.
      chmodSync(directory, 0o777);
      for (const name of readdirSync(directory)) chmodSync(join(directory, name), 0o666);

      await expect(store.read("signing")).resolves.toBe("key");
      await expect(store.read("hub-session-token")).resolves.toBe("two");
      await expect(open(directory, "darwin").read("signing")).rejects.toThrow();
      await store.delete("signing");
      await expect(store.read("signing")).resolves.toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("protected session startup hint", () => {
  it("ignores keys from cancelled setup and detects retained sessions without reading secrets", () => {
    const directory = mkdtempSync(join(tmpdir(), "ryco-session-hint-"));
    const input = { directory, name: "hub-session-token" };
    try {
      expect(desktopProtectedRecordExists(input)).toBe(false);
      writeFileSync(join(directory, `${"a".repeat(64)}.installation-id.record`), "opaque");
      expect(desktopProtectedRecordExists(input)).toBe(false);
      writeFileSync(join(directory, `invalid.hub-session-token.record`), "opaque");
      expect(desktopProtectedRecordExists(input)).toBe(false);
      writeFileSync(join(directory, `${"b".repeat(64)}.hub-session-token.record`), "opaque");
      expect(desktopProtectedRecordExists(input)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(desktopProtectedRecordExists(input)).toBe(false);
  });
});
