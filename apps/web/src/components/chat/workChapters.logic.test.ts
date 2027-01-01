import { describe, expect, it } from "vite-plus/test";

import { type WorkLogEntry } from "../../session-logic";
import {
  classifyChapterStep,
  deriveChapterStepDisplay,
  deriveTurnResultChips,
  layoutChapterSteps,
  summarizeCalls,
} from "./workChapters.logic";

function entry(overrides: Partial<WorkLogEntry> = {}): WorkLogEntry {
  return {
    id: "entry",
    createdAt: "2026-01-01T00:00:00Z",
    label: "Tool",
    tone: "tool",
    ...overrides,
  };
}

const running = { completed: false } as const;
const done = { completed: true } as const;

describe("deriveChapterStepDisplay", () => {
  it("rolls a command's verb from present to past tense", () => {
    const live = deriveChapterStepDisplay(
      entry({
        ...running,
        command: "bun run test relay",
        itemType: "command_execution",
        startedAt: "2026-01-01T00:00:00Z",
      }),
      undefined,
    );
    expect(live).toMatchObject({ kind: "run", verb: "Running", meta: null });

    const settled = deriveChapterStepDisplay(
      entry({
        ...done,
        command: "bun run test relay",
        itemType: "command_execution",
        startedAt: "2026-01-01T00:00:00Z",
        lastActivityAt: "2026-01-01T00:00:06Z",
      }),
      undefined,
    );
    expect(settled).toMatchObject({ verb: "Ran", status: "completed", meta: null });
  });

  it("labels a device tool call by its action instead of the generic tool title", () => {
    const tap = {
      itemType: "mcp_tool_call",
      toolTitle: "MCP tool call",
      detail: 'mcp__ryco_device__device: {"action":"tap","ref":"@e5"}',
      deviceTool: { name: "mcp__ryco_device__device", input: { action: "tap", ref: "@e5" } },
    } as const;
    expect(deriveChapterStepDisplay(entry({ ...running, ...tap }), undefined)).toMatchObject({
      kind: "tool",
      status: "running",
      verb: "Tapping",
      target: "@e5",
    });
    expect(deriveChapterStepDisplay(entry({ ...done, ...tap }), undefined)).toMatchObject({
      verb: "Tapped",
      target: "@e5",
    });
    expect(
      deriveChapterStepDisplay(entry({ ...done, ...tap, tone: "error" }), undefined),
    ).toMatchObject({ status: "failed", verb: "Tap", target: "@e5" });
  });

  it("labels a command from its normalized form, not the shell wrapper", () => {
    const display = deriveChapterStepDisplay(
      entry({
        ...done,
        itemType: "command_execution",
        command: "sed -n '1,40p' src/relay/client.ts",
        rawCommand: `/bin/zsh -lc "sed -n '1,40p' src/relay/client.ts"`,
      }),
      undefined,
    );
    expect(display).toMatchObject({ kind: "read", verb: "Read" });
    expect(display.target).not.toContain("/bin/zsh");
  });

  it("reports a failed command by its exit code", () => {
    const display = deriveChapterStepDisplay(
      entry({ ...done, command: "bun lint", itemType: "command_execution", exitCode: 2 }),
      undefined,
    );
    expect(display.status).toBe("failed");
    expect(display.meta).toEqual({ type: "failed", exitCode: 2 });
  });

  it("shows an edit's workspace-relative path and diff", () => {
    const display = deriveChapterStepDisplay(
      entry({
        ...done,
        itemType: "file_change",
        changedFiles: ["/repo/packages/relay/client.ts"],
        changedFileStats: [{ path: "/repo/packages/relay/client.ts", additions: 11, deletions: 2 }],
      }),
      "/repo",
    );
    expect(display).toMatchObject({ kind: "edit", verb: "Edited", target: "relay/client.ts" });
    expect(display.meta).toEqual({ type: "diff", additions: 11, deletions: 2 });
  });

  it("recognises provider read tools by name", () => {
    const display = deriveChapterStepDisplay(
      entry({ ...done, toolTitle: "Read", detail: '{"file_path":"/repo/src/app.ts"}' }),
      "/repo",
    );
    expect(display).toMatchObject({ kind: "read", verb: "Read", target: "app.ts" });
  });

  it("labels reasoning with its headline, live tail and duration", () => {
    const live = deriveChapterStepDisplay(
      entry({
        ...running,
        tone: "thinking",
        itemType: "reasoning",
        output: "checking whether the counter resets after a handshake",
        startedAt: "2026-01-01T00:00:00Z",
      }),
      undefined,
    );
    expect(live).toMatchObject({
      kind: "think",
      verb: "Thinking",
      target: "checking whether the counter resets after a handshake",
    });

    const settled = deriveChapterStepDisplay(
      entry({
        ...done,
        tone: "thinking",
        itemType: "reasoning",
        detail: "Tracing reconnects",
        output: "full text",
        startedAt: "2026-01-01T00:00:00Z",
        lastActivityAt: "2026-01-01T00:00:06.400Z",
      }),
      undefined,
    );
    expect(settled).toMatchObject({ verb: "Thought for 6.4s", target: "Tracing reconnects" });
  });
});

const command = (id: string, overrides: Partial<WorkLogEntry> = {}) =>
  entry({ id, itemType: "command_execution", command: "bun lint", ...done, ...overrides });
const read = (id: string, path: string) =>
  entry({ id, toolTitle: "Read", detail: `{"file_path":"${path}"}`, ...done });
const search = (id: string) =>
  entry({
    id,
    itemType: "command_execution",
    command: "rg -n reconnect src",
    ...done,
  });
const edit = (id: string, path: string, additions = 4, deletions = 1) =>
  entry({
    id,
    itemType: "file_change",
    changedFiles: [path],
    changedFileStats: [{ path, additions, deletions }],
    ...done,
  });
const thought = (id: string, overrides: Partial<WorkLogEntry> = {}) =>
  entry({ id, tone: "thinking", itemType: "reasoning", ...done, ...overrides });

describe("classifyChapterStep", () => {
  it("classifies web and subagent steps", () => {
    expect(classifyChapterStep(entry({ itemType: "web_search" }))).toBe("web");
    expect(classifyChapterStep(entry({ itemType: "collab_agent_tool_call" }))).toBe("agent");
  });
});

describe("summarizeCalls", () => {
  it("says what was done in the order it first came up, with failures apart", () => {
    const summary = summarizeCalls([
      edit("e1", "a.ts"),
      command("c1", { exitCode: 1 }),
      edit("e2", "b.ts"),
      edit("e3", "a.ts"),
    ]);
    expect(summary).toEqual({ text: "Edited 2 files, ran 1 command", failed: 1, kind: null });
  });

  it("counts a file once however often it was read, and names the one kind", () => {
    expect(summarizeCalls([read("r1", "/a.ts"), read("r2", "/a.ts"), read("r3", "/b.ts")])).toEqual(
      { text: "Read 2 files", failed: 0, kind: "read" },
    );
    expect(summarizeCalls([search("s1")]).text).toBe("Searched once");
    expect(summarizeCalls([search("s1"), search("s2")]).text).toBe("Searched 2 times");
  });
});

describe("layoutChapterSteps", () => {
  const settled = { live: false, turnSettled: true, textAt: null } as const;
  const past = { live: false, turnSettled: false, textAt: null } as const;
  const live = { live: true, turnSettled: false, textAt: null } as const;
  const shape = (layout: ReturnType<typeof layoutChapterSteps>) =>
    layout.items.map((item) =>
      item.type === "step"
        ? item.entry.id
        : `${item.summary.text}: ${item.entries.map((step) => step.id).join(" ")}`,
    );

  it("folds two or more finished calls, with the thinking between them", () => {
    expect(shape(layoutChapterSteps([read("r", "/a.ts")], past))).toEqual(["r"]);
    expect(
      shape(layoutChapterSteps([read("r", "/a.ts"), thought("t"), search("s")], past)),
    ).toEqual(["Read 1 file, searched once: r t s"]);
  });

  it("lists thinking on its own only once the turn is over", () => {
    const entries = [
      thought("t1", {
        startedAt: "2026-01-01T00:00:00Z",
        lastActivityAt: "2026-01-01T00:00:03Z",
      }),
      thought("t2", {
        startedAt: "2026-01-01T00:00:03Z",
        lastActivityAt: "2026-01-01T00:00:05Z",
      }),
    ];
    expect(shape(layoutChapterSteps(entries, past))).toEqual([]);
    expect(shape(layoutChapterSteps(entries, settled))).toEqual(["Thought for 5.0s: t1 t2"]);
    expect(shape(layoutChapterSteps([entries[0]!, command("c")], settled))).toEqual(["t1", "c"]);
  });

  it("lifts what runs now out of the finished steps", () => {
    const running1 = command("run1", running);
    const running2 = command("run2", running);
    const layout = layoutChapterSteps([read("r", "/a.ts"), running1, search("s"), running2], live);
    expect(shape(layout)).toEqual(["Read 1 file, searched once: r s"]);
    expect(layout.live).toEqual([running1, running2]);
    expect(layout.thinking).toBe(false);
    // A call that never reported its end is a finished step once its chapter is.
    expect(shape(layoutChapterSteps([running1], past))).toEqual(["run1"]);
  });

  it("holds a failed call in the live line until something follows it", () => {
    const failed = command("fail", { exitCode: 1 });
    const layout = layoutChapterSteps([read("r", "/a.ts"), failed], live);
    expect(shape(layout)).toEqual(["r"]);
    expect(layout.live).toEqual([failed]);

    const after = layoutChapterSteps([read("r", "/a.ts"), failed, thought("t", running)], live);
    expect(after.live).toEqual([]);
    expect(after.thinking).toBe(true);
    expect(after.thought?.id).toBe("t");
  });

  it("thinks when nothing runs, unless its own text is the newest thing", () => {
    const textAt = "2026-01-01T00:00:10Z";
    expect(layoutChapterSteps([], live).thinking).toBe(true);
    expect(layoutChapterSteps([], { ...live, textAt }).thinking).toBe(false);
    expect(layoutChapterSteps([thought("t")], { ...live, textAt }).thinking).toBe(false);
    const later = command("c", { createdAt: "2026-01-01T00:00:12Z" });
    expect(layoutChapterSteps([later], { ...live, textAt }).thinking).toBe(true);
    expect(layoutChapterSteps([], past).thinking).toBe(false);
  });

  it("always shows a notice", () => {
    const notice = entry({ id: "n", tone: "info", label: "Model rerouted" });
    expect(shape(layoutChapterSteps([notice], live))).toEqual(["n"]);
  });
});

describe("deriveTurnResultChips", () => {
  const texts = (chips: ReturnType<typeof deriveTurnResultChips>) =>
    chips.map((chip) =>
      chip.kind === "diff" ? `+${chip.additions} -${chip.deletions}` : chip.text,
    );

  it("counts by kind in a fixed order and sums the changed lines", () => {
    const entries = [
      command("c1"),
      edit("e1", "a.ts", 4, 1),
      search("s1"),
      search("s2"),
      read("r1", "/a.ts"),
      edit("e2", "a.ts", 6, 7),
      thought("t1"),
    ];
    expect(texts(deriveTurnResultChips(entries, null))).toEqual([
      "2 searches",
      "1 file read",
      "+10 -8",
      "1 command",
    ]);
    // The turn's checkpoint knows the net change.
    expect(texts(deriveTurnResultChips(entries, { additions: 9, deletions: 2 }))).toContain(
      "+9 -2",
    );
  });

  it("shows the lines a command changed without an edit call", () => {
    expect(texts(deriveTurnResultChips([command("c1")], { additions: 2, deletions: 0 }))).toEqual([
      "+2 -0",
      "1 command",
    ]);
  });

  it.each([
    ["Vitest", " Test Files  3 passed (3)\n      Tests  20 passed (20)\n", 20],
    ["Vitest in color", "\u001b[2m      Tests \u001b[22m \u001b[32m7 passed\u001b[39m (7)", 7],
    ["Jest", "Test Suites: 2 passed, 2 total\nTests:       1 skipped, 12 passed, 13 total", 12],
    ["pytest", "===== 31 passed, 1 warning in 1.42s =====", 31],
    ["cargo", "test result: ok. 5 passed; 0 failed; 0 ignored", 5],
  ])("reads the passed tests of a %s run", (_runner, output, passed) => {
    expect(texts(deriveTurnResultChips([command("c1", { output })], null))).toEqual([
      `${passed} passed`,
    ]);
  });

  it("never claims passed tests from a failed or shortened run", () => {
    const output = "Tests  1 failed | 19 passed (20)";
    expect(texts(deriveTurnResultChips([command("c1", { output, exitCode: 1 })], null))).toEqual([
      "1 command",
      "1 failed",
    ]);
    expect(
      texts(
        deriveTurnResultChips(
          [command("c1", { output: "Tests  20 passed (20)", outputPreviewActivityId: "a" })],
          null,
        ),
      ),
    ).toEqual(["1 command"]);
  });

  it("forgets a failure that was put right", () => {
    expect(
      texts(deriveTurnResultChips([command("c1", { exitCode: 1 }), command("c2")], null)),
    ).toEqual(["2 commands"]);
  });
});
