import type { NotesCommand, NotesDocument, NotesSnapshot } from "@ryco/contracts";
import { ProjectId } from "@ryco/contracts/base-schemas";
import { NotesError } from "@ryco/contracts/notes";
import { WorktreeId } from "@ryco/contracts/worktree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { notesContract } from "./contract.ts";
import { notesFeature } from "./feature.ts";

const PAGE = { environmentId: STUDIO, projectId: "ryco", worktreeId: "login" };
const WORKTREE = {
  worktreeId: "login",
  title: null,
  prNumber: null,
  issueNumber: null,
  prTitle: null,
  issueTitle: null,
  manualPosition: 0,
  createdAt: "2026-01-14T09:00:00.000Z",
  updatedAt: "2026-01-14T09:00:00.000Z",
  archivedAt: null,
  projectId: "ryco",
  branch: "feat/login",
  worktreePath: "/work/trees/login",
  origin: "branch",
};
const STORED = "ryco.notes.unsaved.v1";

/** The machine's notes: it judges a save against the revision it was written on. */
function fakeNotes() {
  let documents: ReadonlyArray<NotesDocument> = [];
  const snapshot = (): NotesSnapshot => ({ projectId: ProjectId.make("ryco"), documents });
  const put = (scope: "worktree" | "project", body: string) => {
    const last = documents.find((document) => document.scope === scope);
    documents = [
      ...documents.filter((document) => document !== last),
      {
        projectId: ProjectId.make("ryco"),
        scope,
        worktreeId: scope === "worktree" ? WorktreeId.make("login") : null,
        body,
        revision: (last?.revision ?? 0) + 1,
        updatedAt: "2026-01-14T10:00:00.000Z",
      },
    ];
  };
  const list = vi.fn(async () => snapshot());
  const command = vi.fn(async (input: NotesCommand) => {
    const last = documents.find(({ scope }) => scope === input.scope);
    if ((last?.revision ?? 0) !== input.expectedRevision) {
      throw new NotesError({ reason: "conflict", message: "Changed elsewhere." });
    }
    put(input.scope, input.body);
    return snapshot();
  });
  return { list, command, put, body: () => documents.map(({ scope, body }) => [scope, body]) };
}

let machine: ReturnType<typeof fakeNotes>;
let host: Awaited<ReturnType<typeof start>>;

async function start(storage = new Map<string, string>(), role: "owner" | "client" = "owner") {
  const started = await startMachinesHost(notesContract, notesFeature, {
    storage,
    api: { notes: machine },
    start: (core) => core.notes.start(),
  });
  started.addMachine(STUDIO, "Mac Studio", role, (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, worktreeNotes: true },
    },
  }));
  started.sync([thread("chat")], { worktrees: [WORKTREE] });
  await settle();
  return started;
}

beforeEach(async () => {
  machine = fakeNotes();
  machine.put("worktree", "first");
  host = await start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
});

function openPage(scope: "worktree" | "project" = "worktree") {
  const page = host.open("page", PAGE);
  return {
    page,
    document: () => page.read().state.documents.find((document) => document.scope === scope)!,
    type: (text: string, textRevision?: number) =>
      host.run("write", {
        ...PAGE,
        scope,
        text,
        textRevision:
          textRevision ??
          page.read().state.documents.find((document) => document.scope === scope)!.textRevision,
      }),
  };
}

describe("a project's notes", () => {
  it("shows the checkout's and the project's, and nothing to edit before the machine answered", async () => {
    let answer!: (snapshot: NotesSnapshot) => void;
    const real = await machine.list();
    machine.list.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { page, document, type } = openPage();
    expect(page.read().state).toMatchObject({ missing: null, place: "ryco · Mac Studio" });
    expect(document()).toMatchObject({ label: "feat/login", text: null, canEdit: false });
    await type("too early");
    answer(real);
    await eventually(() => expect(document().text).toBe("first"));
    expect(document()).toMatchObject({ canEdit: true, status: "Saved" });
    expect(page.read().state.documents[1]).toMatchObject({ scope: "project", text: "" });
    expect(machine.command).not.toHaveBeenCalled();
  });

  it("keeps what is typed at once and saves it by itself", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    const { textRevision } = document();
    await type("first and more");
    expect(host.storage.get(STORED)).toContain("first and more");
    expect(document()).toMatchObject({ status: "Not saved yet", textRevision });
    await eventually(() => expect(document().status).toBe("Saved"));
    expect(machine.body()).toEqual([["worktree", "first and more"]]);
    // The field typed it: nothing is to be taken over, and nothing stays on the phone.
    expect(document().textRevision).toBe(textRevision);
    await eventually(() => expect(host.storage.has(STORED)).toBe(false));
  });

  it("saves what was typed while a save was on its way", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    let answer!: () => void;
    const command = machine.command.getMockImplementation()!;
    machine.command.mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return command(input);
    });
    await type("one");
    await eventually(() => expect(document().status).toBe("Saving…"));
    await type("one two");
    answer();
    await eventually(() => expect(machine.body()).toEqual([["worktree", "one two"]]));
    await eventually(() => expect(document()).toMatchObject({ text: "one two", status: "Saved" }));
  });

  it("asks which text stays when the notes changed elsewhere", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    machine.put("worktree", "theirs");
    await type("mine");
    await eventually(() => expect(document().choice?.other).toBe("theirs"));
    expect(document()).toMatchObject({ text: "mine", isProblem: true, canEdit: true });
    expect(machine.body()).toEqual([["worktree", "theirs"]]);
    // Typing on decides nothing.
    await type("mine too");
    expect(document().choice).not.toBeNull();
    await host.run("keepMine", { ...PAGE, scope: "worktree" });
    await eventually(() => expect(machine.body()).toEqual([["worktree", "mine too"]]));
    expect(document()).toMatchObject({ choice: null, status: "Saved" });

    machine.put("worktree", "theirs again");
    await type("mine again");
    await eventually(() => expect(document().choice).not.toBeNull());
    const { textRevision } = document();
    await host.run("discardMine", { ...PAGE, scope: "worktree" });
    expect(document()).toMatchObject({ text: "theirs again", choice: null });
    expect(document().textRevision).toBeGreaterThan(textRevision);
    await eventually(() => expect(host.storage.has(STORED)).toBe(false));
  });

  it("does not lose what was typed on a text that was replaced at that moment", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    const { textRevision } = document();
    machine.put("worktree", "theirs");
    await host.run("refresh", PAGE);
    await eventually(() => expect(document().text).toBe("theirs"));
    await type("first, typed on", textRevision);
    await eventually(() => expect(document().choice?.other).toBe("theirs"));
    expect(document().text).toBe("first, typed on");
    // A field that took the newer text already learns that it was replaced again.
    expect(document().textRevision).toBeGreaterThan(textRevision + 1);
  });

  it("keeps the text while the machine is away and saves it once it is back", async () => {
    const { page, document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    host.goOffline(STUDIO);
    await type("typed offline");
    expect(document().status).toContain("Kept on this phone");
    page.close();
    // The app ends, and starts again before the machine is back.
    const { storage } = host;
    await eventually(() => expect(storage.get(STORED)).toContain("typed offline"));
    host.dispose();
    host = await start(storage);
    await eventually(() => expect(machine.body()).toEqual([["worktree", "typed offline"]]));
    await eventually(() => expect(storage.has(STORED)).toBe(false));
  });

  it("keeps a text that was emptied before the machine answered", async () => {
    const { page, document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    host.goOffline(STUDIO);
    await type("typed offline");
    page.close();
    const { storage } = host;
    await eventually(() => expect(storage.get(STORED)).toContain("typed offline"));
    host.dispose();
    const away = async () => Promise.reject(new Error("Socket closed."));
    machine.command.mockImplementation(away);
    machine.list.mockImplementation(away);
    host = await start(storage);
    const again = openPage();
    await eventually(() => expect(again.document().text).toBe("typed offline"));
    await again.type("");
    expect(again.document()).toMatchObject({ text: "", canEdit: true });
    await again.type("something else");
    expect(again.document().text).toBe("something else");
  });

  it("sends a save again whose answer was lost, without asking about its own text", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    const command = machine.command.getMockImplementation()!;
    machine.command.mockImplementationOnce(async (input) => {
      await command(input);
      throw new Error("Socket closed.");
    });
    await type("landed");
    await eventually(() => expect(document().retry).toBe("Try again"));
    expect(document().status).toContain("Your text is kept here");
    await host.run("refresh", PAGE);
    await eventually(() => expect(document()).toMatchObject({ status: "Saved", choice: null }));
    expect(machine.body()).toEqual([["worktree", "landed"]]);
  });

  it("keeps a text the machine refuses, or that is too long for it", async () => {
    const { document, type } = openPage("project");
    await eventually(() => expect(document().text).toBe(""));
    machine.command.mockRejectedValueOnce(
      new NotesError({ reason: "persistence", message: "Disk full." }),
    );
    await type("for everyone");
    await eventually(() => expect(document().status).toContain("did not take this text"));
    expect(document()).toMatchObject({ text: "for everyone", retry: "Try again" });
    await type("x".repeat(100_001));
    expect(document().status).toContain("100,000");
    expect(document().isProblem).toBe(true);
  });

  it("only shows them to a guest", async () => {
    host.dispose();
    host = await start(new Map(), "client");
    const { document } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    expect(document()).toMatchObject({ canEdit: false });
    expect(document().status).toContain("not change them");
  });

  it("forgets what was typed with the machine it was for", async () => {
    const { document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    host.goOffline(STUDIO);
    await type("secret plans");
    expect(host.storage.get(STORED)).toContain("secret plans");
    host.core.notes.forgetEnvironment(STUDIO);
    await eventually(() => expect(host.storage.has(STORED)).toBe(false));
  });

  it("saves to the worktree's notes, not the main checkout's, once the worktree is gone", async () => {
    const { page, document, type } = openPage();
    await eventually(() => expect(document().text).toBe("first"));
    const { textRevision } = document();
    host.sync([thread("chat")], { worktrees: [] });
    await eventually(() => expect(page.read().state.missing).not.toBeNull());
    // The field hands over what was typed last as its page goes.
    await type("first and more", textRevision);
    await eventually(() => expect(machine.command).toHaveBeenCalled());
    expect(machine.command.mock.calls.map(([input]) => input)).toMatchObject([
      { scope: "worktree", worktreeId: "login", body: "first and more" },
    ]);
  });

  it("never shows the main checkout's notes for a worktree it does not know", () => {
    const { state } = host.open("page", { ...PAGE, worktreeId: "gone" }).read();
    expect(state).toMatchObject({ missing: { title: "Worktree not here yet" }, documents: [] });
  });
});
