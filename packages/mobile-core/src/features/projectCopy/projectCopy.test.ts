import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import {
  createProjectCopyJobRecord,
  type ProjectCopyJobRecord,
  type ProjectCopyOutcome,
  type ProjectCopyProgress,
  type StartProjectCopyInput,
} from "@ryco/client-runtime/projectCopy";
import type { ProjectCopyRuntime } from "@ryco/client-runtime/projectCopy/manager";
import type { ServerConfig } from "@ryco/contracts";
import type { EnvironmentId } from "@ryco/contracts/base-schemas";
import { ProjectId } from "@ryco/contracts/base-schemas";
import { ProjectImportId } from "@ryco/contracts/project-copy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, project, startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { projectCopyContract } from "./contract.ts";
import { projectCopyFeature } from "./feature.ts";
import { createPhoneCopies } from "./phoneCopies.ts";

const PAGE = {
  environmentId: STUDIO,
  projectId: "ryco",
  targetEnvironmentId: null,
  copyId: null,
  resumeCopyId: null,
};
const RECORDS = "ryco.projectCopy.records";
const HINTS = {
  homeDirectory: "/Users/ada",
  pathSeparator: "/",
  defaultProjectDirectory: "/Users/ada/Code",
  defaultProjectDirectorySource: "setting",
  codeRoots: [],
  workspaceAccessRoot: null,
};
const INSPECTION = {
  projectId: "ryco",
  repository: {
    rootPath: "/Users/ada/Code/app",
    isGitRepository: true,
    branch: "main",
    headOid: "a".repeat(40),
    isDetached: false,
    remotes: [{ name: "origin", url: "git@github.com:ada/app.git" }],
    primaryRemoteName: "origin",
    cloneRemoteName: "origin",
    canonicalKey: "github.com/ada/app",
    isShallow: false,
    hasSubmodules: false,
    usesLfs: false,
  },
  pushedState: { headOnRemote: false, upstreamBranch: "origin/main", unpushedCommitCount: 2 },
  workingTree: {
    trackedChangeCount: 1,
    untrackedCount: 2,
    hasConflicts: false,
    ignoredCandidates: [],
  },
  settings: {
    title: "ryco",
    scripts: [
      {
        id: "setup",
        name: "Setup",
        command: "bun install",
        icon: "configure",
        runOnWorktreeCreate: true,
      },
    ],
    customSystemPrompt: null,
    preferredRemoteName: "origin",
    projectMetadataDir: ".ryco",
    hasCustomAvatar: false,
    overrides: {},
    relativeRootInRepository: "",
  },
  estimates: ["commits-bundle", "repository-bundle", "changes-patch"].map((kind) => ({
    kind,
    estimatedBytes: 1_000,
    skippedReason: null,
  })),
};

const projects = {
  readIcon: vi.fn(),
  exportInspect: vi.fn(),
  pathHints: vi.fn(),
  previewDestination: vi.fn(),
  checkRemoteAccess: vi.fn(),
};
let host: Awaited<ReturnType<typeof start>>;

const able = (config: ServerConfig): ServerConfig => ({
  ...config,
  environment: {
    ...config.environment,
    capabilities: { ...config.environment.capabilities, projectCopy: true },
  },
});

/** A copy that goes as far as the test says. */
interface Run {
  readonly input: StartProjectCopyInput;
  report(progress: Partial<ProjectCopyProgress>): void;
  end(progress: Partial<ProjectCopyProgress>, outcome?: Partial<ProjectCopyOutcome>): void;
}

function fakeRuntime() {
  const runs: Run[] = [];
  const io: Partial<ReturnType<ProjectCopyRuntime["createIo"]>> = {
    dispose: () => undefined,
    uuid: () => crypto.randomUUID(),
  };
  const runtime: ProjectCopyRuntime = {
    startProjectCopy: (input) => {
      const record =
        input.resume ??
        input.restartOf ??
        recordOf(input.copyId ?? "copy", input.plan?.target.environmentId ?? LAPTOP);
      let progress: ProjectCopyProgress = {
        copyId: record.copyId,
        phase: "acquire",
        uploadedBytes: 0,
        totalBytes: 0,
        importSnapshot: null,
        canCloseClient: false,
        error: null,
      };
      const done = Promise.withResolvers<ProjectCopyOutcome>();
      const run: Run = {
        input,
        report: (next) => {
          progress = { ...progress, ...next };
          input.onProgress?.(progress);
        },
        end: (next, outcome) => {
          run.report(next);
          done.resolve({ progress, record, project: null, ...outcome });
        },
      };
      runs.push(run);
      input.onRecord?.(record);
      input.onProgress?.(progress);
      return {
        copyId: record.copyId,
        getProgress: () => progress,
        done: done.promise,
        // Once accepted, only the machine cancels, and here it never answers.
        cancel: () => {
          if (!progress.canCloseClient) run.end({ phase: "cancelled" });
        },
        detach: () => {
          if (progress.canCloseClient) run.end({});
        },
      };
    },
    projectCopyPlanWithSendFiles: (plan) => plan,
    createIo: () => io as ReturnType<ProjectCopyRuntime["createIo"]>,
    callNodeWithLease: () => Promise.reject(new Error("Not here.")),
    callNodeToRead: () => Promise.reject(new Error("Not here.")),
  };
  return { runs, runtime };
}

const recordOf = (copyId: string, targetEnvironmentId: EnvironmentId): ProjectCopyJobRecord =>
  createProjectCopyJobRecord({
    copyId,
    at: Date.now(),
    sourceEnvironmentId: STUDIO,
    sourceProjectId: ProjectId.make("ryco"),
    targetEnvironmentId,
    projectId: ProjectId.make("copied"),
    importId: ProjectImportId.make(crypto.randomUUID()),
  });

async function start(storage = new Map<string, string>()) {
  const copy = fakeRuntime();
  const started = await startMachinesHost(projectCopyContract, projectCopyFeature, {
    storage,
    api: { projects },
    start: (core) => {
      core.copies.manager.setProjectCopyRuntimeForTests(copy.runtime);
      return core.copies.start();
    },
  });
  started.addMachine(STUDIO, "Studio", "owner", able);
  started.addMachine(LAPTOP, "Laptop", "owner", able);
  started.sync([], { projects: [project("ryco", "ryco")] });
  started.sync([], { environmentId: LAPTOP, projects: [] });
  return { ...started, runs: copy.runs };
}

/** The page once the machines said everything Start needs. */
async function readyPage(params: typeof PAGE = PAGE) {
  const page = host.open("page", params);
  await eventually(() => expect(page.read().state.form?.canStart).toBe(true));
  return page;
}
const notice = () => host.open("notice", {});

/** Add Project already started this clone on the machine. The phone follows its import by ID. */
async function trackClone() {
  const projectId = ProjectId.make("new-checkout");
  const importId = ProjectImportId.make(crypto.randomUUID());
  await host.core.copies.whenLoaded();
  const tracked = await host.core.copies.manager.trackProjectImport({
    environmentId: LAPTOP,
    projectId,
    importId,
    title: "Roadmap",
    action: "clone",
    sourceRef: null,
  });
  const params = { ...PAGE, environmentId: LAPTOP, projectId, copyId: tracked.copyId };
  return { tracked, params, importId };
}

beforeEach(async () => {
  projects.exportInspect.mockReset().mockResolvedValue(INSPECTION);
  projects.pathHints.mockReset().mockResolvedValue(HINTS);
  projects.previewDestination.mockReset().mockImplementation(async ({ path }) => ({
    resolvedPath: path,
    state: "available",
    existingProjectId: null,
    existingRepositoryCanonicalKey: null,
    suggestedPath: null,
    detail: null,
  }));
  projects.checkRemoteAccess
    .mockReset()
    .mockResolvedValue({ reachable: true, alternateRemoteUrl: null, detail: null });
  host = await start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
});

describe("copying a project to another machine", () => {
  it("suggests the same folder there and says what comes along", async () => {
    const page = await readyPage();
    expect(page.read()).toMatchObject({
      state: {
        title: "Copy ryco",
        form: {
          from: "From Studio",
          folder: { path: "~/Code/app", isProblem: false, suggested: null },
          setup: { command: "bun install" },
          followUp: null,
          start: "Copy to Laptop",
        },
        progress: null,
      },
      lists: {
        targets: [{ id: LAPTOP, label: "Laptop", enabled: true, selected: true }],
        modes: [{ id: "clone", selected: true }, { id: "send-files" }],
        bring: [
          { id: "commits", on: true },
          { id: "changes", on: true },
          { id: "settings", on: true },
        ],
      },
    });
  });

  it("rewords the form, progress, and notice without repeating a read or a copy", async () => {
    projects.pathHints.mockResolvedValue({ ...HINTS, defaultProjectDirectory: "/Users/ada/dev" });
    const page = await readyPage();
    const bar = notice();
    const reads = projects.exportInspect.mock.calls.length;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await eventually(() =>
        expect(page.read().state.form).toMatchObject({
          start: "Auf Laptop kopieren",
          status:
            "+ 3 offene Änderungen · 2 lokale Commits · Einstellungen · führt bun install aus",
          folder: { tag: "Neuer Ordner" },
        }),
      );
      const note = page.read().state.form?.folder?.note ?? [];
      expect(note.map((segment) => segment.text).join("")).toBe(
        "Auf Laptop gibt es ~/Code nicht. Ryco verwendet deshalb ~/dev.",
      );
      expect(note.filter((segment) => segment.mono).map((segment) => segment.text)).toEqual([
        "~/Code",
        "~/dev",
      ]);
      expect(projects.exportInspect).toHaveBeenCalledTimes(reads);
      await host.run("setSetupCommand", { ...PAGE, command: " " });
      await eventually(() =>
        expect(page.read().state.form).toMatchObject({
          canStart: false,
          status: "Gib den Setup-Befehl ein oder deaktiviere das Setup.",
        }),
      );
      await host.run("setSetupCommand", { ...PAGE, command: "make" });
      await host.run("start", PAGE);
      await eventually(() =>
        expect(page.read().state.progress).toMatchObject({
          heading: "ryco wird auf Laptop kopiert",
          detail: "Verbindung zu Laptop wird aufgebaut …",
          footer: "Lass Ryco geöffnet, bis Laptop mit dem Kopieren beginnt.",
        }),
      );
      expect(page.read().lists.steps.find((step) => step.id === "setup")?.label).toEqual([
        { text: "make", mono: true },
        { text: " ausführen", mono: false },
      ]);
      host.runs[0]?.report({
        phase: "upload",
        uploadedBytes: 1572864,
        totalBytes: 2 * 1024 * 1024,
      });
      await eventually(() => expect(page.read().state.progress?.detail).toContain("1,5 von 2 MB"));
      page.close();
      await eventually(() =>
        expect(bar.read().state.notice?.title).toBe("ryco wird auf Laptop kopiert"),
      );
      await i18n.select(resolveLocaleSelection("en", []));
      await eventually(() => expect(bar.read().state.notice?.title).toBe("Copying ryco to Laptop"));
      expect(host.runs).toHaveLength(1);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("keeps a nonempty destination blocked in German", async () => {
    projects.previewDestination.mockResolvedValue({
      resolvedPath: "/srv/app",
      state: "exists-not-empty",
      existingProjectId: null,
      existingRepositoryCanonicalKey: null,
      suggestedPath: null,
      detail: null,
    });
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      const page = host.open("page", PAGE);
      await eventually(() =>
        expect(page.read().state.form).toMatchObject({
          canStart: false,
          status: "Der Ordner ist nicht leer.",
          folder: { isProblem: true, note: [{ text: "Der Ordner ist nicht leer." }] },
        }),
      );
      await host.run("start", PAGE);
      expect(host.runs).toHaveLength(0);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("asks the machine about the folder that was typed, and holds what it cannot take", async () => {
    const page = await readyPage();
    projects.previewDestination.mockResolvedValue({
      resolvedPath: "/srv/app",
      state: "exists-not-empty",
      existingProjectId: null,
      existingRepositoryCanonicalKey: null,
      suggestedPath: null,
      detail: null,
    });
    await host.run("setParent", { ...PAGE, path: "/srv" });
    await eventually(() =>
      expect(page.read().state.form).toMatchObject({
        folder: { path: "/srv/app", isProblem: true },
        canStart: false,
      }),
    );
    expect(projects.previewDestination).toHaveBeenLastCalledWith({ path: "/srv/app" });
  });

  it("shows what a machine could not answer, and asks it again", async () => {
    projects.exportInspect.mockRejectedValueOnce(new Error("The disk is busy."));
    const page = host.open("page", PAGE);
    await eventually(() =>
      expect(page.read().state.form).toMatchObject({ statusIsProblem: true, canStart: false }),
    );
    expect(page.read().state.form?.status).toContain("The disk is busy.");
    await host.run("checkAgain", PAGE);
    await eventually(() => expect(page.read().state.form?.canStart).toBe(true));
  });

  it("starts with what was chosen, and shows how far it is", async () => {
    const page = await readyPage();
    await host.run("setOption", { ...PAGE, option: "changes", on: false });
    await host.run("setSetupCommand", { ...PAGE, command: "make" });
    await host.run("start", PAGE);
    await eventually(() => expect(page.read().state.progress?.cancel).toBe("Cancel copy"));
    expect(host.runs[0]?.input.plan).toMatchObject({
      destinationPath: "/Users/ada/Code/app",
      choices: { mode: "clone", bringCommits: true, bringChanges: false },
      setup: { command: "make" },
    });
    host.runs[0]?.end(
      { phase: "failed", error: { code: "remote-unreachable", message: "No route.", retry: null } },
      {},
    );
    await eventually(() => expect(page.read().state.progress?.hasFailed).toBe(true));
    expect(page.read().state.progress).toMatchObject({ cancel: null, done: "Done" });
  });

  it("goes back to the form, with what was filled in, when it is cancelled", async () => {
    const page = await readyPage();
    await host.run("setSetupCommand", { ...PAGE, command: "make" });
    await host.run("start", PAGE);
    await eventually(() => expect(page.read().state.progress).not.toBeNull());
    await host.run("cancel", PAGE);
    await eventually(() =>
      expect(page.read().state.form).toMatchObject({
        notice: { discard: null },
        setup: { command: "make" },
        canStart: true,
      }),
    );
  });

  it("keeps a cancelled clone on its progress page when there was no copy form", async () => {
    const { tracked, params } = await trackClone();
    const page = host.open("page", params);
    const run = host.runs[0]!;
    run.report({ phase: "import", canCloseClient: true });
    expect(page.read().state).toMatchObject({ title: "Clone Roadmap", form: null, missing: null });
    await host.run("cancel", params);
    run.end({ phase: "cancelled", canCloseClient: true });
    await tracked.done;
    await eventually(() =>
      expect(page.read().state).toMatchObject({
        form: null,
        missing: null,
        progress: {
          heading: "Stopped cloning Roadmap",
          detail: "Laptop cancelled the clone.",
          done: "Done",
          cancel: null,
          retry: null,
          project: null,
        },
      }),
    );
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await eventually(() =>
        expect(page.read().state.progress).toMatchObject({
          heading: "Klonen von Roadmap gestoppt",
          done: "Fertig",
        }),
      );
    } finally {
      await i18n.select(previous);
    }
    expect(projects.exportInspect).not.toHaveBeenCalled();
  });

  it("resumes a tracked clone by its accepted import ID, then opens the new project", async () => {
    const { tracked, params, importId } = await trackClone();
    const page = host.open("page", params);
    host.runs[0]!.end({
      phase: "failed",
      canCloseClient: true,
      error: { code: "node-unavailable", message: "Offline", retry: "resume" },
    });
    await tracked.done;
    await eventually(() => expect(page.read().state.progress?.retry).toBe("Resume"));
    await host.run("retry", params);
    expect(host.runs).toHaveLength(2);
    const resumed = host.runs[1]!;
    expect(resumed.input).toMatchObject({
      plan: null,
      resume: { copyId: tracked.copyId, importId, projectId: params.projectId, stage: "importing" },
    });
    const project = { environmentId: LAPTOP, projectId: params.projectId };
    resumed.end({ phase: "done" }, { project: { ...project, workspaceRoot: null, warnings: [] } });
    await eventually(() =>
      expect(page.read().state.progress).toMatchObject({
        heading: "Roadmap is ready on Laptop",
        retry: null,
        project,
      }),
    );
    expect(projects.exportInspect).not.toHaveBeenCalled();
  });

  it("tells how a copy goes once its page is closed, and opens it again", async () => {
    const bar = notice();
    const opening = host.open("opening", {});
    const page = await readyPage();
    await host.run("start", PAGE);
    await eventually(() => expect(page.read().state.progress).not.toBeNull());
    expect(bar.read().state.notice).toBeNull();
    page.close();
    await eventually(() =>
      expect(bar.read().state.notice).toMatchObject({ kind: "running", primary: "Show" }),
    );
    const copyId = bar.read().state.notice?.copyId;
    await host.run("runNotice", { copyId, action: "primary" });
    await eventually(() =>
      expect(opening.read().state.page).toMatchObject({ projectId: "ryco", copyId }),
    );
  });

  it("hands a copy to the notice when its page closed before it began", async () => {
    const bar = notice();
    const page = await readyPage();
    const started = host.run("start", PAGE);
    page.close();
    await started;
    await eventually(() => expect(bar.read().state.notice).toMatchObject({ kind: "running" }));
    // The next page is a new one.
    expect((await readyPage()).read().state.progress).toBeNull();
  });

  it("reads nothing for a page that is closed", async () => {
    const page = await readyPage();
    page.close();
    await settle();
    projects.exportInspect.mockClear();
    projects.previewDestination.mockClear();
    await host.run("setParent", { ...PAGE, path: "/srv" });
    await settle();
    expect(projects.exportInspect).not.toHaveBeenCalled();
    expect(projects.previewDestination).not.toHaveBeenCalled();
  });

  it("offers a copy that stopped with the app, and goes on with its ids", async () => {
    host.dispose();
    const record = recordOf("stopped", LAPTOP);
    const stored = { ...record, stage: "upload", destinationPath: "/Users/ada/Code/app" };
    host = await start(new Map([[RECORDS, JSON.stringify([stored])]]));
    const bar = notice();
    const opening = host.open("opening", {});
    await eventually(() =>
      expect(bar.read().state.notice).toMatchObject({ copyId: "stopped", kind: "stopped" }),
    );
    await host.run("runNotice", { copyId: "stopped", action: "primary" });
    await eventually(() =>
      expect(opening.read().state.page).toMatchObject({ resumeCopyId: "stopped" }),
    );
    const params = { ...PAGE, targetEnvironmentId: LAPTOP, resumeCopyId: "stopped" };
    const page = host.open("page", params);
    await eventually(() => expect(page.read().state.form?.canStart).toBe(true));
    expect(page.read().state.form?.notice?.discard).toBe("Discard it and start over");
    await host.run("start", params);
    await eventually(() => expect(host.runs[0]?.input.resume?.copyId).toBe("stopped"));
  });

  it("ends and forgets the copies of a machine that was removed", async () => {
    await readyPage();
    await host.run("start", PAGE);
    await eventually(() => expect(host.storage.get(RECORDS)).toContain(LAPTOP));
    host.core.copies.forgetEnvironment(LAPTOP);
    await eventually(() => expect(host.storage.get(RECORDS)).toBe("[]"));
  });

  it("forgets a copy that the removed machine was already working on", async () => {
    await readyPage();
    await host.run("start", PAGE);
    await eventually(() => expect(host.runs).toHaveLength(1));
    host.runs[0]?.report({ phase: "import", canCloseClient: true });
    host.core.copies.forgetEnvironment(LAPTOP);
    await eventually(() => expect(host.storage.get(RECORDS)).toBe("[]"));
    expect(notice().read().state.notice).toBeNull();
  });

  it("forgets a machine removed before the stored copies were read", async () => {
    await readyPage();
    await host.run("start", PAGE);
    await eventually(() => expect(host.storage.get(RECORDS)).toContain(LAPTOP));
    // A copy between two other machines stays.
    const [record] = JSON.parse(host.storage.get(RECORDS)!) as [ProjectCopyJobRecord];
    const other = { ...record, copyId: "other", targetEnvironmentId: "mini" };
    host.storage.set(RECORDS, JSON.stringify([record, other]));
    const { kv } = host.core.platform;
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const later = createPhoneCopies({
      platform: {
        ...host.core.platform,
        kv: { ...kv, getItem: (key) => slow.then(() => kv.getItem(key)) },
      },
      apis: host.core.composer.services.apis,
      copyNodes: host.core.copyNodes,
    });
    const loaded = later.whenLoaded();
    later.forgetEnvironment(LAPTOP);
    answer();
    await loaded;
    expect(later.manager.store.getState().records).toMatchObject([{ copyId: "other" }]);
    await eventually(() => expect(host.storage.get(RECORDS)).toBe(JSON.stringify([other])));
  });

  it("says so when the project is gone", () => {
    const page = host.open("page", { ...PAGE, projectId: "gone" });
    expect(page.read().state).toMatchObject({ form: null, missing: { title: expect.any(String) } });
  });
});
