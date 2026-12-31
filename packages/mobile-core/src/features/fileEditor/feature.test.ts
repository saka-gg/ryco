import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import {
  ProjectWriteFileError,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
} from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { fileEditorContract } from "./contract.ts";
import { fileEditorFeature } from "./feature.ts";
import { FILE_EDIT_MAX_CHARACTERS } from "./model.ts";

const path = "src/login.ts";
const cwd = "/work/trees/login";
const chat = {
  environmentId: STUDIO,
  editorId: "editor-1",
  threadId: "chat",
  projectId: null,
  path,
};
const project = {
  environmentId: STUDIO,
  editorId: "editor-2",
  threadId: null,
  projectId: "ryco",
  path,
};
const original: ProjectReadFileResult = {
  relativePath: path,
  version: "v1",
  contents: "one\n",
  lineEnding: "crlf",
  encoding: "utf8-bom",
};
const external: ProjectReadFileResult = {
  relativePath: path,
  version: "outside",
  contents: "from desktop\n",
  lineEnding: "lf",
  encoding: "utf8",
};

async function start() {
  let current = original;
  const readFile = vi.fn(async (_request: ProjectReadFileInput) => current);
  const writeFile = vi.fn(async (input: ProjectWriteFileInput): Promise<ProjectWriteFileResult> => {
    current = { ...current, contents: input.contents, version: "saved" };
    return { relativePath: input.relativePath, version: current.version };
  });
  const host = await startMachinesHost(fileEditorContract, fileEditorFeature, {
    start: (core) => core.composer.start(),
    api: { projects: { readFile, writeFile } },
  });
  for (const environmentId of [STUDIO, LAPTOP]) {
    host.addMachine(environmentId, environmentId, "owner");
    host.sync([thread("chat", { worktreePath: cwd })], { environmentId });
  }
  const changed = vi.fn();
  host.core.checkoutChanges.subscribe(changed);
  return {
    ...host,
    readFile,
    writeFile,
    changed,
    onDisk: (value: ProjectReadFileResult) => {
      current = value;
    },
  };
}

let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(async () => {
  host.dispose();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

type Ref = typeof fileEditorContract.topics.page.params.Type;

async function open(ref: Ref = chat) {
  const page = host.open("page", ref);
  const state = () => page.read().state;
  await eventually(() => expect(state().revision).toBeTruthy());
  const revision = state().revision;
  const change = (sequence: number, draft: string) => ({ ...ref, revision, sequence, draft });
  const edit = async (sequence: number, draft: string) => {
    expect((await host.run("edit", change(sequence, draft))).error).toBeUndefined();
    await eventually(() => expect(state()).toMatchObject({ sequence, draft }));
  };
  const reload = (confirmToken: string | null) =>
    host.run("reload", { ...ref, revision, confirmToken });
  return { state, revision, change, edit, reload, close: page.close };
}

describe("saving a workspace file", () => {
  it("uses the worktree, the original version, BOM and line endings, then invalidates only that checkout", async () => {
    const editor = await open();
    expect(host.readFile.mock.calls[0]?.[0]).toMatchObject({ cwd, relativePath: path });
    expect(editor.state()).toMatchObject({
      draft: original.contents,
      sequence: 0,
      dirty: false,
      canSave: false,
    });
    await editor.edit(1, "two\n");
    expect(editor.state()).toMatchObject({ dirty: true, canSave: true });
    const saved = await host.run("save", editor.change(1, "two\n"));
    expect(saved.error).toBeUndefined();
    await eventually(() => expect(editor.state().dirty).toBe(false));
    expect(host.writeFile).toHaveBeenCalledExactlyOnceWith({
      cwd,
      relativePath: path,
      contents: "two\n",
      expectedVersion: "v1",
      lineEnding: "crlf",
      encoding: "utf8-bom",
    });
    expect(host.changed).toHaveBeenCalledExactlyOnceWith(STUDIO, cwd);
    expect(editor.state()).toMatchObject({
      revision: editor.revision,
      draft: "two\n",
      saving: false,
      canSave: false,
    });
  });

  it("accepts the newest text with Save even before Edit, rejecting stale edits and conflicting copies at the same sequence", async () => {
    const editor = await open(project);
    expect(host.readFile.mock.calls[0]?.[0]).toMatchObject({
      cwd: "/work/ryco",
      relativePath: path,
    });
    await editor.edit(2, "latest");
    await host.run("edit", editor.change(1, "late reply"));
    await host.run("save", editor.change(2, "other copy"));
    await host.run("save", editor.change(1, "stale copy"));
    expect(host.writeFile).not.toHaveBeenCalled();
    expect(editor.state().draft).toBe("latest");
    expect((await host.run("save", editor.change(3, "last keystroke"))).error).toBeUndefined();
    expect(host.writeFile.mock.calls[0]?.[0]).toMatchObject({
      cwd: "/work/ryco",
      contents: "last keystroke",
    });
  });

  it("keeps typing during Save and uses the returned version on the next save", async () => {
    const editor = await open();
    const pending = Promise.withResolvers<ProjectWriteFileResult>();
    host.writeFile.mockReturnValueOnce(pending.promise);
    await editor.edit(1, "sent");
    const saving = host.run("save", editor.change(1, "sent"));
    await eventually(() => expect(editor.state().saving).toBe(true));
    await editor.edit(2, "sent plus more");
    expect(editor.state().canSave).toBe(false);
    await host.run("save", editor.change(2, "sent plus more"));
    expect(host.writeFile).toHaveBeenCalledTimes(1);
    host.onDisk({ ...original, contents: "sent", version: "v2" });
    pending.resolve({ relativePath: path, version: "v2" });
    expect((await saving).value).toEqual({ saved: true, dirty: true });
    await eventually(() => expect(editor.state().saving).toBe(false));
    expect(editor.state()).toMatchObject({
      draft: "sent plus more",
      dirty: true,
      canSave: true,
      revision: editor.revision,
      sequence: 2,
    });
    expect((await host.run("save", editor.change(2, "sent plus more"))).error).toBeUndefined();
    expect(host.writeFile.mock.calls[1]?.[0]).toMatchObject({
      expectedVersion: "v2",
      contents: "sent plus more",
    });
  });

  it("retains a draft that cannot be saved and allows a subsequent correction", async () => {
    const editor = await open();
    for (const [index, draft] of ["a\0b", "x".repeat(FILE_EDIT_MAX_CHARACTERS + 1)].entries()) {
      await editor.edit(index + 1, draft);
      expect(editor.state().canSave).toBe(false);
      await host.run("save", editor.change(index + 1, draft));
      expect(editor.state().draft).toBe(draft);
      expect(host.writeFile).not.toHaveBeenCalled();
    }
    await editor.edit(3, "corrected");
    expect(editor.state().canSave).toBe(true);
  });

  it("rejects a write reply whose version cannot guard another save", async () => {
    const editor = await open();
    host.writeFile.mockResolvedValueOnce({ relativePath: path, version: " v2 " });
    await editor.edit(1, "unsaved");
    const failed = await host.run("save", editor.change(1, "unsaved"));
    expect(failed.error?.code).toBe("failed");
    expect(editor.state()).toMatchObject({
      dirty: true,
      draft: "unsaved",
      revision: editor.revision,
    });
    expect(host.changed).not.toHaveBeenCalled();
  });

  it("keeps the exact draft and write guard on failure and never sends a diagnostic to the view", async () => {
    const editor = await open();
    host.writeFile.mockRejectedValueOnce(new Error("private diagnostic"));
    await editor.edit(1, "unsaved");
    const failed = await host.run("save", editor.change(1, "unsaved"));
    await eventually(() => expect(editor.state().saving).toBe(false));
    expect(editor.state()).toMatchObject({
      dirty: true,
      draft: "unsaved",
      revision: editor.revision,
    });
    expect(editor.state().error ?? failed.error).toBeTruthy();
    expect(JSON.stringify([editor.state(), failed])).not.toContain("private diagnostic");
    expect(host.changed).not.toHaveBeenCalled();
    await host.run("save", editor.change(1, "unsaved"));
    expect(host.writeFile.mock.calls[1]?.[0]?.expectedVersion).toBe("v1");
  });
});

describe("external changes and explicit discard", () => {
  it("detects a changed file on refresh without replacing a single typed character", async () => {
    const editor = await open();
    await editor.edit(1, "my edits ");
    host.onDisk(external);
    await host.run("refresh", chat);
    await eventually(() => expect(editor.state().conflict).toBeTruthy());
    expect(editor.state()).toMatchObject({
      revision: editor.revision,
      dirty: true,
      draft: "my edits ",
      latest: external.contents,
      canSave: false,
    });
    await host.run("save", editor.change(1, "my edits "));
    expect(host.writeFile).not.toHaveBeenCalled();
    const warning = editor.state().conflict;
    await i18n.select(resolveLocaleSelection("de", ["de"]));
    await eventually(() => expect(editor.state().conflict).not.toBe(warning));
    expect(editor.state().conflict).toBeTruthy();
    expect(editor.state().draft).toBe("my edits ");
  });

  it("keeps a rejected write for copying even if the server reports a conflict first", async () => {
    const editor = await open();
    await editor.edit(1, "mine");
    host.onDisk(external);
    host.writeFile.mockRejectedValueOnce(
      new ProjectWriteFileError({ message: "v1 rejected", reason: "conflict" }),
    );
    await host.run("save", editor.change(1, "mine"));
    await eventually(() => expect(editor.state().conflict).toBeTruthy());
    expect(editor.state()).toMatchObject({ draft: "mine", canSave: false, dirty: true });
    expect(host.writeFile.mock.calls[0]?.[0]?.expectedVersion).toBe("v1");
    expect(host.changed).not.toHaveBeenCalled();
  });

  it("only discards the edit explicitly confirmed and retires the old revision after successful reload", async () => {
    const editor = await open();
    await editor.edit(1, "mine");
    host.onDisk(external);
    const first = editor.state().discard?.token;
    expect(first).toBeTruthy();
    await editor.reload(null);
    expect(editor.state().draft).toBe("mine");
    await editor.edit(2, "mine too");
    await editor.reload(first ?? null);
    expect(editor.state().draft).toBe("mine too");
    const token = editor.state().discard?.token;
    expect(token).not.toBe(first);
    await editor.reload(token ?? null);
    await eventually(() => expect(editor.state().draft).toBe(external.contents));
    expect(editor.state()).toMatchObject({ dirty: false, conflict: null, discard: null });
    expect(editor.state().revision).not.toBe(editor.revision);
    await host.run("edit", editor.change(3, "stale"));
    await host.run("save", editor.change(3, "stale"));
    expect(editor.state().draft).toBe(external.contents);
    expect(host.writeFile).not.toHaveBeenCalled();
    await host.run("save", {
      ...chat,
      revision: editor.state().revision,
      sequence: 4,
      draft: "new",
    });
    expect(host.writeFile.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: external.version,
      encoding: "utf8",
      lineEnding: "lf",
    });
  });

  it("does not discard the draft if the confirmed read fails", async () => {
    const editor = await open();
    await editor.edit(1, "mine");
    host.readFile.mockRejectedValueOnce(new Error("unavailable"));
    await editor.reload(editor.state().discard?.token ?? null);
    expect(host.readFile).toHaveBeenCalledTimes(2);
    expect(editor.state()).toMatchObject({ draft: "mine", dirty: true, revision: editor.revision });
  });

  it("keeps edits made while a confirmed reload is still reading", async () => {
    const editor = await open();
    await editor.edit(1, "discard this");
    const pending = Promise.withResolvers<ProjectReadFileResult>();
    host.readFile.mockReturnValueOnce(pending.promise);
    const reloading = editor.reload(editor.state().discard?.token ?? null);
    await eventually(() => expect(host.readFile).toHaveBeenCalledTimes(2));
    await editor.edit(2, "keep this");
    pending.resolve(external);
    await reloading;
    await settle();
    expect(editor.state()).toMatchObject({
      draft: "keep this",
      dirty: true,
      revision: editor.revision,
    });
  });
});

describe("the editor belongs to one open file", () => {
  it("refuses a revision from another copy, path or editor, including one that closed", async () => {
    const first = await open();
    await first.edit(1, "my first copy");
    const other = await open({ ...chat, editorId: "also-open" });
    const initial = first.change(2, "incorrect");
    for (const fields of [
      { ...initial, path: "src/other.ts" },
      { ...initial, environmentId: LAPTOP },
      { ...initial, projectId: "ryco", threadId: null },
      { ...initial, editorId: "also-open" },
      { ...initial, revision: other.revision },
    ]) {
      await host.run("edit", fields);
      await host.run("save", fields);
    }
    expect(first.state().draft).toBe("my first copy");
    expect(other.state().draft).toBe(original.contents);
    first.close();
    await host.run("save", initial);
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("retains the draft when its checkout moves but cannot save it to the new location", async () => {
    const editor = await open();
    await editor.edit(1, "checkout A only");
    host.sync([thread("chat", { worktreePath: "/work/trees/other" })]);
    await eventually(() => expect(editor.state().canSave).toBe(false));
    await host.run("save", editor.change(1, "checkout A only"));
    expect(host.writeFile).not.toHaveBeenCalled();
    expect(editor.state()).toMatchObject({ dirty: true, draft: "checkout A only" });
  });

  it("never writes to a cached checkout after the connection drops", async () => {
    const editor = await open();
    await editor.edit(1, "unsaved");
    host.goOffline(STUDIO);
    await eventually(() => expect(editor.state().canSave).toBe(false));
    await host.run("save", editor.change(1, "unsaved"));
    expect(editor.state()).toMatchObject({ dirty: true, draft: "unsaved" });
    expect(host.writeFile).not.toHaveBeenCalled();
    const cached = host.open("page", project);
    expect(cached.read().state.canSave).toBe(false);
    await settle();
    expect(host.readFile).toHaveBeenCalledTimes(1);
  });

  it("cannot treat an old connection's write acknowledgement as a saved draft", async () => {
    const editor = await open();
    const pending = Promise.withResolvers<ProjectWriteFileResult>();
    host.writeFile.mockReturnValueOnce(pending.promise);
    await editor.edit(1, "sent");
    const saving = host.run("save", editor.change(1, "sent"));
    await eventually(() => expect(host.writeFile).toHaveBeenCalledTimes(1));
    host.setConnected(STUDIO, false);
    await settle();
    host.setConnected(STUDIO, true);
    pending.resolve({ relativePath: path, version: "old-connection" });
    expect((await saving).error).toBeTruthy();
    await eventually(() => expect(editor.state().saving).toBe(false));
    expect(editor.state()).toMatchObject({ draft: "sent", dirty: true });
    expect(host.changed).not.toHaveBeenCalled();
  });

  it("keeps active unsaved text when clearing the cache and removes it when forgetting the machine", async () => {
    const editor = await open();
    await editor.edit(1, "only on this phone");
    const token = editor.state().discard?.token;
    expect(token).toBeTruthy();
    await host.core.savedContent.clearEnvironment(STUDIO);
    await settle();
    expect(editor.state()).toMatchObject({
      draft: "only on this phone",
      dirty: true,
      sequence: 1,
      revision: editor.revision,
      discard: { token },
    });
    await purgeEnvironmentDeviceData(STUDIO);
    await settle();
    expect(editor.state()).toMatchObject({
      draft: null,
      latest: null,
      discard: null,
      revision: null,
    });
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("clears the right machine's private draft on purge and ignores a read already on the way", async () => {
    const editor = await open();
    await editor.edit(1, "private");
    const pending = Promise.withResolvers<ProjectReadFileResult>();
    host.readFile.mockReturnValueOnce(pending.promise);
    const refresh = host.run("refresh", chat);
    await eventually(() => expect(host.readFile).toHaveBeenCalledTimes(2));
    await purgeEnvironmentDeviceData(LAPTOP);
    expect(editor.state().draft).toBe("private");
    await purgeEnvironmentDeviceData(STUDIO);
    pending.resolve(external);
    await refresh;
    await settle();
    expect(editor.state()).toMatchObject({
      draft: null,
      latest: null,
      revision: null,
      discard: null,
    });
    await host.run("save", editor.change(1, "private"));
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("rechecks the machine's role before a save", async () => {
    const editor = await open(project);
    await editor.edit(1, "not authorized");
    host.setConnected(STUDIO, true, "client");
    await eventually(() => expect(editor.state().canSave).toBe(false));
    await host.run("save", editor.change(1, "not authorized"));
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("hides both sides of a comparison and the discard prompt on loss of read permission", async () => {
    const editor = await open();
    await editor.edit(1, "local copy");
    host.onDisk(external);
    await host.run("refresh", chat);
    await eventually(() => expect(editor.state().latest).toBe(external.contents));
    expect(editor.state().discard?.token).toBeTruthy();
    host.setConnected(STUDIO, true, "client");
    await settle();
    expect(editor.state()).toMatchObject({
      draft: null,
      latest: null,
      discard: null,
      revision: null,
      canSave: false,
    });
    await host.run("save", editor.change(1, "local copy"));
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("does not ask for paths outside the checkout or malformed paths", async () => {
    for (const unsafe of ["../outside", "/outside", "bad\0name", ""]) {
      const page = host.open("page", { ...chat, path: unsafe });
      expect(page.read().state).toMatchObject({ revision: null, canSave: false, draft: null });
      page.close();
    }
    await settle();
    expect(host.readFile).not.toHaveBeenCalled();
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("blocks unsafe or incomplete reads before seeding an editable draft", async () => {
    const invalid: ProjectReadFileResult[] = [
      { ...original, contents: "not\0text" },
      { ...original, contents: "x".repeat(FILE_EDIT_MAX_CHARACTERS + 1) },
      { ...original, version: "" },
      { ...original, lineEnding: "mixed" },
      { ...original, unchanged: true, contents: "" },
      { ...original, relativePath: "elsewhere" },
    ];
    for (const result of invalid) {
      host.readFile.mockResolvedValueOnce(result);
      const page = host.open("page", chat);
      await eventually(() => expect(page.read().state.loading).toBe(false));
      expect(page.read().state.problem ?? page.read().state.error).toBeTruthy();
      expect(page.read().state.canSave).toBe(false);
      page.close();
    }
    expect(host.writeFile).not.toHaveBeenCalled();
  });
});
