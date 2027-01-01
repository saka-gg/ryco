/**
 * How busy the machine's GPU is, where the system tells for next to nothing: macOS's IO registry,
 * the kernel's own figure for AMD cards on Linux, and `nvidia-smi` there for NVIDIA cards. The
 * busiest GPU counts. Null without a GPU, a driver or a way to ask; Windows is not read.
 *
 * @module gpuLoad
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

const READ_TIMEOUT_MS = 2_000;
const DRM_DIRECTORY = "/sys/class/drm";
const NVIDIA_VENDOR = "0x10de";

const run = (command: string, args: ReadonlyArray<string>): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: READ_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : String(stdout)),
    );
  });

const readText = (path: string): Promise<string | null> =>
  readFile(path, "utf8").then(
    (text) => text.trim(),
    () => null,
  );

/** The highest of the shares found, or null when there is none. */
export function busiestShare(texts: ReadonlyArray<string | null | undefined>): number | null {
  let busiest: number | null = null;
  for (const text of texts) {
    const share = Number.parseInt(text ?? "", 10);
    if (Number.isFinite(share) && share >= 0 && share <= 100) {
      busiest = Math.max(busiest ?? 0, share);
    }
  }
  return busiest;
}

/** The shares in `ioreg`'s listing of the Mac's GPUs. */
export function parseMacGpuLoad(listing: string): number | null {
  return busiestShare(
    [...listing.matchAll(/"Device Utilization %"\s*=\s*(\d+)/gu)].map((match) => match[1]),
  );
}

async function readLinuxGpuLoad(): Promise<number | null> {
  const entries = await readdir(DRM_DIRECTORY).catch(() => []);
  const cards = await Promise.all(
    entries
      .filter((entry) => /^card\d+$/u.test(entry))
      .map(async (entry) => {
        const device = `${DRM_DIRECTORY}/${entry}/device`;
        // Asking a card that sleeps could wake it.
        const asleep = (await readText(`${device}/power/runtime_status`)) === "suspended";
        const nvidia = (await readText(`${device}/vendor`)) === NVIDIA_VENDOR;
        const share = asleep || nvidia ? null : await readText(`${device}/gpu_busy_percent`);
        return { asleep, nvidia, share };
      }),
  );
  const shares = cards.map((card) => card.share);
  const nvidia = cards.filter((card) => card.nvidia);
  // It asks every NVIDIA card at once.
  if (nvidia.length > 0 && !nvidia.some((card) => card.asleep)) {
    const listing = await run("nvidia-smi", [
      "--query-gpu=utilization.gpu",
      "--format=csv,noheader,nounits",
    ]);
    shares.push(...(listing?.split("\n") ?? []));
  }
  return busiestShare(shares);
}

/** The busiest GPU's share, 0-100, or null where it cannot be read. */
export async function readGpuLoad(): Promise<number | null> {
  if (process.platform === "darwin") {
    const listing = await run("/usr/sbin/ioreg", [
      "-r",
      "-d",
      "1",
      "-w",
      "0",
      "-c",
      "IOAccelerator",
    ]);
    return listing === null ? null : parseMacGpuLoad(listing);
  }
  return process.platform === "linux" ? readLinuxGpuLoad() : null;
}
