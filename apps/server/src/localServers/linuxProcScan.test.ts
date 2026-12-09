import { spawn } from "node:child_process";
import { createServer } from "node:net";

import { describe, expect, it } from "vite-plus/test";

import {
  type ProcFs,
  parseBootTimeSeconds,
  parseProcNetTcp,
  parseProcStat,
  procAddressHost,
  readProcListeners,
  readProcProcessTable,
} from "./linuxProcScan.ts";
import {
  type CommandOutput,
  isLocalListenHost,
  parseProcessTable,
  readLocalListeners,
  readProcessTable,
  runSystemCommand,
  type SystemReaders,
  stoppableProcessGroup,
} from "./localServerScan.ts";

const HEADER =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";

/** A `/proc/net/tcp*` row: address and port in hex, state, inode. */
const row = (local: string, state: string, inode: string) =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;

describe("procAddressHost", () => {
  it("names addresses as lsof does, in either byte order", () => {
    expect(procAddressHost("0100007F", true)).toBe("127.0.0.1");
    expect(procAddressHost("7F000001", false)).toBe("127.0.0.1");
    expect(procAddressHost("00000000", true)).toBe("*");
    expect(procAddressHost("1401A8C0", true)).toBe("192.168.1.20");
    expect(procAddressHost("00000000000000000000000000000000", true)).toBe("*");
    expect(procAddressHost("00000000000000000000000001000000", true)).toBe("[::1]");
    expect(procAddressHost("00000000000000000000000000000001", false)).toBe("[::1]");
    // ::ffff:127.0.0.1, an IPv4-mapped loopback address.
    expect(procAddressHost("0000000000000000FFFF00000100007F", true)).toBe("127.0.0.1");
    // Not a mapped address in this byte order: kept as IPv6, which is never local.
    expect(isLocalListenHost(procAddressHost("000000000000FFFF7F00000100000000", false)!)).toBe(
      false,
    );
    expect(procAddressHost("nothex!!", true)).toBeNull();
  });

  it("keeps other IPv6 addresses in a form that is never local", () => {
    const host = procAddressHost("B80D01200000000000000000010000FE", true);
    expect(host).not.toBeNull();
    expect(isLocalListenHost(host!)).toBe(false);
  });
});

describe("parseProcNetTcp", () => {
  it("keeps only listening sockets, with their port and inode", () => {
    const content = [
      HEADER,
      row("0100007F:1435", "0A", "41001"),
      row("00000000:1F40", "0A", "41002"),
      // Established and time-wait sockets are not listeners.
      row("0100007F:9C40", "01", "41003"),
      row("0100007F:9C41", "06", "0"),
      // A listener whose inode is unknown cannot be joined to a process.
      row("0100007F:1436", "0A", "0"),
      "garbage",
      "",
    ].join("\n");
    expect(parseProcNetTcp(content, true)).toEqual([
      { host: "127.0.0.1", port: 5173, inode: "41001" },
      { host: "*", port: 8000, inode: "41002" },
    ]);
  });
});

describe("parseProcStat", () => {
  const stat = (name: string, rest: string) => `4100 (${name}) ${rest}`;
  // state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt cmajflt utime stime cutime
  // cstime priority nice num_threads itrealvalue starttime ...
  const fields = (ppid: number, pgrp: number, session: number, tty: number, start: number) =>
    `S ${ppid} ${pgrp} ${session} ${tty} -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 ${start} 0 0`;

  it("reads parent, group, session leader, terminal and start time as ps reports them", () => {
    expect(
      parseProcStat(stat("node", fields(3000, 4100, 4100, 0, 123_456)), 1_700_000_000),
    ).toEqual({
      pid: 4100,
      ppid: 3000,
      pgid: 4100,
      stat: "Ss",
      hasTty: false,
      // Whole seconds: 1234.56 s after boot.
      startTimeMs: (1_700_000_000 + 1_234) * 1000,
    });
    expect(parseProcStat(stat("zsh", fields(500, 4100, 3999, 34_817, 99)), 1_700_000_000)).toEqual({
      pid: 4100,
      ppid: 500,
      pgid: 4100,
      stat: "S",
      hasTty: true,
      startTimeMs: 1_700_000_000 * 1000,
    });
  });

  it("reads the fields after the last parenthesis, whatever the name holds", () => {
    const parsed = parseProcStat(
      stat("evil) S 1 1 1 0 (x", fields(3000, 4100, 4100, 0, 500)),
      1_700_000_000,
    );
    expect(parsed).toMatchObject({ pid: 4100, ppid: 3000, pgid: 4100 });
  });

  it("rejects a malformed row", () => {
    expect(parseProcStat("4100 node S 1 1", 1)).toBeNull();
    expect(parseProcStat(stat("node", "S 1 x 1 0"), 1)).toBeNull();
  });

  it("reads the boot time from /proc/stat", () => {
    expect(parseBootTimeSeconds("cpu  1 2 3\nbtime 1700000000\nprocesses 5\n")).toBe(1_700_000_000);
    expect(parseBootTimeSeconds("cpu 1 2 3\n")).toBeNull();
  });
});

/** A `/proc` from a map of files, directories and links; anything else is ENOENT. */
function fakeProc(entries: {
  readonly files: Record<string, string>;
  readonly dirs: Record<string, ReadonlyArray<string>>;
  readonly links: Record<string, string>;
}): ProcFs & { readonly reads: string[] } {
  const reads: string[] = [];
  const missing = (path: string) =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" as const });
  return {
    reads,
    readFile: async (path) => {
      reads.push(path);
      const content = entries.files[path];
      if (content === undefined) throw missing(path);
      return content;
    },
    readdir: async (path) => {
      reads.push(path);
      const content = entries.dirs[path];
      if (content === undefined) throw missing(path);
      return content;
    },
    readlink: async (path) => {
      const target = entries.links[path];
      if (target === undefined) throw missing(path);
      return target;
    },
  };
}

describe("readProcListeners", () => {
  it("joins listening sockets to every process that holds them, skipping unreadable ones", async () => {
    const proc = fakeProc({
      files: {
        "/proc/net/tcp": [
          HEADER,
          row("0100007F:1435", "0A", "41001"),
          row("00000000:1F40", "0A", "41002"),
          row("1401A8C0:0BB8", "0A", "41003"),
        ].join("\n"),
        "/proc/net/tcp6": [
          HEADER,
          row("00000000000000000000000001000000:1435", "0A", "41004"),
        ].join("\n"),
        "/proc/4100/comm": "node\n",
        "/proc/4101/comm": "node\n",
        "/proc/4200/comm": "python3\n",
      },
      dirs: {
        "/proc": ["1", "4100", "4101", "4200", "4300", "self", "net"],
        "/proc/4100/fd": ["0", "21", "22"],
        // A forked worker shares the parent's socket.
        "/proc/4101/fd": ["21"],
        "/proc/4200/fd": ["3", "4"],
        // 4300 belongs to another user: its descriptors cannot be read.
      },
      links: {
        "/proc/4100/fd/0": "/dev/null",
        "/proc/4100/fd/21": "socket:[41001]",
        "/proc/4100/fd/22": "socket:[41004]",
        "/proc/4101/fd/21": "socket:[41001]",
        "/proc/4200/fd/3": "socket:[41002]",
        // Not a local address: dropped like lsof's other addresses.
        "/proc/4200/fd/4": "socket:[41003]",
      },
    });
    expect(await readProcListeners(isLocalListenHost, proc, true)).toEqual([
      { pid: 4100, processName: "node", host: "127.0.0.1", port: 5173 },
      { pid: 4100, processName: "node", host: "[::1]", port: 5173 },
      { pid: 4101, processName: "node", host: "127.0.0.1", port: 5173 },
      { pid: 4200, processName: "python3", host: "*", port: 8000 },
    ]);
  });

  it("walks no other process while only this server listens", async () => {
    const proc = fakeProc({
      files: {
        "/proc/net/tcp": [HEADER, row("0100007F:0D3D", "0A", "50001")].join("\n"),
        "/proc/net/tcp6": "",
      },
      dirs: { "/proc": ["4100"], "/proc/self/fd": ["30"], "/proc/4100/fd": ["3"] },
      links: { "/proc/self/fd/30": "socket:[50001]", "/proc/4100/fd/3": "socket:[50001]" },
    });
    expect(await readProcListeners(isLocalListenHost, proc, true)).toEqual([]);
    expect(proc.reads).toEqual(["/proc/net/tcp", "/proc/net/tcp6", "/proc/self/fd"]);
  });

  it("walks no descriptors while nothing listens locally", async () => {
    const proc = fakeProc({
      files: { "/proc/net/tcp": [HEADER, row("0100007F:9C40", "01", "41003")].join("\n") },
      dirs: { "/proc": ["4100"], "/proc/4100/fd": ["3"] },
      links: { "/proc/4100/fd/3": "socket:[41003]" },
    });
    expect(await readProcListeners(isLocalListenHost, proc, true)).toEqual([]);
    // tcp6 is missing (no IPv6): read as empty, and /proc itself is never listed.
    expect(proc.reads).toEqual(["/proc/net/tcp", "/proc/net/tcp6"]);
  });

  it("fails when the socket table cannot be read, so the caller keeps its last list", async () => {
    const proc = fakeProc({ files: {}, dirs: {}, links: {} });
    await expect(readProcListeners(isLocalListenHost, proc, true)).rejects.toThrow(/ENOENT/u);
  });
});

describe("readProcProcessTable", () => {
  it("reads every process's row and skips processes that exit meanwhile", async () => {
    const proc = fakeProc({
      files: {
        "/proc/stat": "cpu 1 2 3\nbtime 1700000000\n",
        "/proc/1/stat": "1 (init) S 0 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0",
        "/proc/4100/stat": "4100 (node) S 1 4100 4100 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 500 0 0",
      },
      dirs: { "/proc": ["1", "4100", "4200", "self"] },
      links: {},
    });
    const table = await readProcProcessTable(proc);
    expect([...table.keys()].toSorted((a, b) => a - b)).toEqual([1, 4100]);
    expect(table.get(4100)).toMatchObject({ ppid: 1, pgid: 4100, stat: "Ss" });
  });

  it("fails without a boot time rather than inventing start times", async () => {
    const proc = fakeProc({ files: { "/proc/stat": "cpu 1\n" }, dirs: { "/proc": [] }, links: {} });
    await expect(readProcProcessTable(proc)).rejects.toThrow(/boot time/u);
  });
});

describe("the fallback to /proc", () => {
  const missing = () => Promise.reject(Object.assign(new Error("gone"), { missing: true }));
  const lsofOutput: CommandOutput = { code: 0, stdout: "p4100\ncnode\nn127.0.0.1:5173\n" };
  const fromProc = [{ pid: 4200, processName: "python3", host: "*", port: 8000 }];
  const procTable = new Map([
    [4200, { pid: 4200, ppid: 1, pgid: 4200, stat: "Ss", hasTty: false, startTimeMs: 1 }],
  ]);

  function readers(overrides: Partial<SystemReaders>): SystemReaders & { procCalls: number } {
    const system = {
      platform: "linux" as NodeJS.Platform,
      lsof: async () => lsofOutput,
      ps: async () => ({ code: 0, stdout: "" }),
      procListeners: async () => {
        system.procCalls += 1;
        return fromProc;
      },
      procProcessTable: async () => procTable,
      lsofMissing: false,
      psMissing: false,
      procCalls: 0,
      ...overrides,
    };
    return system;
  }

  it("keeps lsof while it is there", async () => {
    const system = readers({});
    expect(await readLocalListeners(system)).toEqual([
      { pid: 4100, processName: "node", host: "127.0.0.1", port: 5173 },
    ]);
    expect(system.procCalls).toBe(0);
  });

  it("reads /proc for good once Linux has no lsof", async () => {
    let lsofCalls = 0;
    const system = readers({
      lsof: () => {
        lsofCalls += 1;
        return missing();
      },
    });
    expect(await readLocalListeners(system)).toEqual(fromProc);
    expect(await readLocalListeners(system)).toEqual(fromProc);
    expect(lsofCalls).toBe(1);
  });

  it("keeps the last list when lsof fails for another reason, and never reads /proc then", async () => {
    const system = readers({ lsof: () => Promise.reject(new Error("timeout")) });
    expect(await readLocalListeners(system)).toBeNull();
    expect(system.procCalls).toBe(0);
  });

  it("lists none on macOS without lsof, and fails a /proc read that fails", async () => {
    expect(await readLocalListeners(readers({ platform: "darwin", lsof: missing }))).toEqual([]);
    expect(
      await readLocalListeners(
        readers({ lsof: missing, procListeners: () => Promise.reject(new Error("EIO")) }),
      ),
    ).toBeNull();
  });

  it("reads the process table from /proc once Linux has no ps, and only there", async () => {
    const system = readers({ ps: missing });
    expect(await readProcessTable(system)).toBe(procTable);
    expect(system.psMissing).toBe(true);
    await expect(readProcessTable(readers({ platform: "darwin", ps: missing }))).rejects.toThrow(
      /gone/u,
    );
    await expect(
      readProcessTable(readers({ ps: () => Promise.resolve({ code: 1, stdout: "" }) })),
    ).rejects.toThrow(/ps failed/u);
  });
});

// The real machine: only Linux has /proc. CI runs it there.
describe.runIf(process.platform === "linux")("/proc on this machine", () => {
  it("finds a listener in its own job group, with the start time ps reports", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "require('node:net').createServer().listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port) + '\\n'); });",
      ],
      { detached: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    try {
      const port = await new Promise<number>((resolve, reject) => {
        child.stdout!.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
        child.once("error", reject);
      });
      const pid = child.pid!;
      const listeners = await readProcListeners(isLocalListenHost);
      expect(listeners).toContainEqual(expect.objectContaining({ pid, host: "127.0.0.1", port }));
      const table = await readProcProcessTable();
      const row = table.get(pid);
      expect(row).toMatchObject({ pid, ppid: process.pid, pgid: pid });
      expect(stoppableProcessGroup(table, pid, process.pid)).toBeNull();
      // Same identity as `ps -o lstart`, so a stop matches whichever source listed it.
      const ps = await runSystemCommand("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,tty=,lstart="], {
        timeoutMs: 5_000,
        maxBytes: 8 * 1024 * 1024,
      }).catch(() => null);
      if (ps !== null) {
        expect(parseProcessTable(ps.stdout).get(pid)?.startTimeMs).toBe(row?.startTimeMs);
      }
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("leaves out this server's own listeners", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const listeners = await readProcListeners(isLocalListenHost);
      expect(listeners.filter((listener) => listener.port === port)).toEqual([]);
    } finally {
      server.close();
    }
  });
});
