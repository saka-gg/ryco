import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { openDesktopAccountKeys } from "./desktopAccountKeys.ts";
import {
  createNativeSecurityHelperRunner,
  type DesktopKeyCustody,
  resolveDesktopNativeSecurityHelperPath,
} from "./nativeSecurityHelper.ts";

/**
 * The shipped helper on a real Windows, as the app drives it for a PC without a
 * security chip (docs/desktop-hub.md). `docs/opt-in-tests.md` says how to run it.
 */
describe.skipIf(process.env.RYCO_TEST_WINDOWS_HELPER !== "1")("the built Windows helper", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "ryco-windows-keys-"));
  afterAll(() => FS.rmSync(root, { recursive: true, force: true }));
  const helper = resolveDesktopNativeSecurityHelperPath({
    isPackaged: false,
    resourcesPath: "",
    moduleDirectory: Path.dirname(fileURLToPath(import.meta.url)),
  });
  const launch = (custody: DesktopKeyCustody) =>
    openDesktopAccountKeys({
      origin: "https://hub.example",
      variant: "production",
      directory: Path.join(root, "keys"),
      protection: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (bytes) => bytes.toString(),
      },
      custody,
      run: createNativeSecurityHelperRunner(helper, { custody }),
    });

  it("keeps an account's keys across launches until they are deleted", async () => {
    const first = await launch("windows");
    const key = await first.security.getSigningKey();
    const agreement = await first.security.ensureAgreementPublicKey();
    await first.records.write("hub-session-token", "token");

    const second = await launch("windows");
    expect(second.installationId).toBe(first.installationId);
    const again = await second.security.getSigningKey();
    expect(again.publicJwk).toEqual(key.publicJwk);
    const payload = new TextEncoder().encode("a DPoP proof");
    expect(
      Crypto.verify(
        "sha256",
        payload,
        {
          key: Crypto.createPublicKey({ key: { ...key.publicJwk }, format: "jwk" }),
          dsaEncoding: "ieee-p1363",
        },
        await again.sign(payload),
      ),
    ).toBe(true);
    await second.security.withAgreementSecretKey((secret) => {
      const lent = Crypto.createPrivateKey({
        key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), secret]),
        format: "der",
        type: "pkcs8",
      });
      expect(Crypto.createPublicKey(lent).export({ format: "jwk" }).x).toBe(
        Buffer.from(agreement).toString("base64url"),
      );
    });

    // Its records alone, put back after the end, open nothing: the keys are gone from Windows.
    const saved = FS.readdirSync(Path.join(root, "keys")).map(
      (name) => [name, FS.readFileSync(Path.join(root, "keys", name))] as const,
    );
    await second.forget();
    expect(FS.readdirSync(Path.join(root, "keys"))).toEqual([]);
    for (const [name, bytes] of saved) FS.writeFileSync(Path.join(root, "keys", name), bytes);
    const restored = await launch("windows");
    expect(restored.installationId).not.toBe(first.installationId);
    await restored.forget();
  });
});
