/** A connected app's commands, from its request to what a real shell in a real terminal printed. */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ThreadId } from "@ryco/contracts";
import type { HubAppCommand } from "@ryco/contracts/hub-app-calls";
import { appOfTerminal } from "@ryco/shared/appTerminal";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { makeTerminalManagerWithOptions } from "../terminal/Layers/Manager.ts";
import * as NodePTY from "../terminal/Layers/NodePTY.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";
import { PtyAdapter } from "../terminal/Services/PTY.ts";
import { createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

const SECRET = `ghp_${"a1B2".repeat(9)}`;
const MAY = { access: { morePermissions: ["commands:run"] } };
const CURSOR = { ...MAY, connectionId: `hac_${"c".repeat(22)}`, name: "Cursor" };

describe.runIf(process.platform !== "win32")("an app's commands", () => {
  let root: string;
  let scope: Scope.Closeable;
  let terminals: TerminalManagerShape;
  let node: HubAppsHarness;
  let thread: ThreadId;
  let count = 0;
  const next = () => `command-${(count += 1)}`;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ryco-app-commands-")));
    scope = await Effect.runPromise(Scope.make());
    terminals = await Effect.runPromise(
      Effect.gen(function* () {
        const ptyAdapter = yield* PtyAdapter;
        return yield* makeTerminalManagerWithOptions({
          logsDir: join(root, "logs"),
          ptyAdapter,
          shellResolver: () => "/bin/bash",
          env: { ...process.env, HOME: root },
          processKillGraceMs: 200,
          historyPersistDebounceMs: 20,
        });
      }).pipe(
        Effect.provide(NodePTY.layer.pipe(Layer.provideMerge(NodeServices.layer))),
        Scope.provide(scope),
      ),
    );
    node = await createHubAppsHarness({
      terminals,
      settings: { hubApps: { enabled: true, commands: "run" } },
    });
    await node.addProject("ryco", "Ryco", { repository: false });
    await node.addProject("private", "Private", { repository: false });
    thread = await node.addThread("work", "ryco", { title: "Work" });
  });
  afterAll(async () => {
    await node.dispose();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    rmSync(root, { recursive: true, force: true });
  });

  const run = (command: string, input: object = {}, from: object = MAY) =>
    node.ok<HubAppCommand>(
      "commands.run",
      { requestId: next(), threadId: thread, command, ...input },
      from,
    );
  const read = (requestId: string, input: object = {}, from: object = MAY) =>
    node.ok<HubAppCommand>("commands.read", { requestId, ...input }, from);
  const stop = (requestId: string, from: object = MAY) =>
    node.ok<HubAppCommand>("commands.stop", { requestId }, from);
  const settle = (patch: object) => node.run(node.settings.updateSettings({ hubApps: patch }));
  const appTerminals = async () =>
    (await Effect.runPromise(terminals.listSessions)).filter(
      ({ terminalId }) => appOfTerminal(terminalId) !== null,
    );

  it("runs one in the thread's folder and answers what it printed and how it ended", async () => {
    const done = await run("pwd; echo to-stderr >&2; exit 3");
    expect(done).toMatchObject({
      state: "done",
      exitCode: 3,
      message: "It ended with exit code 3.",
      thread: { threadId: thread, title: "Work" },
      output: { firstLine: 1, lastLine: 2, totalLines: 2, startLost: false },
    });
    expect(done.output!.text).toBe(`${join(node.root, "ryco")}\nto-stderr`);
    // In a terminal of the thread that says whose it is.
    expect((await appTerminals()).map(({ terminalId }) => appOfTerminal(terminalId))).toEqual([
      { number: 1, name: "ChatGPT" },
    ]);
  });

  it("does it once, however often it is asked for, and again only under another id", async () => {
    const log = join(root, "once");
    const requestId = next();
    const input = { requestId, command: `echo ran >> ${log}; echo ok` };
    const answers = await Promise.all([run("", input), run("", input)]);
    answers.push(await run("", input));
    expect(answers.map(({ state, output }) => [state, output?.text])).toEqual(
      Array.from({ length: 3 }, () => ["done", "ok"]),
    );
    expect(readFileSync(log, "utf8")).toBe("ran\n");
    expect(
      await node.refused(
        "commands.run",
        { requestId, threadId: thread, command: "echo other" },
        MAY,
      ),
    ).toEqual(["invalid", expect.stringContaining("requestId")]);
  });

  it("goes on past the wait, can be read in parts, and stopped", async () => {
    const started = await run("seq 1 200; sleep 60", { timeoutSeconds: 1 });
    expect(started).toMatchObject({ state: "running" });
    expect(started).not.toHaveProperty("exitCode");
    const { requestId } = started;
    const part = await read(requestId, { fromLine: 1, maxChars: 500 });
    expect(part.output).toMatchObject({ firstLine: 1, totalLines: 200 });
    expect(part.output!.text.startsWith("1\n2\n3\n")).toBe(true);
    const rest = await read(requestId, { fromLine: part.output!.lastLine + 1, maxChars: 500 });
    expect(rest.output!.firstLine).toBe(part.output!.lastLine + 1);

    const stopped = await stop(requestId);
    expect(stopped).toMatchObject({ state: "done", message: expect.stringContaining("stopped") });
    expect((await stop(requestId)).state).toBe("done");
  });

  it("says that it waits for a password, which only its person can type", async () => {
    const waiting = await run("read -s -p 'Password: ' word; echo; echo got ${#word}", {
      timeoutSeconds: 20,
    });
    expect(waiting).toMatchObject({
      state: "running",
      waitsFor: "password",
      message: expect.stringContaining("Only its person can type it"),
    });
    const terminal = (await appTerminals()).find(({ status }) => status === "running")!;
    await Effect.runPromise(
      terminals.write({ threadId: thread, terminalId: terminal.terminalId, data: "hunter2\r" }),
    );
    const done = await read(waiting.requestId, { timeoutSeconds: 10 });
    expect(done).toMatchObject({ state: "done", exitCode: 0 });
    expect(done.output!.text).toContain("got 7");
    expect(JSON.stringify(done)).not.toContain("hunter2");
  });

  it("hides the secrets Ryco knows, and keeps what was printed when its terminal is closed", async () => {
    const done = await run(`echo "token ${SECRET}"`);
    expect(JSON.stringify(done)).not.toContain(SECRET);
    for (const { terminalId } of await appTerminals()) {
      await Effect.runPromise(terminals.close({ threadId: thread, terminalId }));
    }
    expect((await read(done.requestId)).output).toEqual(done.output);
  });

  it("is lost, not run again, when its person closes it while it runs", async () => {
    const running = await run("sleep 60", { timeoutSeconds: 0 });
    await vi.waitFor(async () => expect((await read(running.requestId)).state).toBe("running"));
    for (const { terminalId } of await appTerminals()) {
      await Effect.runPromise(terminals.close({ threadId: thread, terminalId }));
    }
    expect(await read(running.requestId)).toMatchObject({
      state: "lost",
      message: expect.stringContaining("closed or restarted its terminal"),
    });
  });

  it("gives the next command a terminal of its own right after the person closed some", async () => {
    const closed = [
      await run("sleep 60", { timeoutSeconds: 0 }),
      await run("sleep 60", { timeoutSeconds: 0 }),
    ];
    const live = async () => (await appTerminals()).filter(({ status }) => status === "running");
    await vi.waitFor(async () => expect(await live()).toHaveLength(2));
    const before = (await live()).map(({ terminalId }) => terminalId);
    for (const { terminalId } of await appTerminals()) {
      await Effect.runPromise(terminals.close({ threadId: thread, terminalId }));
    }
    // At once: nobody has looked at the closed ones since.
    expect(await run("echo next", { timeoutSeconds: 10 })).toMatchObject({
      state: "done",
      output: { text: "next" },
    });
    const after = (await appTerminals()).map(({ terminalId }) => terminalId);
    expect(after).toHaveLength(1);
    expect(before).not.toContain(after[0]);
    for (const { requestId } of closed) expect((await read(requestId)).state).toBe("lost");
  });

  it("does not read the person's own shell once they restarted its terminal", async () => {
    const running = await run("sleep 60", { timeoutSeconds: 0 });
    await vi.waitFor(async () => expect((await read(running.requestId)).state).toBe("running"));
    const ref = (await appTerminals()).find(({ status }) => status === "running")!;
    const mine = { threadId: thread, terminalId: ref.terminalId };
    await Effect.runPromise(terminals.restart({ ...mine, cwd: root, cols: 90, rows: 20 }));
    await Effect.runPromise(terminals.write({ ...mine, data: "echo private-$((40 + 2))\r" }));
    await vi.waitFor(async () =>
      expect(JSON.stringify(await Effect.runPromise(terminals.inspect!(mine)))).toContain(
        "private-42",
      ),
    );
    for (const answer of [await read(running.requestId), await stop(running.requestId)]) {
      expect(answer).toMatchObject({
        state: "lost",
        message: expect.stringContaining("closed or restarted its terminal"),
      });
      expect(JSON.stringify(answer)).not.toContain("private-42");
    }
    // Stopping the command did not stop the person's shell, and its end is not the command's.
    await Effect.runPromise(terminals.write({ ...mine, data: "exit\r" }));
    await vi.waitFor(async () =>
      expect(
        (await appTerminals()).find(({ terminalId }) => terminalId === ref.terminalId)?.status,
      ).toBe("exited"),
    );
    expect((await read(running.requestId)).state).toBe("lost");
    expect(JSON.stringify(await read(running.requestId))).not.toContain("private-42");
  });

  it("shows nothing it printed to an app that could not run it any more", async () => {
    const requestId = next();
    const command = "echo printed";
    expect((await run(command, { requestId })).output!.text).toBe("printed");
    const elsewhere = { access: { ...MAY.access, projectIds: ["private"] } };
    for (const from of [{}, elsewhere]) {
      for (const answer of [
        await read(requestId, {}, from),
        await stop(requestId, from),
        await run(command, { requestId }, from),
      ]) {
        expect(answer).toMatchObject({ state: "done", thread: null });
        expect(answer).not.toHaveProperty("output");
      }
    }
    expect((await read(requestId)).output!.text).toBe("printed");
  });

  it("takes only so many at once, and leaves few ended terminals behind", async () => {
    const both = [
      await run("sleep 60", { timeoutSeconds: 0 }),
      await run("sleep 60", { timeoutSeconds: 0 }),
    ];
    await vi.waitFor(async () =>
      expect((await appTerminals()).filter(({ status }) => status === "running")).toHaveLength(2),
    );
    expect(await run("echo third")).toMatchObject({
      state: "failed",
      message: expect.stringContaining("already runs 2 commands"),
    });
    // Another app has room of its own.
    expect(await run("echo fine", {}, CURSOR)).toMatchObject({ state: "done" });
    for (const { requestId } of both) await stop(requestId);
    for (let index = 0; index < 5; index += 1) await run("true");
    const mine = (await appTerminals()).filter(
      ({ terminalId }) => appOfTerminal(terminalId)?.name === "ChatGPT",
    );
    expect(mine.length).toBeLessThanOrEqual(4);
  });

  it("is refused without the permission, on a device that says no, and in a hidden thread", async () => {
    const input = () => ({ requestId: next(), threadId: thread, command: "echo no" });
    for (const from of [
      {},
      { access: { morePermissions: ["queue:write"] } },
      { access: { role: "viewer" as const, morePermissions: ["commands:run"] } },
      { access: { permissions: ["threads:read"] as const, morePermissions: ["commands:run"] } },
    ]) {
      expect((await node.refused("commands.run", input(), from))[0]).toBe("refused");
    }
    await settle({ commands: "off" });
    expect(await node.refused("commands.run", input(), MAY)).toEqual([
      "refused",
      expect.stringContaining("Settings → Connected apps → Commands"),
    ]);
    await settle({ commands: "run" });
    const hidden = await node.addThread("elsewhere", "private");
    expect(
      await node.refused(
        "commands.run",
        { ...input(), threadId: hidden },
        { access: { projectIds: ["ryco"], morePermissions: ["commands:run"] } },
      ),
    ).toEqual(["not-found", expect.any(String)]);
    // Nobody reads or stops another app's.
    const mine = await run("echo mine");
    for (const operation of ["commands.read", "commands.stop"]) {
      expect((await node.refused(operation, { requestId: mine.requestId }, CURSOR))[0]).toBe(
        "not-found",
      );
    }
  });

  it("refuses a command that would not show as it is", async () => {
    for (const command of [
      "echo \u202Ehidden",
      "echo a\u0007",
      "ls\r rm",
      "echo a\u200Bb",
      "echo \u3164",
      "echo a\uFE0F",
      "echo \u2800",
      "echo\u00A0a",
      "a\u2028b",
      "  ",
    ]) {
      expect(
        (
          await node.refused("commands.run", { requestId: next(), threadId: thread, command }, MAY)
        )[0],
      ).toBe("invalid");
    }
    expect(await run("echo one\n\techo zwei ü 字")).toMatchObject({
      state: "done",
      output: { text: "one\nzwei ü 字" },
    });
  });

  it("waits for its person where the app or the device asks first, and shows them the command", async () => {
    const approve = async (requestId: string) => {
      const asked = (await node.run(node.proposals.getQueue({}))).active.find(
        (proposal) => proposal.requestId === requestId,
      )!;
      expect(asked.plan).toMatchObject({
        kind: "runCommand",
        command: "echo approved",
        cwd: join(node.root, "ryco"),
      });
      await node.run(
        node.proposals.accept({
          proposalId: asked.proposalId,
          decidedAt: new Date().toISOString(),
        }),
      );
    };
    const cases = [
      { from: { access: { ...MAY.access, approvals: "device" as const } }, commands: "run" },
      { from: { access: { ...MAY.access, maxRuntimeMode: "auto" as const } }, commands: "run" },
      { from: MAY, commands: "ask" },
    ];
    for (const { from, commands } of cases) {
      await settle({ commands });
      const asked = await run("echo approved", {}, from);
      expect(asked).toMatchObject({ state: "waiting" });
      expect(asked).not.toHaveProperty("output");
      await approve(asked.requestId);
      expect(await read(asked.requestId, { timeoutSeconds: 20 }, from)).toMatchObject({
        state: "done",
        output: { text: "approved" },
      });
    }
    await settle({ commands: "run" });
  });

  it("does not run what was approved once commands are off", async () => {
    await settle({ commands: "ask" });
    const asked = await run("echo late");
    await settle({ commands: "off" });
    const { proposalId } = (await node.run(node.proposals.getQueue({}))).active.find(
      (proposal) => proposal.requestId === asked.requestId,
    )!;
    await node.run(node.proposals.accept({ proposalId, decidedAt: new Date().toISOString() }));
    expect(await read(asked.requestId, { timeoutSeconds: 20 })).toMatchObject({ state: "failed" });
    await settle({ commands: "run" });
  });

  it("stops what runs when the device says no", async () => {
    const running = await run("sleep 60", { timeoutSeconds: 0 });
    await vi.waitFor(async () => expect((await read(running.requestId)).state).toBe("running"));
    await settle({ commands: "off" });
    expect(await read(running.requestId, { timeoutSeconds: 20 })).toMatchObject({
      state: "done",
      message: expect.stringContaining("may no longer run commands"),
    });
    await settle({ commands: "run" });

    // The same when its thread is no longer among the app's projects.
    const left = await run("sleep 60", { timeoutSeconds: 0 });
    await vi.waitFor(async () => expect((await read(left.requestId)).state).toBe("running"));
    const elsewhere = { access: { ...MAY.access, projectIds: ["private"] } };
    expect(await read(left.requestId, { timeoutSeconds: 20 }, elsewhere)).toMatchObject({
      state: "done",
      message: expect.stringContaining("may no longer run commands"),
    });
  }, 30_000);
});
