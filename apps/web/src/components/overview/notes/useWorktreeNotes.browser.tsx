import {
  EnvironmentId,
  NOTE_BODY_MAX_LENGTH,
  NotesError,
  ProjectId,
  WorktreeId,
  type EnvironmentApi,
} from "@ryco/contracts";
import { clearParkedNotesDrafts, useNotesStore } from "@ryco/client-runtime/state/notes";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

vi.mock("../../../hostedHub/capabilities", () => ({
  useHostedRpcCapability: () => ({ allowed: true, reason: null }),
}));

import {
  NOTES_DRAFT_REASON,
  NOTES_LOADING,
  NOTES_NOT_LOADED,
  NOTES_RECOVERED_CONFLICT,
  NOTES_SAVE_DEBOUNCE_MS,
  NOTES_TOO_LONG,
  NOTES_UNCONFIRMED,
  useWorktreeNotes,
  type WorktreeNotes,
  type WorktreeNotesTarget,
} from "./useWorktreeNotes";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../../environmentApi";
import { createFakeNotesNode } from "../crown/crownTestFixtures";

const ENV = EnvironmentId.make("env-notes");
const PROJECT = ProjectId.make("project-notes");
const OTHER = ProjectId.make("project-other");
const FEATURE = WorktreeId.make("wt-feature");

const target = (overrides: Partial<WorktreeNotesTarget> = {}): WorktreeNotesTarget => ({
  environmentId: ENV,
  projectId: PROJECT,
  checkout: { worktreeId: FEATURE, origin: "branch" },
  available: true,
  ...overrides,
});

const fake = createFakeNotesNode(PROJECT);
const node = fake.node;

let latest: WorktreeNotes | null = null;
function Probe(props: { readonly target: WorktreeNotesTarget | null }) {
  const notes = useWorktreeNotes(props.target);
  useEffect(() => {
    latest = notes;
  });
  return <p data-testid="notes">{notes.bodyFor(notes.view)}</p>;
}
const state = () => latest!;
/** A promise the test resolves. */
function heldUntil() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  fake.reset();
  latest = null;
  __setEnvironmentApiOverrideForTests(ENV, { notes: fake.api } as unknown as EnvironmentApi);
});
afterEach(async () => {
  await settle();
  clearParkedNotesDrafts();
  useNotesStore.setState({ byKey: {} });
  __resetEnvironmentApiOverridesForTests();
});

describe("useWorktreeNotes", () => {
  it("shows this checkout's document and the project's, each in its own view", async () => {
    fake.seed("worktree", "Feature notes", FEATURE);
    fake.seed("worktree", "Main notes");
    fake.seed("project", "Project notes");
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    expect(state().bodyFor("worktree")).toBe("Feature notes");
    expect(state().bodyFor("project")).toBe("Project notes");
    expect(state().saveStateFor("worktree")).toBe("saved");
    expect(state().filled).toBe(true);
    expect(state().editDisabledReasonFor("worktree")).toBeNull();
    expect(state().alertDocuments).toEqual([
      { key: "worktree:wt-feature", view: "worktree", revision: 1, own: false },
      { key: "project", view: "project", revision: 1, own: false },
    ]);
    await screen.unmount();
  });

  it("shows an edit at once and saves it once typing stops, as this client's own", async () => {
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    expect(state().filled).toBe(false);

    state().edit("worktree", "Ship");
    state().edit("worktree", "Ship the crown");
    await expect.poll(() => state().bodyFor("worktree")).toBe("Ship the crown");
    expect(state().saveStateFor("worktree")).toBe("unsaved");
    expect(node.commands).toEqual([]);

    await expect
      .poll(() => node.commands.length, { timeout: NOTES_SAVE_DEBOUNCE_MS + 2000 })
      .toBe(1);
    expect(node.commands[0]).toEqual({
      kind: "save",
      projectId: PROJECT,
      scope: "worktree",
      worktreeId: FEATURE,
      body: "Ship the crown",
      expectedRevision: 0,
    });
    await expect.poll(() => state().saveStateFor("worktree")).toBe("saved");
    expect(state().bodyFor("worktree")).toBe("Ship the crown");
    expect(state().alertDocuments).toEqual([
      { key: "worktree:wt-feature", view: "worktree", revision: 1, own: true },
    ]);
    await screen.unmount();
  });

  it("saves on flush and sends text typed during a save after it, on the new revision", async () => {
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("project", "First");
    await settle();
    state().flush("project");
    state().edit("project", "First and second");
    state().flush("project");
    await expect
      .poll(() => node.commands.length, { timeout: NOTES_SAVE_DEBOUNCE_MS + 2000 })
      .toBe(2);
    expect(node.commands.map((command) => [command.body, command.expectedRevision])).toEqual([
      ["First", 0],
      ["First and second", 1],
    ]);
    await expect.poll(() => state().saveStateFor("project")).toBe("saved");
    expect(node.documents[0]).toMatchObject({ body: "First and second", revision: 2 });
    await screen.unmount();
  });

  it("drops an edit that returns to the saved text", async () => {
    fake.seed("project", "Same");
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("project", "Same");
    await settle();
    expect(state().saveStateFor("project")).toBe("saved");
    state().flush("project");
    await settle();
    expect(node.commands).toEqual([]);
    await screen.unmount();
  });

  it("keeps the text typed here when the document changed elsewhere meanwhile", async () => {
    fake.seed("worktree", "Base", FEATURE);
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("worktree", "Mine");
    await settle();
    fake.seed("worktree", "Theirs", FEATURE);
    const readsBefore = node.reads;
    state().flush("worktree");
    await expect.poll(() => node.commands.length).toBe(2);
    expect(node.reads).toBeGreaterThan(readsBefore);
    expect(node.commands.map((command) => command.expectedRevision)).toEqual([1, 2]);
    await expect.poll(() => state().saveStateFor("worktree")).toBe("saved");
    expect(state().bodyFor("worktree")).toBe("Mine");
    expect(state().error).toBeNull();
    await screen.unmount();
  });

  it("follows the node's text while nothing is typed here", async () => {
    fake.seed("project", "Before");
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().bodyFor("project")).toBe("Before");
    fake.seed("project", "After");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => state().bodyFor("project")).toBe("After");
    await screen.unmount();
  });

  it("resends a save whose reply was lost and settles once the node shows it", async () => {
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    node.dropReplies = 1;
    state().edit("worktree", "Lost reply");
    state().flush("worktree");
    await expect.poll(() => state().error).toBe(NOTES_UNCONFIRMED);
    expect(state().saveStateFor("worktree")).toBe("unsaved");

    state().refresh();
    // The resend meets its own landed revision, re-reads and finds the text saved.
    await expect.poll(() => state().saveStateFor("worktree")).toBe("saved");
    expect(node.commands).toHaveLength(2);
    expect(node.documents).toHaveLength(1);
    expect(state().error).toBeNull();
    expect(state().alertDocuments[0]?.own).toBe(true);
    await screen.unmount();
  });

  it("refuses over-long text before sending", async () => {
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("worktree", "x".repeat(NOTE_BODY_MAX_LENGTH + 1));
    state().flush("worktree");
    await expect.poll(() => state().error).toBe(NOTES_TOO_LONG);
    expect(node.commands).toEqual([]);
    await screen.unmount();
  });

  it("reports a refused save and keeps the text", async () => {
    __setEnvironmentApiOverrideForTests(ENV, {
      notes: {
        ...fake.api,
        command: async () => {
          throw new NotesError({
            reason: "invalid",
            message: "The notes worktree is unavailable.",
          });
        },
      },
    } as unknown as EnvironmentApi);
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("worktree", "Gone worktree");
    state().flush("worktree");
    await expect.poll(() => state().error).toBe("The notes worktree is unavailable.");
    expect(state().bodyFor("worktree")).toBe("Gone worktree");
    expect(state().saveStateFor("worktree")).toBe("unsaved");
    await screen.unmount();
  });

  it("gives a draft without a checkout only the Project view", async () => {
    fake.seed("project", "Shared");
    const screen = await render(<Probe target={target({ checkout: null })} />);
    await expect.poll(() => state().loaded).toBe(true);

    expect(state().view).toBe("project");
    expect(state().worktreeViewDisabledReason).toBe(NOTES_DRAFT_REASON);
    expect(state().editDisabledReasonFor("worktree")).toBe(NOTES_DRAFT_REASON);
    expect(state().editDisabledReasonFor("project")).toBeNull();
    state().setView("worktree");
    await settle();
    expect(state().view).toBe("project");
    state().edit("worktree", "Nope");
    state().flush("worktree");
    state().edit("project", "Shared, edited");
    state().flush("project");
    await expect.poll(() => node.commands.length).toBe(1);
    expect(node.commands[0]).toMatchObject({ scope: "project", worktreeId: null });
    await screen.unmount();
  });

  it("saves unsaved text when the thread moves to another project", async () => {
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("project", "Before leaving");
    await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
    await expect.poll(() => node.commands.length).toBe(1);
    expect(node.commands[0]).toMatchObject({ projectId: PROJECT, body: "Before leaving" });
    expect(state().bodyFor("project")).toBe("");
    await screen.unmount();
  });

  it("saves text typed during a save when the thread moves to another project", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holdNext = false;
    const command = fake.api.command;
    // Applied at once; the next reply waits until released.
    const gate = vi.spyOn(fake.api, "command").mockImplementation((input) => {
      const reply = command(input);
      if (!holdNext) return reply;
      holdNext = false;
      return held.then(() => reply);
    });
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    holdNext = true;
    state().edit("project", "First");
    state().flush("project");
    await expect.poll(() => node.commands.length).toBe(1);
    state().edit("project", "First and more");
    await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
    expect(node.commands).toHaveLength(1);

    release();
    await expect.poll(() => node.commands.length).toBe(2);
    expect(node.commands.map((command) => [command.body, command.expectedRevision])).toEqual([
      ["First", 0],
      ["First and more", 1],
    ]);
    expect(node.documents[0]).toMatchObject({ body: "First and more", revision: 2 });
    await screen.unmount();
    gate.mockRestore();
  });

  it("waits for a save still in flight when the project is re-entered", async () => {
    const held = heldUntil();
    const command = fake.api.command;
    // Applied at once; the first reply waits until released.
    const gate = vi.spyOn(fake.api, "command").mockImplementationOnce(async (input) => {
      const reply = command(input);
      await held.promise;
      return reply;
    });
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);

    state().edit("project", "First");
    state().flush("project");
    await expect.poll(() => node.commands.length).toBe(1);

    await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
    await screen.rerender(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    expect(state().bodyFor("project")).toBe("First");
    expect(state().saveStateFor("project")).toBe("saving");
    state().edit("project", "First, more");
    state().flush("project");
    await settle();
    expect(node.commands).toHaveLength(1);

    held.resolve();
    await expect.poll(() => state().saveStateFor("project"), { timeout: 3000 }).toBe("saved");
    expect(node.commands.map((sent) => [sent.body, sent.expectedRevision])).toEqual([
      ["First", 0],
      ["First, more", 1],
    ]);
    await screen.unmount();
    gate.mockRestore();
  });

  it("confirms a recovered draft from its late reply without saving it again", async () => {
    const held = heldUntil();
    const command = fake.api.command;
    const gate = vi.spyOn(fake.api, "command").mockImplementationOnce(async (input) => {
      await held.promise;
      return command(input);
    });
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    state().edit("project", "Late");
    await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
    await screen.rerender(<Probe target={target()} />);
    await expect.poll(() => state().saveStateFor("project")).toBe("saving");

    held.resolve();
    await expect.poll(() => state().saveStateFor("project")).toBe("saved");
    expect(state().bodyFor("project")).toBe("Late");
    expect(gate).toHaveBeenCalledTimes(1);
    expect(state().alertDocuments[0]?.own).toBe(true);
    await screen.unmount();
    gate.mockRestore();
  });

  it("brings back text whose final save failed, only in its own project", async () => {
    const gate = vi.spyOn(fake.api, "command").mockRejectedValue(new Error("network unavailable"));
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    state().edit("project", "Recover this draft");
    await expect.poll(() => state().bodyFor("project")).toBe("Recover this draft");

    await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
    await expect.poll(() => gate.mock.calls.length).toBe(1);
    await expect.poll(() => state().loaded).toBe(true);
    expect(state().bodyFor("project")).toBe("");

    await screen.rerender(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    expect(state().bodyFor("project")).toBe("Recover this draft");
    await expect
      .poll(() =>
        state()
          .problemFor("project")
          ?.actions.map((action) => action.label),
      )
      .toEqual(["Retry", "Discard mine"]);

    gate.mockRestore();
    state().problemFor("project")!.actions[0]!.run();
    await expect.poll(() => state().saveStateFor("project")).toBe("saved");
    expect(node.documents[0]).toMatchObject({ body: "Recover this draft", revision: 1 });
    expect(state().error).toBeNull();
    await screen.unmount();
  });

  it("hands text left by a closed surface to the next one", async () => {
    const gate = vi.spyOn(fake.api, "command").mockRejectedValue(new Error("socket closed"));
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    state().edit("worktree", "Typed offline");
    await screen.unmount();
    expect(gate).toHaveBeenCalledTimes(1);
    gate.mockRestore();

    const next = await render(<Probe target={target()} />);
    await expect.poll(() => state().bodyFor("worktree")).toBe("Typed offline");
    await expect.poll(() => state().saveStateFor("worktree")).toBe("saved");
    expect(node.documents[0]).toMatchObject({ worktreeId: FEATURE, body: "Typed offline" });
    await next.unmount();
  });

  it.each([
    { choice: "Save mine", body: "Mine, continued", commands: 2 },
    { choice: "Discard mine", body: "Theirs", commands: 1 },
  ])(
    "lets the person decide when recovered text met a newer version: $choice",
    async (expected) => {
      fake.seed("project", "Base");
      const gate = vi.spyOn(fake.api, "command").mockRejectedValueOnce(new Error("socket closed"));
      const screen = await render(<Probe target={target()} />);
      await expect.poll(() => state().loaded).toBe(true);
      state().edit("project", "Mine");
      await screen.rerender(<Probe target={target({ projectId: OTHER })} />);
      await expect.poll(() => gate.mock.calls.length).toBe(1);
      fake.seed("project", "Theirs");

      await screen.rerender(<Probe target={target()} />);
      await expect
        .poll(() => state().problemFor("project")?.message)
        .toBe(NOTES_RECOVERED_CONFLICT);
      // Neither more typing, blur nor focus replaces the newer version.
      state().edit("project", "Mine, continued");
      state().flush("project");
      state().refresh();
      await settle();
      expect(node.commands).toHaveLength(1);
      expect(node.documents[0]?.body).toBe("Theirs");
      expect(state().bodyFor("project")).toBe("Mine, continued");

      state()
        .problemFor("project")!
        .actions.find((action) => action.label === expected.choice)!
        .run();
      await expect.poll(() => state().saveStateFor("project")).toBe("saved");
      expect(state().bodyFor("project")).toBe(expected.body);
      expect(node.documents[0]?.body).toBe(expected.body);
      expect(node.commands).toHaveLength(expected.commands);
      expect(state().problemFor("project")).toBeNull();
      await screen.unmount();
      gate.mockRestore();
    },
  );

  it("forgets unsaved text when the account ends", async () => {
    const gate = vi.spyOn(fake.api, "command").mockRejectedValue(new Error("socket closed"));
    const screen = await render(<Probe target={target()} />);
    await expect.poll(() => state().loaded).toBe(true);
    state().edit("project", "Private");
    await expect.poll(() => state().bodyFor("project")).toBe("Private");
    clearParkedNotesDrafts();
    await expect.poll(() => state().bodyFor("project")).toBe("");
    await screen.unmount();
    expect(gate).not.toHaveBeenCalled();
    gate.mockRestore();
  });

  it("keeps the editor closed until the first read answers", async () => {
    fake.seed("project", "Existing remote note");
    const first = heldUntil();
    const list = fake.api.list;
    const gate = vi.spyOn(fake.api, "list").mockImplementationOnce(async (input) => {
      await first.promise;
      return list(input);
    });
    const screen = await render(<Probe target={target({ checkout: null })} />);
    await expect.poll(() => state().available).toBe(true);
    expect(state().loaded).toBe(false);
    expect(state().editDisabledReasonFor("project")).toBe(NOTES_LOADING);

    state().edit("project", "New text");
    state().flush("project");
    await settle();
    expect(state().bodyFor("project")).toBe("");

    first.resolve();
    await expect.poll(() => state().bodyFor("project")).toBe("Existing remote note");
    expect(state().editDisabledReasonFor("project")).toBeNull();
    expect(node.commands).toEqual([]);
    expect(node.documents[0]?.revision).toBe(1);
    await screen.unmount();
    gate.mockRestore();
  });

  it("offers Retry when the first read fails, without opening the editor", async () => {
    fake.seed("project", "Existing remote note");
    const gate = vi.spyOn(fake.api, "list").mockRejectedValueOnce(new Error("offline"));
    const screen = await render(<Probe target={target({ checkout: null })} />);
    await expect.poll(() => state().editDisabledReasonFor("project")).toBe(NOTES_NOT_LOADED);
    state().edit("project", "New text");
    state().flush("project");
    await settle();
    const problem = state().problemFor("project")!;
    expect(problem.actions.map((action) => action.label)).toEqual(["Retry"]);

    problem.actions[0]!.run();
    await expect.poll(() => state().bodyFor("project")).toBe("Existing remote note");
    expect(state().editDisabledReasonFor("project")).toBeNull();
    expect(state().problemFor("project")).toBeNull();
    expect(node.commands).toEqual([]);
    await screen.unmount();
    gate.mockRestore();
  });

  it("stays unavailable without the node's capability and never reads", async () => {
    const screen = await render(<Probe target={target({ available: false })} />);
    await settle();
    expect(state().available).toBe(false);
    expect(state().editDisabledReasonFor("project")).not.toBeNull();
    expect(node.reads).toBe(0);
    await screen.unmount();
  });
});
