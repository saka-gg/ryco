import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { TextDecoder, TextEncoder } from "node:util";
import * as vm from "node:vm";

import { expect, it } from "vite-plus/test";

import type { HostedCore } from "../src/host/native.ts";
import { DIRECT_ONLY } from "./support/fakeHost.ts";

/**
 * The built script in a context as bare as JavaScriptCore's: no `TextEncoder`,
 * `URL`, timers or network but what the core installs for itself.
 */
it("starts in an engine without web globals", { timeout: 60_000 }, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-core-"));
  const file = path.join(directory, "core.js");
  const licenses = path.join(directory, "licenses.json");
  try {
    execFileSync("node", ["scripts/build.ts", "--out", file, "--licenses", licenses], {
      cwd: path.resolve(import.meta.dirname, ".."),
      stdio: "pipe",
    });
    expect(fs.readFileSync(licenses, "utf8")).toContain('"name":"zustand"');
    const sent: Array<{ kind: string; body: unknown }> = [];
    const uncaught: string[] = [];
    const context = vm.createContext({
      __rycoHost: {
        now: () => 0,
        log: () => {},
        reportError: (message: string) => uncaught.push(message),
        setTimer: () => {},
        clearTimer: () => {},
        fillRandom: (target: Uint8Array) => target.fill(7),
        randomUUID: () => "00000000-0000-4000-8000-000000000000",
        utf8Encode: (value: string) => new TextEncoder().encode(value).slice().buffer,
        utf8Decode: (bytes: Uint8Array) => new TextDecoder().decode(bytes),
        domainToAscii: () => null,
        fetchStart: () => {},
        fetchAbort: () => {},
        socketOpen: () => {},
        socketSend: () => {},
        socketClose: () => {},
        callService: () => {},
        cancelService: () => {},
        inflateStart: () => {},
        send: (kind: string, _id: number, body: string) =>
          sent.push({ kind, body: JSON.parse(body) }),
      },
    });
    expect(vm.runInContext("typeof TextEncoder + typeof URL + typeof setTimeout", context)).toBe(
      "undefinedundefinedundefined",
    );
    vm.runInContext(fs.readFileSync(file, "utf8"), context);
    const core = vm.runInContext("__rycoCore", context) as HostedCore;
    core.start(JSON.stringify(DIRECT_ONLY));
    expect(uncaught).toEqual([]);
    expect(sent[0]).toMatchObject({ kind: "ready", body: { protocol: 1 } });
    expect(Object.keys((sent[0]?.body as { contracts: object }).contracts)).toContain("chats");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
