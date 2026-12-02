/**
 * windowsDrives - the drive roots of a Windows node (`C:\`, `D:\`, a mapped `Z:\`), so the folder
 * pickers can offer every drive instead of only the one home is on.
 *
 * Each letter's root is probed with a `stat`. A disconnected network drive can hold that call
 * for many seconds and with it a libuv threadpool thread, so a probe still running is reused
 * rather than started again, a listing waits at most `timeoutMs` for it (keeping the letter's
 * last known answer meanwhile), and one listing is shared for `ttlMs`.
 *
 * @module windowsDrives
 */
import { stat } from "node:fs/promises";

const DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** How long a listing waits for a slow drive before it answers with that drive's last state. */
export const WINDOWS_DRIVE_PROBE_TIMEOUT_MS = 750;
/** How long one listing is reused. */
export const WINDOWS_DRIVE_LIST_TTL_MS = 15_000;

export interface WindowsDriveListerOptions {
  /** Whether a drive root (`"C:\\"`) answers as a directory; `stat` by default. */
  readonly probe?: (root: string) => Promise<boolean>;
  readonly timeoutMs?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/** Lists the drive roots that answer, in letter order. Never rejects. */
export type WindowsDriveLister = () => Promise<ReadonlyArray<string>>;

const statProbe = async (root: string): Promise<boolean> => {
  try {
    return (await stat(root)).isDirectory();
  } catch {
    return false;
  }
};

export function makeWindowsDriveLister(
  options: WindowsDriveListerOptions = {},
): WindowsDriveLister {
  const probe = options.probe ?? statProbe;
  const timeoutMs = options.timeoutMs ?? WINDOWS_DRIVE_PROBE_TIMEOUT_MS;
  const ttlMs = options.ttlMs ?? WINDOWS_DRIVE_LIST_TTL_MS;
  const now = options.now ?? Date.now;

  /** Probes still running, by root: never started twice. */
  const running = new Map<string, Promise<boolean>>();
  /** Each root's last settled answer, for a listing that cannot wait for it. */
  const known = new Map<string, boolean>();
  let cached: { readonly at: number; readonly drives: ReadonlyArray<string> } | null = null;
  let listing: Promise<ReadonlyArray<string>> | null = null;

  const probeRoot = (root: string): Promise<boolean> => {
    const existing = running.get(root);
    if (existing) return existing;
    const started = probe(root)
      .catch(() => false)
      .then((present) => {
        known.set(root, present);
        running.delete(root);
        return present;
      });
    running.set(root, started);
    return started;
  };

  const answerWithin = (root: string): Promise<boolean> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(known.get(root) ?? false), timeoutMs);
      timer.unref();
      void probeRoot(root).then((present) => {
        clearTimeout(timer);
        resolve(present);
      });
    });

  const list = async (): Promise<ReadonlyArray<string>> => {
    const roots = Array.from(DRIVE_LETTERS, (letter) => `${letter}:\\`);
    const present = await Promise.all(roots.map(answerWithin));
    return roots.filter((_, index) => present[index]);
  };

  return () => {
    if (cached !== null && now() - cached.at < ttlMs) return Promise.resolve(cached.drives);
    if (listing !== null) return listing;
    listing = list()
      .catch(() => [] as ReadonlyArray<string>)
      .then((drives) => {
        cached = { at: now(), drives };
        listing = null;
        return drives;
      });
    return listing;
  };
}

let sharedLister: WindowsDriveLister | null = null;

/** The process's own lister, so every caller shares its probes and cache. */
export function listWindowsDrives(): Promise<ReadonlyArray<string>> {
  sharedLister ??= makeWindowsDriveLister();
  return sharedLister();
}
