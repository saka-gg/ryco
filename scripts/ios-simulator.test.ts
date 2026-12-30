import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { takeSimulator } from "../apps/ios/scripts/simulator.ts";

let locks = "";
let inherited: string | undefined;
beforeEach(() => {
  inherited = process.env.RYCO_IOS_SIMULATOR;
  delete process.env.RYCO_IOS_SIMULATOR;
  locks = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-simulator-"));
});
afterEach(() => {
  fs.rmSync(locks, { recursive: true });
  if (inherited !== undefined) process.env.RYCO_IOS_SIMULATOR = inherited;
});
const take = (wanted?: string) => takeSimulator(wanted, { locks, pollMs: 10 });

it("lends each simulator once and waits for a free one", async () => {
  const first = await take();
  const others = [
    await take("Ryco Native B"),
    await take("Ryco Native C"),
    await take("Ryco Native D"),
    await take("Ryco Native E"),
  ];
  expect(new Set([first, ...others].map(({ udid }) => udid)).size).toBe(5);

  const waits = Promise.withResolvers<void>();
  const next = takeSimulator(undefined, { locks, pollMs: 10, onWait: waits.resolve });
  await waits.promise;

  first.release();
  const held = await next;
  expect(held.udid).toBe(first.udid);
  held.release();
  for (const other of others) other.release();
  expect(fs.readdirSync(locks)).toEqual([]);
});

it("takes over from a process that has died, also when its number is in use again", async () => {
  const { udid, release } = await take();
  release();
  const dead = spawn("true");
  await new Promise((resolve) => dead.once("exit", resolve));
  for (const [pid, started] of [
    [String(dead.pid), "Thu Jan  1 00:00:00 2026"],
    [String(process.ppid), "Thu Jan  1 00:00:00 2026"],
  ] as const) {
    fs.mkdirSync(path.join(locks, udid));
    fs.writeFileSync(path.join(locks, udid, pid), started);
    const held = await take(udid);
    expect(fs.readdirSync(path.join(locks, udid))).toEqual([String(process.pid)]);
    held.release();
  }
});

it("leaves other simulators, and one that is already held, without a lock", async () => {
  expect((await take("SOMEONE-ELSES")).udid).toBe("SOMEONE-ELSES");
  process.env.RYCO_IOS_SIMULATOR = "HELD";
  expect((await take()).udid).toBe("HELD");
  delete process.env.RYCO_IOS_SIMULATOR;
  expect(fs.readdirSync(locks)).toEqual([]);
});
