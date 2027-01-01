/** Terminals that run one command (`startCommand`), on real shells in real PTYs. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { TerminalEvent } from "@ryco/contracts";
import { Effect, Exit, Layer, Option, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { TerminalManagerShape } from "../Services/Manager.ts";
import { PtyAdapter } from "../Services/PTY.ts";
import { makeTerminalManagerWithOptions } from "./Manager.ts";
import * as NodePTY from "./NodePTY.ts";

describe.runIf(process.platform !== "win32")("a terminal that runs one command", () => {
  let root: string;
  let scope: Scope.Closeable;
  let manager: TerminalManagerShape;
  const events: Array<TerminalEvent> = [];
  let count = 0;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ryco-terminal-command-")));
    scope = await Effect.runPromise(Scope.make());
    manager = await Effect.runPromise(
      Effect.gen(function* () {
        const ptyAdapter = yield* PtyAdapter;
        return yield* makeTerminalManagerWithOptions({
          logsDir: join(root, "logs"),
          ptyAdapter,
          shellResolver: () => "/bin/bash",
          env: { ...process.env, HOME: root },
          processKillGraceMs: 200,
          historyPersistDebounceMs: 20,
          shellIntegrationDir: join(root, "integration"),
        });
      }).pipe(
        Effect.provide(NodePTY.layer.pipe(Layer.provideMerge(NodeServices.layer))),
        Scope.provide(scope),
      ),
    );
    await Effect.runPromise(
      manager.subscribe((event) => Effect.sync(() => void events.push(event))),
    );
  });
  afterAll(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    rmSync(root, { recursive: true, force: true });
  });

  const start = async (command: string) => {
    const ref = { threadId: "thread-1", terminalId: `command-${(count += 1)}` };
    await Effect.runPromise(manager.startCommand!({ ref, command, cwd: root, worktreePath: null }));
    return ref;
  };
  const exit = (terminalId: string) =>
    vi.waitFor(
      () => {
        const event = events.find((one) => one.type === "exited" && one.terminalId === terminalId);
        if (event?.type !== "exited") throw new Error(`${terminalId} still runs`);
        return event;
      },
      { timeout: 10_000 },
    );
  const open = (ref: { readonly threadId: string; readonly terminalId: string }) =>
    Effect.runPromise(
      manager.open({ ...ref, cwd: root, cols: 90, rows: 20, env: { ANOTHER: "environment" } }),
    );

  it("ends with the command and its exit code", async () => {
    const ref = await start("printf 'one\\ntwo\\n'; exit 7");
    expect(await exit(ref.terminalId)).toMatchObject({ exitCode: 7 });
    const found = Option.getOrThrow(await Effect.runPromise(manager.inspect!(ref)));
    expect(found.snapshot).toMatchObject({ status: "exited", exitCode: 7 });
    expect(found.snapshot.history).toContain("one\r\ntwo");
  });

  it("never runs again: not when it is looked at, running or ended, nor when it is asked for twice", async () => {
    const log = join(root, "runs");
    writeFileSync(log, "");
    const ref = await start(`echo run >> ${log}; cat ${log}; read answer; echo "got $answer"`);
    await vi.waitFor(async () => expect((await open(ref)).history).toContain("run"));
    const again = await Effect.runPromiseExit(
      manager.startCommand!({ ref, command: "echo run", cwd: root, worktreePath: null }),
    );
    expect(Exit.isFailure(again)).toBe(true);
    // A person may answer it in its terminal.
    await Effect.runPromise(manager.write({ ...ref, data: "yes\r" }));
    await exit(ref.terminalId);
    const ended = await open(ref);
    expect(ended.status).toBe("exited");
    expect(ended.history).toContain("got yes");
    expect(ended.history.match(/^run\r$/gmu)).toHaveLength(1);
  });

  it("stops with Ctrl+C, and without it when the command ignores that", async () => {
    const polite = await start("sleep 60");
    await vi.waitFor(async () => expect((await open(polite)).status).toBe("running"));
    await Effect.runPromise(manager.endCommand!(polite));
    await exit(polite.terminalId);

    const stubborn = await start("trap '' INT; echo ready; while true; do sleep 0.1; done");
    await vi.waitFor(async () => expect((await open(stubborn)).history).toContain("ready"));
    await Effect.runPromise(manager.endCommand!(stubborn));
    await exit(stubborn.terminalId);
  }, 20_000);

  it("leaves other terminals alone, and becomes one when the person restarts it", async () => {
    const shell = { threadId: "thread-1", terminalId: "mine" };
    await open(shell);
    await Effect.runPromise(manager.endCommand!(shell));
    expect((await open(shell)).status).toBe("running");

    const ref = await start("echo done");
    await exit(ref.terminalId);
    const restarted = await Effect.runPromise(
      manager.restart({ ...ref, cwd: root, cols: 90, rows: 20 }),
    );
    expect(restarted.status).toBe("running");
    await Effect.runPromise(manager.endCommand!(ref));
    expect((await open({ ...ref })).status).toBe("running");
  });
});
