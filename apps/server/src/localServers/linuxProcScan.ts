/**
 * Linux without `lsof` or `ps` (minimal and container images): the same listeners and process
 * table read from `/proc` (docs/thread-servers.md). `localServerScan` uses this only when the tool
 * is missing, so a node keeps one source per kind of read and start times stay comparable.
 *
 * - Listeners: `/proc/net/tcp` and `/proc/net/tcp6` rows in state LISTEN (`0A`) on a loopback or
 *   wildcard address, joined to their processes by socket inode through `/proc/<pid>/fd`. Like
 *   `lsof` run as this user, other users' processes are not seen. The fd walk runs only while a
 *   local listener exists.
 * - The process table: `/proc/<pid>/stat`, with start times in whole seconds from the boot time
 *   (`btime`) and the kernel's fixed USER_HZ of 100, as `ps -o lstart` computes them.
 *
 * @module linuxProcScan
 */
import { endianness } from "node:os";
import { open, readdir, readlink } from "node:fs/promises";

import { sanitizeUntrustedLine } from "@ryco/shared/untrustedText";

import type { LocalListener, ProcessRow, ProcessTable } from "./localServerScan.ts";

/** `/proc/<pid>/stat` counts start times in clock ticks of USER_HZ, 100 on every Linux ABI Ryco runs on. */
export const LINUX_USER_HZ = 100;
/** `/proc/net/tcp*` of a busy machine stays far below this; more fails the read. */
const NET_TCP_MAX_BYTES = 8 * 1024 * 1024;
const SMALL_FILE_MAX_BYTES = 64 * 1024;
const PROC_CONCURRENCY = 16;
const PROCESS_NAME_MAX_CHARS = 128;
const TCP_LISTEN = "0A";

/** What the readers touch; tests replace it. */
export interface ProcFs {
  readonly readFile: (path: string, maxBytes: number) => Promise<string>;
  readonly readdir: (path: string) => Promise<ReadonlyArray<string>>;
  readonly readlink: (path: string) => Promise<string>;
}

export interface ProcSocket {
  readonly host: string;
  readonly port: number;
  readonly inode: string;
}

/** An IPv4 address as `/proc/net/tcp` prints it: the 32-bit word in the host's byte order. */
function ipv4FromProcHex(hex: string, littleEndian: boolean): string | null {
  if (!/^[0-9A-F]{8}$/iu.test(hex)) return null;
  const bytes = [0, 2, 4, 6].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return (littleEndian ? bytes.toReversed() : bytes).join(".");
}

/**
 * An address from `/proc/net/tcp` (8 hex digits) or `/proc/net/tcp6` (four such words), named the
 * way `lsof -nP` names it: `*` for every interface, `127.x.x.x`, `[::1]`. Other addresses keep a
 * form the caller drops as not local.
 */
export function procAddressHost(hex: string, littleEndian: boolean): string | null {
  if (hex.length === 8) {
    const address = ipv4FromProcHex(hex, littleEndian);
    return address === "0.0.0.0" ? "*" : address;
  }
  if (!/^[0-9A-F]{32}$/iu.test(hex)) return null;
  const words = [0, 8, 16, 24].map((at) => ipv4FromProcHex(hex.slice(at, at + 8), littleEndian)!);
  if (words.every((word) => word === "0.0.0.0")) return "*";
  if (words.slice(0, 3).every((word) => word === "0.0.0.0") && words[3] === "0.0.0.1") {
    return "[::1]";
  }
  // An IPv4-mapped address (`::ffff:a.b.c.d`) is that IPv4 address.
  if (words[0] === "0.0.0.0" && words[1] === "0.0.0.0" && words[2] === "0.0.255.255") {
    return words[3]!;
  }
  return `[${hex.toLowerCase()}]`;
}

/** `/proc/net/tcp` or `tcp6`: one entry per socket in state LISTEN, with its inode. */
export function parseProcNetTcp(
  content: string,
  littleEndian: boolean = endianness() === "LE",
): ReadonlyArray<ProcSocket> {
  const sockets: ProcSocket[] = [];
  for (const line of content.split("\n").slice(1)) {
    // sl local_address rem_address st tx:rx tr:when retrnsmt uid timeout inode ...
    const fields = line.trim().split(/\s+/u);
    if (fields.length < 10 || fields[3] !== TCP_LISTEN) continue;
    const [addressHex, portHex] = (fields[1] ?? "").split(":");
    const host = procAddressHost(addressHex ?? "", littleEndian);
    const port = Number.parseInt(portHex ?? "", 16);
    const inode = fields[9] ?? "";
    if (host === null || !Number.isInteger(port) || port <= 0 || port > 65_535) continue;
    if (!/^\d+$/u.test(inode) || inode === "0") continue;
    sockets.push({ host, port, inode });
  }
  return sockets;
}

/**
 * One process's row from `/proc/<pid>/stat` and the boot time in seconds. The name in parentheses
 * may hold any character, so the fields are read after its last `)`.
 */
export function parseProcStat(content: string, bootTimeSeconds: number): ProcessRow | null {
  const open = content.indexOf("(");
  const close = content.lastIndexOf(")");
  if (open <= 0 || close < open) return null;
  const pid = Number(content.slice(0, open).trim());
  // After the name: state ppid pgrp session tty_nr tpgid flags ... starttime (field 22).
  const fields = content
    .slice(close + 1)
    .trim()
    .split(/\s+/u);
  const state = fields[0] ?? "";
  const ppid = Number(fields[1]);
  const pgid = Number(fields[2]);
  const session = Number(fields[3]);
  const ttyNr = Number(fields[4]);
  const startTicks = Number(fields[19]);
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    !Number.isSafeInteger(ppid) ||
    !Number.isSafeInteger(pgid) ||
    !Number.isSafeInteger(session) ||
    !Number.isSafeInteger(ttyNr) ||
    !Number.isSafeInteger(startTicks) ||
    startTicks < 0 ||
    !/^[A-Za-z]$/u.test(state)
  ) {
    return null;
  }
  return {
    pid,
    ppid,
    pgid,
    // `ps` marks a session leader with `s`; the stop guard reads only that flag.
    stat: pid === session ? `${state}s` : state,
    hasTty: ttyNr !== 0,
    startTimeMs: (bootTimeSeconds + Math.floor(startTicks / LINUX_USER_HZ)) * 1000,
  };
}

/** The `btime` line of `/proc/stat`: when the machine booted, in seconds. */
export function parseBootTimeSeconds(content: string): number | null {
  const match = /^btime\s+(\d+)\s*$/mu.exec(content);
  const value = Number(match?.[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

const SOCKET_LINK = /^socket:\[(\d+)\]$/u;

async function boundedEach<T>(
  items: ReadonlyArray<T>,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PROC_CONCURRENCY, items.length) }, async () => {
      while (next < items.length) await run(items[next++]!);
    }),
  );
}

/** The socket inodes a process holds; none when its descriptors cannot be read. */
async function heldSocketInodes(fs: ProcFs, pid: string): Promise<ReadonlySet<string>> {
  const inodes = new Set<string>();
  const descriptors = await fs.readdir(`/proc/${pid}/fd`).catch(() => []);
  for (const descriptor of descriptors) {
    const target = await fs.readlink(`/proc/${pid}/fd/${descriptor}`).catch(() => null);
    const inode = target === null ? undefined : SOCKET_LINK.exec(target)?.[1];
    if (inode !== undefined) inodes.add(inode);
  }
  return inodes;
}

const processIds = async (fs: ProcFs) =>
  (await fs.readdir("/proc")).filter((name) => /^\d+$/u.test(name)).map(Number);

/**
 * Listening TCP sockets on the addresses `keep` accepts (loopback and wildcard), with the
 * processes that hold them, except this server's own. Fails when `/proc/net/tcp` cannot be read
 * (the caller keeps what it last knew); a process whose descriptors cannot be read (another
 * user's, one that exited) is skipped, as `lsof` skips it.
 */
export async function readProcListeners(
  keep: (host: string) => boolean,
  fs: ProcFs = systemProcFs,
  littleEndian: boolean = endianness() === "LE",
): Promise<ReadonlyArray<LocalListener>> {
  const tables = await Promise.all(
    ["/proc/net/tcp", "/proc/net/tcp6"].map((path) =>
      fs.readFile(path, NET_TCP_MAX_BYTES).catch((cause: unknown) => {
        // A kernel without IPv6 has no tcp6; anything else fails the read.
        if (path.endsWith("6") && (cause as NodeJS.ErrnoException | null)?.code === "ENOENT") {
          return "";
        }
        throw cause;
      }),
    ),
  );
  const sockets = tables
    .flatMap((content) => parseProcNetTcp(content, littleEndian))
    .filter((socket) => keep(socket.host));
  const byInode = new Map<string, ProcSocket[]>();
  for (const socket of sockets) {
    const each = byInode.get(socket.inode) ?? [];
    each.push(socket);
    byInode.set(socket.inode, each);
  }
  if (byInode.size === 0) return [];
  // This server's own ports are never a thread's and always listen: without other listeners the
  // walk over every process is skipped.
  for (const inode of await heldSocketInodes(fs, "self")) byInode.delete(inode);
  if (byInode.size === 0) return [];
  const rows = new Map<string, LocalListener>();
  await boundedEach(await processIds(fs), async (pid) => {
    const held = [...(await heldSocketInodes(fs, String(pid)))].flatMap(
      (inode) => byInode.get(inode) ?? [],
    );
    if (held.length === 0) return;
    const comm = await fs.readFile(`/proc/${pid}/comm`, SMALL_FILE_MAX_BYTES).catch(() => "");
    const processName = sanitizeUntrustedLine(comm.trim(), PROCESS_NAME_MAX_CHARS) || null;
    for (const socket of held) {
      rows.set(`${pid}\u0000${socket.host}\u0000${socket.port}`, {
        pid,
        processName,
        host: socket.host,
        port: socket.port,
      });
    }
  });
  return [...rows.values()].toSorted((a, b) => a.pid - b.pid || a.port - b.port);
}

/** Every process's row from `/proc`. Fails when the boot time or the process list cannot be read. */
export async function readProcProcessTable(fs: ProcFs = systemProcFs): Promise<ProcessTable> {
  const bootTime = parseBootTimeSeconds(await fs.readFile("/proc/stat", SMALL_FILE_MAX_BYTES * 16));
  if (bootTime === null) throw new Error("/proc/stat has no boot time");
  const rows = new Map<number, ProcessRow>();
  await boundedEach(await processIds(fs), async (pid) => {
    // A process that exits between the listing and the read is simply not in the table.
    const content = await fs.readFile(`/proc/${pid}/stat`, SMALL_FILE_MAX_BYTES).catch(() => null);
    const row = content === null ? null : parseProcStat(content, bootTime);
    if (row !== null && row.pid === pid) rows.set(pid, row);
  });
  return rows;
}

/** At most `maxBytes` of a file whose size `stat` does not report (`/proc` files). */
export async function readBoundedFile(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    while (length < maxBytes) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes - length));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, length);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      length += bytesRead;
    }
    return Buffer.concat(chunks, length).toString("utf8");
  } finally {
    await handle.close();
  }
}

const systemProcFs: ProcFs = {
  readFile: async (path, maxBytes) => {
    const content = await readBoundedFile(path, maxBytes + 1);
    // A table cut short could hide a process sharing a port: fail rather than read partly.
    if (Buffer.byteLength(content) > maxBytes) throw new Error(`${path} exceeds its limit`);
    return content;
  },
  readdir: (path) => readdir(path),
  readlink: (path) => readlink(path),
};
