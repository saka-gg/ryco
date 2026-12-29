import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ProjectId, type NotesApi, type NotesSnapshot } from "@ryco/contracts";

import {
  clearParkedNotesDrafts,
  parkNotesDraft,
  subscribeParkedNotesDrafts,
  takeParkedNotesDrafts,
  type NotesDraft,
} from "./drafts.ts";

const PROJECT = ProjectId.make("project-notes");
const KEY = "env:project-notes|project";

const draft = (overrides: Partial<NotesDraft> = {}): NotesDraft => ({
  projectKey: "env:project-notes",
  projectId: PROJECT,
  scope: "project",
  worktreeId: null,
  body: "Mine",
  baseRevision: 3,
  ...overrides,
});
const snapshot = (body: string, revision: number): NotesSnapshot => ({
  projectId: PROJECT,
  documents: [
    {
      projectId: PROJECT,
      scope: "project",
      worktreeId: null,
      body,
      revision,
      updatedAt: "2026-10-07T00:00:00.000Z",
    },
  ],
});
const apiWith = (command: NotesApi["command"]): NotesApi => ({ list: vi.fn(), command });
const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const take = () => takeParkedNotesDrafts("env:project-notes", () => true);

afterEach(clearParkedNotesDrafts);

describe("parked notes drafts", () => {
  it("retires a draft once its final save is confirmed", async () => {
    const command = vi.fn().mockResolvedValue(snapshot("Mine", 4));
    parkNotesDraft({ key: KEY, draft: draft(), api: apiWith(command), inFlight: null });
    await flushMicrotasks();
    expect(command).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ body: "Mine", expectedRevision: 3 }),
    );
    expect(take()).toEqual([]);
  });

  it("keeps a draft whose final save was rejected or never sent", async () => {
    parkNotesDraft({
      key: KEY,
      draft: draft(),
      api: apiWith(vi.fn().mockRejectedValue(new Error("offline"))),
      inFlight: null,
    });
    parkNotesDraft({ key: "offline", draft: draft(), api: null, inFlight: null });
    await flushMicrotasks();
    const taken = take();
    expect(taken.map((entry) => [entry.key, entry.draft.recovery])).toEqual([
      [KEY, "pending"],
      ["offline", "pending"],
    ]);
    await expect(taken[0]!.save?.reply).resolves.toBeNull();
    expect(taken[1]!.save).toBeNull();
    // Taken once: the surface owns it now.
    expect(take()).toEqual([]);
  });

  it("sends nothing more when the save in flight carries the same text", async () => {
    const command = vi.fn();
    const flight = Promise.withResolvers<NotesSnapshot | null>();
    const inFlight = { body: "Mine", reply: flight.promise };
    parkNotesDraft({ key: KEY, draft: draft(), api: apiWith(command), inFlight });
    flight.resolve(null);
    await flushMicrotasks();
    expect(command).not.toHaveBeenCalled();
    expect(take()).toHaveLength(1);
  });

  it("sends text typed during a save on the revision that save landed as", async () => {
    const command = vi.fn().mockResolvedValue(snapshot("Mine", 8));
    const inFlight = { body: "Earlier", reply: Promise.resolve(snapshot("Earlier", 7)) };
    parkNotesDraft({ key: KEY, draft: draft(), api: apiWith(command), inFlight });
    await flushMicrotasks();
    expect(command).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ body: "Mine", expectedRevision: 7 }),
    );
    expect(take()).toEqual([]);
  });

  it("does not let an older confirmation retire newer text", async () => {
    const older = Promise.withResolvers<NotesSnapshot>();
    const slow = apiWith(() => older.promise);
    parkNotesDraft({ key: KEY, draft: draft(), api: slow, inFlight: null });
    parkNotesDraft({ key: KEY, draft: draft({ body: "Newer" }), api: null, inFlight: null });
    older.resolve(snapshot("Mine", 4));
    await flushMicrotasks();
    expect(take().map((entry) => entry.draft.body)).toEqual(["Newer"]);
  });

  it("never resends text that waits for the person's choice", () => {
    const command = vi.fn();
    const conflicted = draft({ recovery: "conflict" });
    parkNotesDraft({ key: KEY, draft: conflicted, api: apiWith(command), inFlight: null });
    expect(command).not.toHaveBeenCalled();
    expect(take()[0]?.draft.recovery).toBe("conflict");
  });

  it("hands over only the project's drafts the surface accepts", () => {
    parkNotesDraft({ key: KEY, draft: draft(), api: null, inFlight: null });
    expect(takeParkedNotesDrafts("env:other", () => true)).toEqual([]);
    expect(takeParkedNotesDrafts("env:project-notes", () => false)).toEqual([]);
    expect(take()).toHaveLength(1);
  });

  it("announces parked text and forgets everything on clear", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeParkedNotesDrafts(listener);
    parkNotesDraft({ key: KEY, draft: draft(), api: null, inFlight: null });
    clearParkedNotesDrafts();
    expect(listener.mock.calls).toEqual([["parked"], ["cleared"]]);
    expect(take()).toEqual([]);
    unsubscribe();
    clearParkedNotesDrafts();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
