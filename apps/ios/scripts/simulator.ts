/**
 * Lends out the simulators this repository's checkouts share.
 *
 *   node apps/ios/scripts/simulator.ts [--simulator <name or udid>] <command> [arguments...]
 *
 * Takes whichever is free, waits when none is, runs the command with
 * `RYCO_IOS_SIMULATOR` set to it and gives it back when the command ends.
 * `e2e.ts` and `run.sh` do this by themselves; inside this command they use the
 * simulator it holds. `RYCO_IOS_SIMULATOR` always means: already mine.
 */
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const SHARED = [
  { name: "Ryco Native A", udid: "55847D4B-079E-43ED-AFD4-35A0272700F8" },
  { name: "Ryco Native B", udid: "0A88A31E-9DAC-4293-94FD-35943984A4A1" },
  { name: "Ryco Native C", udid: "E4F8DC1A-CC93-4361-93F0-546F871457C1" },
  { name: "Ryco Native D", udid: "63531514-377F-42B2-A8E1-5913B8CB7D32" },
  { name: "Ryco Native E", udid: "4EAB9540-87F1-46BB-A723-DE68E022CF1B" },
] as const;
const defaultLocks = path.join(os.homedir(), "Library/Caches/ryco-native/locks");

export interface HeldSimulator {
  readonly udid: string;
  /** Also happens when this process exits. */
  readonly release: () => void;
}

/** When the process started, which tells it from a later one with its number; "" once it is gone. */
function startOf(pid: string): string {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", pid], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function ignoring(codes: ReadonlyArray<string>, action: () => void): boolean {
  try {
    action();
    return true;
  } catch (error) {
    if (codes.includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

/**
 * A lock is a directory with one file, named after the holder's PID. It appears
 * with the file in it, by a rename, which fails while another holder's file is
 * there. Letting go removes the file of one certain holder, then the directory
 * if it is empty, so nobody can remove a lock that has since changed hands.
 */
function removeLock(lock: string, pid: string): void {
  ignoring(["ENOENT"], () => fs.unlinkSync(path.join(lock, pid)));
  ignoring(["ENOENT", "ENOTEMPTY"], () => fs.rmdirSync(lock));
}

function tryLock(lock: string): boolean {
  for (const pid of fs.existsSync(lock) ? readHolders(lock) : []) {
    const started = startOf(pid);
    let recorded = "";
    ignoring(["ENOENT"], () => {
      recorded = fs.readFileSync(path.join(lock, pid), "utf8");
    });
    if (started !== "" && started === recorded) return false;
    removeLock(lock, pid);
  }
  const mine = fs.mkdtempSync(`${lock}.taking-`);
  fs.writeFileSync(path.join(mine, String(process.pid)), startOf(String(process.pid)));
  if (ignoring(["ENOTEMPTY", "EEXIST"], () => fs.renameSync(mine, lock))) return true;
  fs.rmSync(mine, { recursive: true });
  return false;
}

function readHolders(lock: string): ReadonlyArray<string> {
  let holders: ReadonlyArray<string> = [];
  ignoring(["ENOENT"], () => {
    holders = fs.readdirSync(lock);
  });
  return holders;
}

/** Any simulator but the shared ones is the caller's own business and has no lock. */
export async function takeSimulator(
  wanted?: string,
  options: {
    readonly locks?: string;
    readonly pollMs?: number;
    readonly onWait?: () => void;
  } = {},
): Promise<HeldSimulator> {
  const held = process.env.RYCO_IOS_SIMULATOR ?? "";
  if (held !== "" && (wanted ?? held) === held) return { udid: held, release: () => {} };
  const candidates = SHARED.filter(
    ({ name, udid }) => wanted === undefined || udid === wanted || name === wanted,
  );
  if (candidates.length === 0) return { udid: wanted!, release: () => {} };

  const locks = options.locks ?? defaultLocks;
  fs.mkdirSync(locks, { recursive: true });
  for (let waiting = false; ; waiting = true) {
    for (const { name, udid } of candidates) {
      const lock = path.join(locks, udid);
      if (!tryLock(lock)) continue;
      const release = () => {
        process.off("exit", release);
        removeLock(lock, String(process.pid));
      };
      process.once("exit", release);
      console.error(`Using the simulator ${name}.`);
      return { udid, release };
    }
    if (!waiting) {
      const holders = candidates.map(
        ({ name, udid }) => `${name} (process ${readHolders(path.join(locks, udid)).join()})`,
      );
      console.error(`Waiting for a simulator: ${holders.join(", ")}`);
      options.onWait?.();
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2000));
  }
}

if (import.meta.main) {
  let command = process.argv.slice(2);
  let wanted: string | undefined;
  if (command[0] === "--simulator") [, wanted, ...command] = command;
  const [program, ...args] = command;
  if (program === undefined) {
    console.error("usage: simulator.ts [--simulator <udid>] <command> [arguments...]");
    process.exit(2);
  }
  // Without a handler, a signal would end this process before its exit handlers run.
  const stopWaiting = () => process.exit(130);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.once(signal, stopWaiting);
  const simulator = await takeSimulator(wanted);
  const child = spawn(program, args, {
    stdio: "inherit",
    env: { ...process.env, RYCO_IOS_SIMULATOR: simulator.udid },
  });
  for (const signal of signals) {
    process.off(signal, stopWaiting);
    // The command decides when it is done; the simulator is its until then.
    process.on(signal, () => child.kill(signal));
  }
  child.once("error", (error) => {
    console.error(error.message);
    process.exit(127);
  });
  child.once("exit", (code) => process.exit(code ?? 130));
}
