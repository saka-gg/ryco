import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvedRelease,
  companionDirectory,
  macBinary,
  macBundle,
  macManifest,
} from "./computerUsePackage.ts";
import { inspectReadiness } from "./computerUseReadiness.ts";
import { installPreview, previewSession, requireLocalMac, verifyBundle } from "./macPreview.ts";

const version = "1.2.3-beta.1";
const binary = Buffer.alloc(40);
binary.writeUInt32LE(0xfeedfacf);
binary.writeUInt32LE(0x0100000c, 4);
binary.writeUInt32LE(2, 12);
const pin = {
  ...macManifest(version),
  teamId: "ABCDE12345",
  sha256: createHash("sha256").update(binary).digest("hex"),
};

describe("local Mac preview", () => {
  it("requires exactly one reviewed pin and a local terminal", () => {
    expect(approvedRelease(version, [pin])).toEqual(pin);
    expect(approvedRelease(version, [])).toBeUndefined();
    expect(approvedRelease(version, [pin, pin])).toBeUndefined();
    expect(() => requireLocalMac(false)).toThrow();
  });
  it.each([
    { version: "1.2.3" },
    { target: "win32-arm64" },
    { protocol: 2 },
    { teamId: "unknown" },
    { sha256: "xyz" },
    { kind: "other" },
  ])("rejects incompatible pin %j", (change) => {
    expect(approvedRelease(version, [{ ...pin, ...change }])).toBeUndefined();
  });

  describe("synthetic signed bundle layout", () => {
    let dir: string;
    let app: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "ryco-preview-"));
      app = join(dir, macBundle);
      const contents = join(app, "Contents");
      for (const folder of ["Resources", "MacOS", "_CodeSignature"])
        mkdirSync(join(contents, folder), { recursive: true });
      for (const file of [
        "Info.plist",
        "Resources/icon.icns",
        "_CodeSignature/CodeResources",
        "CodeResources",
      ])
        writeFileSync(join(contents, file), "fixture");
      writeFileSync(macBinary(app), binary);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("accepts the separate stapled ticket only after the OS check", async () => {
      const verify = vi.fn();
      await verifyBundle(app, pin, verify);
      expect(verify).toHaveBeenCalledWith(app, pin.teamId);
    });

    it.each(["missing", "empty", "linked"])("rejects a %s notarization ticket", async (state) => {
      const ticket = join(app, "Contents", "CodeResources");
      rmSync(ticket);
      if (state === "empty") writeFileSync(ticket, "");
      if (state === "linked") symlinkSync(dir, ticket, "junction");
      const verify = vi.fn();
      await expect(verifyBundle(app, pin, verify)).rejects.toThrow();
      expect(verify).not.toHaveBeenCalled();
    });

    it("requires the signature check after integrity and rejects a refusal", async () => {
      const verify = vi.fn(() => {
        throw new Error("untrusted");
      });
      await expect(verifyBundle(app, pin, verify)).rejects.toThrow("signature");
      expect(verify).toHaveBeenCalledWith(app, pin.teamId);
    });
    it.each(["wrong CPU", "modified", "extra file", "linked directory"])(
      "rejects %s before invoking OS tools",
      async (change) => {
        const verify = vi.fn();
        const contents = join(app, "Contents");
        if (change === "extra file") writeFileSync(join(contents, "extra"), "extra");
        if (change === "linked directory") {
          rmSync(join(contents, "Resources"), { recursive: true });
          symlinkSync(dir, join(contents, "Resources"), "junction");
        }
        const bytes = Buffer.from(binary);
        if (change === "wrong CPU") bytes.writeUInt32LE(0x01000007, 4);
        if (change === "modified") bytes.writeUInt32LE(44, 32);
        writeFileSync(macBinary(app), bytes);
        const sha256 =
          change === "wrong CPU" ? createHash("sha256").update(bytes).digest("hex") : pin.sha256;
        await expect(verifyBundle(app, { ...pin, sha256 }, verify)).rejects.toThrow();
        expect(verify).not.toHaveBeenCalled();
      },
    );

    it.skipIf(process.platform === "win32")(
      "rechecks staging, installs once and leaves status unverified",
      async () => {
        const home = join(dir, "test-home");
        const verify = vi.fn();
        const copy = (from: string, to: string) => cpSync(from, to, { recursive: true });
        await installPreview(home, app, pin, { verify, copy });
        expect(verify).toHaveBeenCalledTimes(2);
        const result = await inspectReadiness({
          platform: "darwin",
          arch: "arm64",
          baseDir: home,
          version,
        });
        expect(result.cli).toMatchObject({
          companion: "unverified",
          nativeControl: "unavailable",
          permissions: "unverified",
        });
        await expect(installPreview(home, app, pin, { verify, copy })).rejects.toThrow(
          "already installed",
        );
        expect(readdirSync(companionDirectory(home)).toSorted()).toEqual([
          macBundle,
          "manifest.json",
        ]);
      },
    );
    it.skipIf(process.platform === "win32")(
      "discards a damaged copy without publishing a manifest",
      async () => {
        await expect(
          installPreview(dir, app, pin, {
            verify: vi.fn(),
            copy(from, to) {
              cpSync(from, to, { recursive: true });
              writeFileSync(macBinary(to), "damaged");
            },
          }),
        ).rejects.toThrow();
        expect(readdirSync(join(dir, "companions"))).toEqual([]);
      },
    );
  });
});

describe("private preview pipes", () => {
  const hello = `ryco-cli-computer-use 1 ${version} single-window-preview\n`;
  function session() {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: vi.fn(),
    });
    const result = previewSession(child, version);
    return { child, result };
  }
  it("waits for the exact greeting and sends only the preview acknowledgement", async () => {
    const { child, result } = session();
    child.stdout.write(hello.slice(0, 4));
    expect(child.stdin.read()).toBeNull();
    child.stdout.write(hello.slice(4));
    expect(child.stdin.read().toString()).toBe("preview\n");
    child.emit("close", 0);
    await result;
    expect(child.kill).not.toHaveBeenCalled();
  });
  it.each([
    "other",
    hello.replace(version, "2"),
    hello.replace("preview", "control"),
    hello + "unexpected",
  ])("rejects an invalid greeting %#", async (input) => {
    const { child, result } = session();
    child.stdout.write(input);
    await expect(result).rejects.toThrow();
    expect(child.stdin.read()).toBeNull();
    expect(child.kill).toHaveBeenCalledOnce();
  });
  it("ends on unexpected output after activation", async () => {
    const { child, result } = session();
    child.stdout.write(hello);
    child.stdout.write("more");
    await expect(result).rejects.toThrow();
    expect(child.kill).toHaveBeenCalledOnce();
  });
  it("bounds both the handshake and the attended session", async () => {
    vi.useFakeTimers();
    try {
      for (const active of [false, true]) {
        const { child, result } = session();
        if (active) child.stdout.write(hello);
        vi.advanceTimersByTime(active ? 75000 : 10000);
        await expect(result).rejects.toThrow();
        expect(child.kill).toHaveBeenCalledOnce();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
