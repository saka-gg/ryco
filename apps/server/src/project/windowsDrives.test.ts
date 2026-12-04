import { describe, expect, it } from "vite-plus/test";

import { makeWindowsDriveLister } from "./windowsDrives.ts";

const deferred = () => {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("makeWindowsDriveLister", () => {
  it("lists the drive roots that answer, in letter order", async () => {
    const list = makeWindowsDriveLister({
      probe: async (root) => root === "D:\\" || root === "C:\\" || root === "Z:\\",
    });
    expect(await list()).toEqual(["C:\\", "D:\\", "Z:\\"]);
  });

  it("treats a probe that rejects as a missing drive", async () => {
    const list = makeWindowsDriveLister({
      probe: async (root) => {
        if (root === "E:\\") throw new Error("device not ready");
        return root === "C:\\";
      },
    });
    expect(await list()).toEqual(["C:\\"]);
  });

  it("answers without a hung drive and never probes it twice at once", async () => {
    const hung = deferred();
    const calls = new Map<string, number>();
    let clock = 0;
    const list = makeWindowsDriveLister({
      probe: (root) => {
        calls.set(root, (calls.get(root) ?? 0) + 1);
        if (root === "Z:\\") return hung.promise;
        return Promise.resolve(root === "C:\\");
      },
      timeoutMs: 5,
      ttlMs: 0,
      now: () => clock,
    });

    expect(await list()).toEqual(["C:\\"]);
    clock += 1;
    expect(await list()).toEqual(["C:\\"]);
    expect(calls.get("Z:\\")).toBe(1);
    expect(calls.get("C:\\")).toBe(2);

    // Once the slow drive answers, the next listing includes it.
    hung.resolve(true);
    await hung.promise;
    clock += 1;
    expect(await list()).toEqual(["C:\\", "Z:\\"]);
  });

  it("reuses one listing within its lifetime and shares one in flight", async () => {
    let probes = 0;
    let clock = 0;
    const list = makeWindowsDriveLister({
      probe: async (root) => {
        probes += 1;
        return root === "C:\\";
      },
      ttlMs: 1_000,
      now: () => clock,
    });
    const [first, second] = await Promise.all([list(), list()]);
    expect(first).toEqual(["C:\\"]);
    expect(second).toBe(first);
    expect(probes).toBe(26);

    clock = 999;
    expect(await list()).toBe(first);
    expect(probes).toBe(26);

    clock = 1_000;
    await list();
    expect(probes).toBe(52);
  });
});
