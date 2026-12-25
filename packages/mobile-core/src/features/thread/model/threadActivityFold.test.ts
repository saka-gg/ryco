import type { TimelineEntry, WorkLogEntry } from "@ryco/client-runtime/state/session";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadTimelineRows,
  foldLabelsToFit,
  toggleFold,
  type ActivityFold,
  type TimelineEntryRow,
} from "./threadActivityFold.ts";

const T0 = "2026-07-27T10:00:00.000Z";
const T12 = "2026-07-27T10:00:12.000Z";

function work(id: string, overrides: Partial<WorkLogEntry> = {}): TimelineEntry {
  return {
    kind: "work",
    id,
    createdAt: T0,
    entry: {
      id,
      createdAt: T0,
      label: "Tool call",
      tone: "tool",
      turnId: "turn-1",
      ...overrides,
    },
  } as unknown as TimelineEntry;
}

function message(
  id: string,
  overrides: Partial<{
    role: "user" | "assistant";
    text: string;
    turnId: string | null;
    streaming: boolean;
    attachments: ReadonlyArray<unknown>;
  }> = {},
): TimelineEntry {
  return {
    kind: "message",
    id,
    createdAt: T0,
    message: {
      id,
      role: "assistant",
      text: "Done.",
      turnId: "turn-1",
      streaming: false,
      createdAt: T0,
      ...overrides,
    },
  } as unknown as TimelineEntry;
}

function page(attachmentId: string) {
  return {
    type: "file",
    id: attachmentId,
    name: `${attachmentId}.html`,
    mimeType: "text/html",
    sizeBytes: 2048,
    htmlRender: { title: `Page ${attachmentId}`, height: 320 },
  };
}

/** The assistant message `ryco_html_render` publishes: a blank body and its pages. */
function render(id: string, ...attachmentIds: string[]): TimelineEntry {
  return message(id, { text: " ", attachments: attachmentIds.map(page) });
}

function build(
  entries: ReadonlyArray<TimelineEntry>,
  overrides: Partial<Parameters<typeof buildThreadTimelineRows>[0]> = {},
) {
  return buildThreadTimelineRows({
    entries,
    runningTurnId: null,
    expandedFoldIds: new Set(),
    now: T12,
    ...overrides,
  });
}

function folds(rows: ReturnType<typeof build>): ReadonlyArray<ActivityFold> {
  return rows.filter((row): row is ActivityFold => row.kind === "activity-fold");
}

describe("thread activity folds", () => {
  it("collapses consecutive work entries into one fold", () => {
    const rows = build([work("a"), work("b"), work("c")]);
    expect(rows).toHaveLength(1);
    expect(folds(rows)[0]?.rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("splits a fold when a message interrupts the activity", () => {
    const rows = build([work("a"), message("m"), work("b")]);
    expect(rows.map((row) => row.kind)).toEqual(["activity-fold", "entry", "activity-fold"]);
    expect(folds(rows).map((fold) => fold.id)).toEqual(["fold:turn-1:a", "fold:turn-1:b"]);
  });

  it("shows an answered question as its own row between the activity around it", () => {
    const exchange = {
      kind: "user-input-exchange",
      id: "user-input:answer",
      createdAt: T0,
      exchange: { id: "user-input:answer", questions: [] },
    } as unknown as TimelineEntry;
    const rows = build([work("a"), exchange, work("b")]);
    expect(rows.map((row) => row.kind)).toEqual(["activity-fold", "entry", "activity-fold"]);
    expect((rows[1] as TimelineEntryRow).entry).toBe(exchange);
  });

  it("never emits an empty fold", () => {
    expect(folds(build([message("m")]))).toHaveLength(0);
    expect(build([])).toEqual([]);
  });

  it("says Working… while the turn is running and measures to now", () => {
    const rows = build([work("a")], { runningTurnId: "turn-1" });
    expect(folds(rows)[0]?.status).toBe("running");
    expect(folds(rows)[0]?.label).toBe("Working…");
  });

  it("says how long a settled turn took when a step failed", () => {
    const rows = build([work("a"), work("b", { createdAt: T12, tone: "error" })]);
    expect(folds(rows)[0]?.status).toBe("settled");
    expect(folds(rows)[0]?.label).toBe("Worked for 12s");
    expect(folds(rows)[0]?.durationLabel).toBeNull();
  });

  it("recaps settled tool work as one line, with its duration beside it", () => {
    const rows = build([
      work("a", { itemType: "command_execution", command: "cat src/a.ts" }),
      work("b", { itemType: "command_execution", command: "cat src/b.ts" }),
      work("c", { itemType: "command_execution", command: "bun run test", createdAt: T12 }),
    ]);
    expect(folds(rows)[0]?.label).toBe("Ran 1 command · read 2 files");
    expect(folds(rows)[0]?.durationLabel).toBe("12s");
  });

  it("shortens a recap by whole parts from its end, never within a word", () => {
    const [fold] = folds(
      build([
        work("a", { itemType: "command_execution", command: "bun run test" }),
        work("b", { itemType: "file_change", changedFiles: ["a.ts"] }),
        work("c", { itemType: "collab_agent_tool_call" }),
        work("d", { itemType: "mcp_tool_call" }),
        work("n", { tone: "info", label: "Runtime warning" }),
      ]),
    );
    expect(foldLabelsToFit(fold!)).toEqual([
      "Ran 1 command · edited 1 file · ran 1 agent task · used 1 tool · 1 note",
      "Ran 1 command · edited 1 file · ran 1 agent task · used 1 tool",
      "Ran 1 command · edited 1 file · ran 1 agent task",
      "Ran 1 command · edited 1 file",
      "Ran 1 command",
    ]);
    expect(foldLabelsToFit(fold!)[0]).toBe(fold!.label);
  });

  it("shortens a lone command by whole words, to nothing that dangles", () => {
    const labels = (command: string, ...more: ReadonlyArray<TimelineEntry>) =>
      foldLabelsToFit(
        folds(build([work("a", { itemType: "command_execution", command }), ...more]))[0]!,
      );
    expect(
      labels(
        "cd launcher && python3 - <<'EOF'\np='src-tauri/src/main.rs'\ns=open(p).read()\nprint(s.count('window'))\nEOF",
      ),
    ).toEqual([
      "Ran cd launcher && python3 - <<'EOF' p='src-tauri/src/main.rs'…",
      "Ran cd launcher && python3 - <<'EOF' p='src-tauri/src/…",
      "Ran cd launcher && python3 - <<'EOF' p='src-tauri/…",
      "Ran cd launcher && python3…",
      "Ran cd launcher…",
      "Ran cd…",
      "Ran…",
    ]);
    expect(labels("npm test", work("n", { tone: "info", label: "Runtime warning" }))).toEqual([
      "Ran npm test · 1 note",
      "Ran npm test",
      "Ran npm…",
      "Ran…",
    ]);
    expect(labels("make all; ls lib 2> /dev/null")).toEqual([
      "Ran make all; ls lib 2> /dev/null",
      "Ran make all; ls lib 2> /dev/…",
      "Ran make all; ls lib…",
      "Ran make all; ls…",
      "Ran make all…",
      "Ran make…",
      "Ran…",
    ]);
    // The shared label cuts a long command within a word; that one is never offered.
    expect(
      labels(`echo ${"word ".repeat(60)}`).every((label) => /(echo|word|Ran)…$/.test(label)),
    ).toBe(true);
  });

  it("names a lone step and counts the notes beside the work", () => {
    const rows = build([
      work("n1", { tone: "info", label: "Runtime warning" }),
      work("a", { itemType: "command_execution", command: "cat README.md" }),
      work("n2", { tone: "info", label: "Runtime warning" }),
    ]);
    expect(folds(rows)[0]?.label).toBe("Read README.md · 2 notes");
  });

  it("leaves the agent's thinking out of the recap", () => {
    const rows = build([
      work("t", { tone: "thinking", itemType: "reasoning", label: "Reasoning" }),
      work("a", { itemType: "command_execution", command: "cat src/a.ts" }),
      work("b", { itemType: "command_execution", command: "cat src/b.ts" }),
    ]);
    expect(folds(rows)[0]?.label).toBe("Read 2 files");
  });

  it("keeps Working… on a running fold, never a recap", () => {
    const rows = build([work("a"), work("b")], { runningTurnId: "turn-1" });
    expect(folds(rows)[0]?.label).toBe("Working…");
    expect(folds(rows)[0]?.durationLabel).toBeNull();
  });

  it("degrades to a bare Worked when timestamps are unusable", () => {
    const rows = build([work("a", { createdAt: "not-a-date" })]);
    expect(folds(rows)[0]?.label).toBe("Worked");
  });

  it("keeps the running fold open and settled folds closed by default", () => {
    expect(folds(build([work("a")], { runningTurnId: "turn-1" }))[0]?.expanded).toBe(true);
    expect(folds(build([work("a")]))[0]?.expanded).toBe(false);
  });

  it("promotes the tool's own title over the generic label", () => {
    const rows = build([work("a", { label: "Tool call", toolTitle: "Read file" })]);
    expect(folds(rows)[0]?.rows[0]?.heading).toBe("Read file");
    // ...and falls back to the label when there is no tool title.
    expect(folds(build([work("b")]))[0]?.rows[0]?.heading).toBe("Tool call");
  });

  it("names a command the way web does, without wrappers, and keeps the raw command", () => {
    const rows = build([
      work("a", { toolTitle: "Bash", command: "rtk git status" }),
      work("b", { command: "rtk proxy cat src/App.tsx", completed: false }),
      work("c", { command: "rtk gain" }),
    ]);
    const [ran, reading, own] = folds(rows)[0]!.rows;
    expect(ran?.heading).toBe("Checked git status");
    expect(ran?.command).toBe("rtk git status");
    expect(reading?.heading).toBe("Reading src/App.tsx");
    // RTK's own subcommand is not a wrapped command.
    expect(own?.heading).toBe("Ran rtk gain");
  });

  it("surfaces the detail the old row threw away", () => {
    const rows = build([
      work("a", {
        detail: "src/App.tsx",
        command: "bun test\n--watch",
        output: "  2 passed  ",
        exitCode: 0,
        changedFiles: ["src/App.tsx"],
      }),
    ]);
    const row = folds(rows)[0]?.rows[0];
    expect(row?.detail).toBe("src/App.tsx");
    // Command preview is one line, whitespace-trimmed.
    expect(row?.command).toBe("bun test");
    expect(row?.output).toBe("2 passed");
    // Exit code 0 must survive — it is falsy but meaningful.
    expect(row?.exitCode).toBe(0);
    expect(row?.changedFiles).toEqual(["src/App.tsx"]);
  });

  it("carries the preview activity id so an opened row can read the full output", () => {
    const rows = build([
      work("a", { output: "head of a long log…", outputPreviewActivityId: "activity-a" }),
      work("b", { output: "short" }),
    ]);
    expect(folds(rows)[0]?.rows.map((row) => row.outputPreviewActivityId)).toEqual([
      "activity-a",
      null,
    ]);
  });

  it("skips blank lines when previewing a command", () => {
    expect(folds(build([work("a", { command: "\n\n  echo hi\nmore" })]))[0]?.rows[0]?.command).toBe(
      "echo hi",
    );
  });

  it("falls back to rawCommand when command is absent", () => {
    expect(folds(build([work("a", { rawCommand: "git status" })]))[0]?.rows[0]?.command).toBe(
      "git status",
    );
  });

  it("treats completed:false as still running and anything else as done", () => {
    expect(folds(build([work("a", { completed: false })]))[0]?.rows[0]?.completed).toBe(false);
    expect(folds(build([work("b", { completed: true })]))[0]?.rows[0]?.completed).toBe(true);
    // Absent means done — most settled entries never set it.
    expect(folds(build([work("c")]))[0]?.rows[0]?.completed).toBe(true);
  });

  it("marks the steps a working turn has not settled as running, as web does", () => {
    const [fold] = folds(
      build(
        [
          work("done", { completed: true }),
          work("cmd", { command: "rtk proxy cat src/App.tsx" }),
          work("note", { tone: "info", label: "Runtime warning" }),
        ],
        { runningTurnId: "turn-1" },
      ),
    );
    expect(fold?.rows.map((row) => row.completed)).toEqual([true, false, true]);
    // The running command reads in the present tense.
    expect(fold?.rows[1]?.heading).toBe("Reading src/App.tsx");
  });
});

describe("live thought", () => {
  const thinking = (id: string, output: string, overrides: Partial<WorkLogEntry> = {}) =>
    work(id, { tone: "thinking", itemType: "reasoning", label: "Reasoning", output, ...overrides });

  it("sits the latest thought above the running tool of the working fold", () => {
    const [fold] = folds(
      build(
        [
          thinking("t1", "First the config.", { completed: true }),
          work("read", { toolTitle: "Read", completed: true }),
          thinking("t2", "The retry never backs off. I'll add a delay.", { completed: true }),
          work("test", { command: "bun run test" }),
        ],
        { runningTurnId: "turn-1" },
      ),
    );
    expect(fold?.liveThought).toEqual({
      text: "The retry never backs off.",
      beforeRowId: "test",
    });
  });

  it("closes the rows while the agent is still thinking", () => {
    const [fold] = folds(
      build(
        [work("read", { completed: true }), thinking("t1", "Next, both clients. Then the relay")],
        { runningTurnId: "turn-1" },
      ),
    );
    // Only the sentence the block already closed, never the one it is still writing.
    expect(fold?.liveThought).toEqual({ text: "Next, both clients.", beforeRowId: null });
  });

  it("belongs only to the work going on now", () => {
    const entries = [thinking("t1", "Reading first.", { completed: true }), work("read")];
    // A settled turn has no live thought.
    expect(folds(build(entries))[0]?.liveThought).toBeNull();
    // A reply already follows this fold: the agent moved on.
    const answered = build([...entries, message("m")], { runningTurnId: "turn-1" });
    expect(folds(answered)[0]?.liveThought).toBeNull();
    // Only the turn's newest fold, at the end of the feed, carries it.
    const resumed = build(
      [...entries, message("m"), thinking("t2", "Now the tests.", { completed: true }), work("b")],
      { runningTurnId: "turn-1" },
    );
    expect(folds(resumed).map((fold) => fold.liveThought?.text ?? null)).toEqual([
      null,
      "Now the tests.",
    ]);
  });

  it("is absent when the work holds no readable reasoning", () => {
    expect(folds(build([work("read")], { runningTurnId: "turn-1" }))[0]?.liveThought).toBeNull();
  });
});

describe("thread feed HTML renders", () => {
  const ids = (rows: ReturnType<typeof build>) => rows.map((row) => row.id);
  const entryRow = (rows: ReturnType<typeof build>, id: string) =>
    rows.find((row): row is TimelineEntryRow => row.kind === "entry" && row.id === id);

  it("puts a reply the provider opened early below the turn's pages", () => {
    const rows = build([
      message("user", { role: "user", text: "Chart it", turnId: null }),
      message("reply", { text: "Bundle size by package." }),
      render("render", "a"),
    ]);
    expect(ids(rows)).toEqual(["user", "render", "reply"]);
  });

  it("drops a blank reply after a page, without splitting the activity around it", () => {
    const rows = build([
      message("user", { role: "user", text: "Chart it", turnId: null }),
      render("render", "a"),
      work("w1"),
      message("reply", { text: "" }),
      work("w2"),
    ]);
    expect(rows.map((row) => row.kind)).toEqual(["entry", "entry", "activity-fold"]);
    expect(ids(rows).slice(0, 2)).toEqual(["user", "render"]);
    expect(folds(rows)[0]?.rows.map((row) => row.id)).toEqual(["w1", "w2"]);
  });

  it("keeps a blank reply that is still streaming, or that no page answered", () => {
    expect(
      ids(build([render("render", "a"), message("reply", { text: "", streaming: true })])),
    ).toEqual(["render", "reply"]);
    expect(ids(build([message("reply", { text: "" })]))).toEqual(["reply"]);
  });

  it("lists the turn's pages, in order, under its settled reply", () => {
    const rows = build([
      render("render-1", "a", "b"),
      render("render-2", "c"),
      message("reply", { text: "Here is the comparison." }),
    ]);
    expect(
      entryRow(rows, "reply")?.turnHtmlRenders?.map((entry) => [
        entry.messageId,
        entry.attachment.id,
        entry.htmlRender.title,
      ]),
    ).toEqual([
      ["render-1", "a", "Page a"],
      ["render-1", "b", "Page b"],
      ["render-2", "c", "Page c"],
    ]);
    // The pages themselves carry no list, and nor does a streaming reply.
    expect(entryRow(rows, "render-1")?.turnHtmlRenders).toBeUndefined();
    expect(
      entryRow(
        build([render("render", "a"), message("reply", { text: "Here", streaming: true })]),
        "reply",
      )?.turnHtmlRenders,
    ).toBeUndefined();
  });

  it("holds the list back until the turn ends, so it never lands on a message the turn moves past", () => {
    const user = message("user", { role: "user", text: "Chart it", turnId: null });
    // A finished message the agent wrote before publishing: while the turn
    // runs, it is the turn's latest reply until the next one starts.
    const early = message("early", { text: "Let me build a chart." });
    const published = [user, early, work("w1"), render("render", "a"), work("w2")];
    expect(entryRow(build(published, { runningTurnId: "turn-1" }), "early")?.turnHtmlRenders).toBe(
      undefined,
    );

    const replied = [...published, message("reply", { text: "Here it is." })];
    const running = build(replied, { runningTurnId: "turn-1" });
    expect(
      running.filter((row) => row.kind === "entry" && row.turnHtmlRenders !== undefined),
    ).toEqual([]);

    const settled = build(replied);
    expect(entryRow(settled, "reply")?.turnHtmlRenders).toHaveLength(1);
    expect(entryRow(settled, "early")?.turnHtmlRenders).toBeUndefined();
    // Another turn running leaves this turn's list where it is.
    expect(
      entryRow(build(replied, { runningTurnId: "turn-2" }), "reply")?.turnHtmlRenders,
    ).toHaveLength(1);
  });

  it("lists pages only under their own turn's reply", () => {
    const rows = build([
      render("render", "a"),
      message("reply", { text: "Here." }),
      message("user", { role: "user", text: "Thanks", turnId: null }),
      message("next", { text: "Anytime.", turnId: "turn-2" }),
    ]);
    expect(entryRow(rows, "reply")?.turnHtmlRenders).toHaveLength(1);
    expect(entryRow(rows, "next")?.turnHtmlRenders).toBeUndefined();
    expect(entryRow(rows, "user")?.turnHtmlRenders).toBeUndefined();
  });

  it("leaves a feed without pages exactly as it was", () => {
    const rows = build([message("user", { role: "user", turnId: null }), message("reply")]);
    expect(rows).toEqual([
      { kind: "entry", id: "user", entry: expect.anything() },
      { kind: "entry", id: "reply", entry: expect.anything() },
    ]);
  });
});

describe("toggleFold", () => {
  it("opens a collapsed fold", () => {
    const fold = folds(build([work("a")]))[0]!;
    const next = toggleFold(new Set(), fold);
    expect(folds(build([work("a")], { expandedFoldIds: next }))[0]?.expanded).toBe(true);
  });

  it("keeps a collapsed running fold collapsed across rebuilds", () => {
    // The bug this guards: a running fold defaults to open, so a plain
    // "expanded" set cannot represent "the user closed it" — it would spring
    // back open on the next timeline update.
    const running = folds(build([work("a")], { runningTurnId: "turn-1" }))[0]!;
    expect(running.expanded).toBe(true);

    const next = toggleFold(new Set(), running);
    const after = folds(build([work("a")], { runningTurnId: "turn-1", expandedFoldIds: next }))[0];
    expect(after?.expanded).toBe(false);
  });

  it("round-trips back to open", () => {
    const running = folds(build([work("a")], { runningTurnId: "turn-1" }))[0]!;
    const closed = toggleFold(new Set(), running);
    const reopened = toggleFold(
      closed,
      folds(build([work("a")], { runningTurnId: "turn-1", expandedFoldIds: closed }))[0]!,
    );
    expect(
      folds(build([work("a")], { runningTurnId: "turn-1", expandedFoldIds: reopened }))[0]
        ?.expanded,
    ).toBe(true);
  });
});
