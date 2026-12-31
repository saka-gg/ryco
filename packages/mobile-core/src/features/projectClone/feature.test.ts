import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { ProjectImportStartInput } from "@ryco/contracts/project-copy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { projectCloneContract } from "./contract.ts";
import { projectCloneFeature } from "./feature.ts";

const form = {
  environmentId: LAPTOP,
  remoteUrl: "https://git.example.org/team/notes.git",
  parent: "/work/repos",
};
const edit = { ...form, destination: "/work/repos/notes" };

async function start() {
  const pathHints = vi.fn(async () => ({
    homeDirectory: "/home/dev",
    pathSeparator: "/",
    defaultProjectDirectory: "/home/dev/Code",
    defaultProjectDirectorySource: "setting",
    codeRoots: [],
    workspaceAccessRoot: null,
  }));
  const importStart = vi.fn(
    async ({ importId, projectId, title, destinationPath }: ProjectImportStartInput) => ({
      importId,
      projectId,
      title,
      destinationPath,
      status: "running",
    }),
  );
  const host = await startMachinesHost(projectCloneContract, projectCloneFeature, {
    api: { projects: { importStart, pathHints } },
  });
  const track = vi.spyOn(host.core.copies.manager, "trackProjectImport").mockResolvedValue({
    copyId: "tracked",
    done: Promise.withResolvers<never>().promise,
  });
  // The first connected machine lacks project import support. It must never be a fallback.
  host.addMachine(STUDIO, "Studio");
  host.addMachine(LAPTOP, "Laptop", "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, projectCopy: true },
    },
  }));
  host.sync([]);
  host.sync([], { environmentId: LAPTOP, projects: [] });
  return { ...host, importStart, pathHints, track };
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

describe("adding a repository on the chosen machine", () => {
  it("previews the folder without echoing the address, then follows the accepted import", async () => {
    const page = host.open("form", { ...form, remoteUrl: ` ${form.remoteUrl} ` });
    await eventually(() => expect(page.read().state.canStart).toBe(true));
    expect(page.read().state).toMatchObject({
      machine: "Laptop",
      parent: form.parent,
      destination: edit.destination,
      unavailable: null,
      problem: null,
    });
    expect(JSON.stringify(page.read())).not.toContain(form.remoteUrl);
    expect(host.importStart).not.toHaveBeenCalled();
    const result = await host.run("start", { ...edit, remoteUrl: ` ${form.remoteUrl} ` });
    expect(result.error).toBeUndefined();
    expect(host.importStart).toHaveBeenCalledTimes(1);
    const input = host.importStart.mock.calls[0]?.[0];
    expect(input).toMatchObject({
      title: "notes",
      destinationPath: edit.destination,
      source: { kind: "clone", remoteUrl: form.remoteUrl, remoteName: "origin" },
      settings: null,
      setup: null,
      followUpThread: null,
      origin: { kind: "user" },
      projectId: expect.any(String),
      importId: expect.any(String),
    });
    expect(host.track).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "clone",
        environmentId: LAPTOP,
        projectId: input?.projectId,
        importId: input?.importId,
        title: "notes",
      }),
    );
    expect(result.value).toEqual({
      environmentId: LAPTOP,
      projectId: input?.projectId,
      copyId: "tracked",
    });
    expect(host.commands()).toHaveLength(0);
  });

  it("uses the selected machine's initial folder", async () => {
    const page = host.open("form", { ...form, parent: null });
    await eventually(() =>
      expect(page.read().state).toMatchObject({
        parent: "/home/dev/Code",
        destination: "/home/dev/Code/notes",
        canStart: true,
      }),
    );
  });

  it("uses the parent's separator for SSH and switches language without starting an import", async () => {
    const page = host.open("form", {
      ...form,
      parent: "C:\\Code",
      remoteUrl: "git@git.example.org:team/notes.git",
    });
    await eventually(() => expect(page.read().state.destination).toBe("C:\\Code\\notes"));
    expect(page.read().state.action).toBe("Clone to Laptop");
    await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
    await eventually(() => expect(page.read().state.title).toBe("Repository klonen"));
    expect(page.read().state.action).toBe("Auf Laptop klonen");
    expect(page.read().state.canStart).toBe(true);
    expect(host.importStart).not.toHaveBeenCalled();
  });

  it("rejects bad remotes before the machine sees them, even for a forged Start", async () => {
    for (const remoteUrl of [
      "",
      "https://user:fixture-only@git.example.org/team/notes.git",
      "file:///work/team/notes.git",
      "https://fixture-only@git.example.org/team/notes.git",
      "https://git.example.org/team/notes.git?fixture-only",
      "ssh://git@git.example.org/team/notes.git#fixture-only",
      "https://git.example.org",
      "git@git.example.org:/",
      "git@git.example.org:team/..",
      "team/notes",
      "https://git.example.org/team/notes\n.git",
    ]) {
      const page = host.open("form", { ...form, remoteUrl });
      expect(page.read().state.canStart).toBe(false);
      const answer = await host.run("start", { ...edit, remoteUrl });
      expect(answer.error).toBeDefined();
      expect(JSON.stringify([page.read().state, answer])).not.toContain("fixture-only");
      page.close();
    }
    expect(host.importStart).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
  });

  it("refuses relative folders and a destination left over from a different address or parent", async () => {
    for (const change of [
      { parent: "relative", destination: "relative/notes" },
      { parent: "/work/other" },
      { remoteUrl: "ssh://git@git.example.org/team/other.git" },
    ]) {
      expect((await host.run("start", { ...edit, ...change })).error).toBeDefined();
    }
    expect(host.importStart).not.toHaveBeenCalled();
  });

  it("will not switch away from an unsupported machine", async () => {
    const page = host.open("form", { ...form, environmentId: STUDIO });
    expect(page.read().state.canStart).toBe(false);
    expect(page.read().state.unavailable).toBeTruthy();
    expect((await host.run("start", { ...edit, environmentId: STUDIO })).error).toBeDefined();
    expect(host.importStart).not.toHaveBeenCalled();
  });

  it("refuses a previously valid clone after the machine's shell becomes a cached list", async () => {
    const page = host.open("form", form);
    await eventually(() => expect(page.read().state.canStart).toBe(true));
    host.goOffline(LAPTOP);
    await eventually(() => expect(page.read().state.canStart).toBe(false));
    expect((await host.run("start", edit)).error).toBeDefined();
    expect(host.importStart).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
  });

  it("rechecks the accepted shell if the same client reconnects during setup", async () => {
    const loaded = Promise.withResolvers<boolean>();
    const load = vi.spyOn(host.core.copies, "whenLoaded").mockReturnValueOnce(loaded.promise);
    const first = host.run("start", edit);
    await eventually(() => expect(load).toHaveBeenCalled());
    host.setConnected(LAPTOP, true);
    loaded.resolve(true);
    expect((await first).error?.code).toBe("failed");
    expect(host.importStart).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
    expect((await host.run("start", edit)).error).toBeUndefined();
  });

  it("honors cancellation while loading previous copies", async () => {
    const loaded = Promise.withResolvers<boolean>();
    vi.spyOn(host.core.copies, "whenLoaded").mockReturnValueOnce(loaded.promise);
    const controller = new AbortController();
    const start = projectCloneFeature(host.core).commands.start!;
    const pending = start(edit, { signal: controller.signal });
    controller.abort();
    loaded.resolve(true);
    await expect(pending).rejects.toMatchObject({ code: "failed" });
    expect(host.importStart).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
  });

  it("does not start a second import while the first tap waits for the machine", async () => {
    const accepted = Promise.withResolvers<void>();
    host.importStart.mockImplementationOnce(
      async ({ importId, projectId, title, destinationPath }) => {
        await accepted.promise;
        return { importId, projectId, title, destinationPath, status: "running" };
      },
    );
    const page = host.open("form", form);
    const first = host.run("start", edit);
    await eventually(() => expect(host.importStart).toHaveBeenCalledTimes(1));
    await eventually(() =>
      expect(page.read().state).toMatchObject({ busy: true, canStart: false }),
    );
    const second = host.run("start", edit);
    expect(host.track).not.toHaveBeenCalled();
    accepted.resolve();
    const results = await Promise.all([first, second]);
    expect(results[0].error).toBeUndefined();
    expect(results[1].error?.code).toBe("failed");
    await eventually(() => expect(page.read().state.busy).toBe(false));
    expect(host.importStart).toHaveBeenCalledTimes(1);
    expect(host.track).toHaveBeenCalledTimes(1);
  });

  it("keeps the machine's raw error and remote out of the reply and releases the busy state", async () => {
    host.importStart.mockRejectedValueOnce(new Error(`Could not read ${form.remoteUrl}`));
    const result = await host.run("start", edit);
    expect(result.error).toBeDefined();
    expect(JSON.stringify(result)).not.toContain(form.remoteUrl);
    expect(host.track).not.toHaveBeenCalled();
    expect((await host.run("start", edit)).error).toBeUndefined();
  });

  it("does not silently restart an accepted import when tracking it fails", async () => {
    host.track.mockRejectedValueOnce(new Error("Unavailable"));
    const result = await host.run("start", edit);
    expect(result.error?.code).toBe("tracking");
    expect(host.importStart).toHaveBeenCalledTimes(1);
    expect(host.track).toHaveBeenCalledTimes(1);
  });
});
