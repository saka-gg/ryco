import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { makePrivateWorkDir, withPrivateJobFile } from "./reconnectCatchUpJobFile.ts";

describe("private reconnect benchmark job descriptors", () => {
  it("uses a private directory and removes descriptors after both successful and failed workers", async () => {
    const parent = mkdtempSync(join(tmpdir(), "ryco-job-fixture-"));
    const work = join(parent, "work");
    const file = join(work, "test.job.json");
    try {
      makePrivateWorkDir(work);
      if (process.platform !== "win32") expect(statSync(work).mode & 0o077).toBe(0);
      expect(
        await withPrivateJobFile(file, "synthetic input", async () => {
          if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
          expect(readFileSync(file, "utf8")).toBe("synthetic input");
          return "result";
        }),
      ).toBe("result");
      expect(existsSync(file)).toBe(false);

      await expect(
        withPrivateJobFile(file, "synthetic input", async () => {
          expect(existsSync(file)).toBe(true);
          throw new Error("worker failed");
        }),
      ).rejects.toThrow("worker failed");
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("does not overwrite or remove a preexisting descriptor", async () => {
    const parent = mkdtempSync(join(tmpdir(), "ryco-job-fixture-"));
    const file = join(parent, "test.job.json");
    try {
      writeFileSync(file, "existing");
      await expect(
        withPrivateJobFile(file, "replacement", async () => "unused"),
      ).rejects.toMatchObject({ code: "EEXIST" });
      expect(readFileSync(file, "utf8")).toBe("existing");
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
