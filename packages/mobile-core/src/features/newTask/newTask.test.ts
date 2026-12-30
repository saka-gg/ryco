import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import { useStore } from "@ryco/client-runtime/state/threads";
import { WorkItemProviderError } from "@ryco/contracts/work-items";
import { ThreadId } from "@ryco/contracts/base-schemas";

import {
  LAPTOP,
  minutesAgo,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { createFakeTaskNode, localTask } from "../../../test/support/fakeTaskNode.ts";
import type { composerContract } from "../composer/contract.ts";
import { composerFeature } from "../composer/feature.ts";
import { unstartedChatRef } from "../composer/unstartedChats.ts";
import { newTaskContract } from "./contract.ts";
import { newTaskLaunchStore } from "./delivery/newTaskLaunchStore.ts";
import { newTaskFeature } from "./feature.ts";

type Composer = (typeof composerContract)["topics"];
type FormParams = (typeof newTaskContract)["topics"]["form"]["params"]["Type"];
type Host = Awaited<ReturnType<typeof start>>;

const OUTBOX = "ryco.newTaskOutbox.v1";
const provider = (instanceId: string, driver: string, model: string) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  supportsAskMode: true,
  skills: [],
  slashCommands: [],
  models: [{ slug: model, name: model.toUpperCase(), capabilities: { optionDescriptors: [] } }],
});

/** What the project's settings say; a test changes it before it opens a form. */
let envMode: "local" | "worktree";
const projectPreferences = async () => ({
  initialModelSelection: { value: { instanceId: "claude", model: "opus" }, source: "project" },
  defaultThreadEnvMode: { value: envMode, source: "project" },
  worktreeBranchPrefix: { value: "ryco", source: "server" },
});
const preferences = vi.fn(projectPreferences);
/** The branches the project has beside its main one and `feat/login`. */
let branches: ReadonlyArray<string>;
let tasks: ReturnType<typeof createFakeTaskNode>;
const issue = (number: number, title: string) => ({
  provider: "github",
  number,
  title,
  url: `https://github.com/acme/ryco/issues/${number}`,
  state: "open",
  author: "octocat",
  updatedAt: null,
  labels: [],
});
const listIssues = vi.fn();
const listWorkItems = vi.fn();
const searchIssues = vi.fn();
const createWorktree = vi.fn();
let host: Host;
let forms = 0;

const machineConfig: Parameters<Awaited<ReturnType<typeof boot>>["addMachine"]>[3] = (config) =>
  Object.assign(structuredClone(config), {
    chats: { available: true, root: "/chats" },
    providers: [provider("codex", "codex", "gpt-5.6"), provider("claude", "claudeAgent", "opus")],
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        projectPreferences: true,
        localTasks: true,
      },
    },
  });

const boot = (storage?: Map<string, string>) =>
  startMachinesHost(newTaskContract, newTaskFeature, {
    storage,
    others: (core) => [composerFeature(core)],
    start: (core) => {
      const stops = [core.composer.start(), core.newTaskLaunches.run(), core.tasks.start()];
      return () => {
        for (const stop of stops) stop();
      };
    },
    api: {
      server: { ...tasks.server, getProjectPreferences: preferences },
      vcs: {
        refreshStatus: async () => ({ refName: "main" }),
        onStatus: () => () => undefined,
        listRefs: async () => ({
          refs: [
            { name: "main", current: true, isDefault: true, worktreePath: null },
            { name: "feat/login", current: false, isDefault: false, worktreePath: null },
            ...branches.map((name) => ({
              name,
              current: false,
              isDefault: false,
              worktreePath: null,
            })),
          ],
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: 2 + branches.length,
        }),
      },
      sourceControl: { listIssues, searchIssues },
      workItems: { list: listWorkItems },
      git: { createWorktreeForProject: createWorktree },
    },
  });

async function start(storage?: Map<string, string>) {
  const started = await boot(storage);
  started.addMachine(STUDIO, "Mac Studio", "owner", machineConfig);
  started.addMachine(LAPTOP, "MacBook", "owner", machineConfig);
  sync(started);
  return started;
}

const worktree = {
  worktreeId: "wt-login",
  projectId: "ryco",
  branch: "feat/login",
  worktreePath: "/work/trees/login",
  origin: "branch",
  prNumber: null,
  issueNumber: null,
  prTitle: null,
  issueTitle: null,
  archivedAt: null,
  manualPosition: 0,
  createdAt: minutesAgo(30),
  updatedAt: minutesAgo(30),
};

function sync(on: Awaited<ReturnType<typeof boot>>, threads: Array<Record<string, unknown>> = []) {
  on.sync(threads, {
    projects: [project("ryco", "ryco"), project("site", "site")],
    worktrees: [worktree],
  });
  on.sync([], { environmentId: LAPTOP, projects: [project("notes", "notes")] });
}

beforeEach(async () => {
  envMode = "local";
  preferences.mockReset().mockImplementation(projectPreferences);
  newTaskLaunchStore.setState({ launchesByKey: {} });
  useLocalTasksStore.setState(useLocalTasksStore.getInitialState(), true);
  branches = [];
  tasks = createFakeTaskNode([
    localTask("fix", { title: "Fix login", notes: "Safari only", projectId: "ryco" }),
  ]);
  listIssues.mockReset().mockResolvedValue([issue(42, "Fix the login"), issue(43, "Dark icons")]);
  searchIssues.mockReset().mockResolvedValue([issue(7, "An old crash")]);
  createWorktree
    .mockReset()
    .mockImplementation(async ({ threadId }) => ({ worktreeId: "wt-new", sessionId: threadId }));
  host = await start();
});
afterEach(() => host.dispose());

/** One New Task screen with its composer. */
async function open(params: Partial<FormParams> = {}, on: Host = host) {
  forms += 1;
  const formId = `form-${forms}`;
  const form = on.open("form", {
    formId,
    environmentId: null,
    projectId: null,
    worktreeId: null,
    editLaunchKey: null,
    localTaskId: null,
    chat: false,
    prompt: null,
    repo: null,
    pr: null,
    provider: null,
    model: null,
    sourcePullRequest: null,
    sourceTitle: null,
    ...params,
  });
  const chat = { environmentId: form.read().state.composerEnvironmentId, threadId: formId };
  const composer = on.openTopic<Composer["chat"]>("composer.chat", chat);
  const draft = on.openTopic<Composer["draft"]>("composer.draft", chat);
  const run = async (name: string, payload: Record<string, unknown>) => {
    const answer = await on.runCommand(name, payload);
    expect(answer.error).toBeUndefined();
    return answer.value;
  };
  return {
    formId,
    form: () => form.read().state,
    lists: () => form.read().lists,
    composer: () => composer.read().state,
    draft: () => draft.read().state,
    attachments: () => draft.read().lists.attachments,
    run: (name: string, payload: Record<string, unknown> = {}) =>
      run(`newTask.${name}`, { formId, ...payload }),
    compose: (name: string, payload: Record<string, unknown>) =>
      run(`composer.${name}`, { ...chat, ...payload }),
    send: (text: string) =>
      run("composer.send", { ...chat, text, revision: draft.read().state.revision }),
    ready: () => eventually(() => expect(composer.read().state.buttons.message.enabled).toBe(true)),
    close: () => {
      form.close();
      composer.close();
      draft.close();
    },
  };
}
type Screen = Awaited<ReturnType<typeof open>>;

const turn = (on: Host = host) =>
  eventually(() => {
    const sent = on.commands().find((command) => command.type === "thread.turn.start");
    if (!sent) throw new Error("No turn was started.");
    return sent;
  });
const types = () => host.commands().map((command) => command.type);
const launch = ({ formId }: Screen, environmentId: string = STUDIO) =>
  host.open("launch", { environmentId, threadId: formId });

/** The node creates what it is asked for, and its list says so. */
function answerAsNode() {
  host.dispatchCommand.mockImplementation(async (command) => {
    if (command.type === "thread.create") {
      sync(host, [thread(String(command.threadId), { projectId: command.projectId })]);
    } else if (command.type === "thread.attach-to-worktree") {
      sync(host, [thread(String(command.threadId), { worktreeId: command.worktreeId })]);
    }
    return { sequence: 2 };
  });
}

describe("a task in a project", () => {
  it("opens on the machine and project it was opened for, with the project's own model", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "site" });
    await screen.ready();
    expect(screen.form()).toMatchObject({
      title: "New Task",
      machine: { id: STUDIO, label: "Mac Studio" },
      project: { kind: "project", title: "site" },
      notices: [],
      started: null,
    });
    await eventually(() =>
      expect(screen.form().location).toMatchObject({ label: "Project root", branch: "main" }),
    );
    expect(screen.composer()).toMatchObject({
      placeholder: "What should we do?",
      model: { label: "OPUS" },
      controlsEnabled: true,
      delivery: "now",
    });
    expect(screen.lists().projects.map(({ title, selected }) => [title, selected])).toEqual([
      ["ryco", false],
      ["site", true],
      ["notes", false],
    ]);
  });

  it("starts with the composer's text and settings, and names the chat to open", async () => {
    answerAsNode();
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    await screen.compose("setPolicy", { policy: "access", value: "approval-required" });
    expect(await screen.send("Fix the build")).toEqual({ outcome: "sent" });
    await eventually(() =>
      expect(screen.form().started).toEqual({ environmentId: STUDIO, threadId: screen.formId }),
    );
    expect(await turn()).toMatchObject({
      threadId: screen.formId,
      message: { text: "Fix the build" },
      modelSelection: { instanceId: "claude", model: "opus" },
      runtimeMode: "approval-required",
    });
    // A second tap, or one that raced the first, starts nothing.
    expect(await screen.send("Fix the build")).toEqual({ outcome: "kept" });
    expect(types()).toEqual(["thread.create", "thread.turn.start"]);
  });

  it("shows the task until its chat has messages", async () => {
    let created = () => {};
    host.dispatchCommand.mockImplementation(
      () => new Promise((resolve) => (created = () => resolve({ sequence: 2 }))),
    );
    const screen = await open({ environmentId: STUDIO });
    await screen.ready();
    await screen.send("Fix the build");
    const card = launch(screen);
    expect(card.read().state.card).toMatchObject({
      prompt: "Fix the build",
      status: "Starting",
      waiting: false,
      steps: [
        { label: "Create task", status: "running" },
        { label: "Start agent", status: "pending" },
      ],
      editKey: null,
    });
    created();
  });

  it("keeps a refused task with its reason, to try again or to change", async () => {
    host.dispatchCommand.mockRejectedValue(new Error("The disk is full."));
    const screen = await open({ environmentId: STUDIO });
    await screen.ready();
    await screen.send("Fix the build");
    const card = launch(screen);
    await eventually(() => expect(card.read().state.card?.canRetry).toBe(true));
    const waiting = host.open("waiting", {});
    expect(waiting.read().lists.rows).toMatchObject([
      { title: "Fix the build", detail: "Did not start on Mac Studio", failed: true },
    ]);
    answerAsNode();
    const chat = { environmentId: STUDIO, threadId: screen.formId };
    expect(await host.run("retryLaunch", chat)).toMatchObject({ value: { done: true } });
    await turn();
    await eventually(() => expect(waiting.read().lists.rows).toEqual([]));
  });

  it("asks for a new project's folder and creates it first", async () => {
    const screen = await open({ environmentId: STUDIO });
    await screen.ready();
    await screen.run("selectProject", { project: null });
    expect(screen.form().project).toMatchObject({ kind: "new", title: "New project" });
    await eventually(() =>
      expect(screen.composer().notices).toEqual([
        { kind: "note", text: "Enter the new project's folder first." },
      ]),
    );
    await screen.run("setField", { field: "project-path", text: "not a path" });
    await screen.ready();
    expect(await screen.send("Set it up")).toEqual({ outcome: "kept" });
    await eventually(() =>
      expect(screen.composer().notices).toContainEqual({
        kind: "error",
        text: expect.stringContaining("Enter a node workspace path"),
      }),
    );
    await screen.run("setField", { field: "project-path", text: "/srv/code/shop" });
    await eventually(() => expect(screen.form().project.title).toBe("shop"));
    expect(await screen.send("Set it up")).toEqual({ outcome: "sent" });
    await eventually(() => expect(types()).toContain("project.create"));
  });
});

describe("where a task works", () => {
  it("follows the project's default and takes a branch to start from", async () => {
    envMode = "worktree";
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    await eventually(() =>
      expect(screen.form().location).toMatchObject({
        kind: "new-worktree",
        label: "New worktree",
        branch: "main",
        newBranch: expect.stringMatching(/^ryco\//u),
      }),
    );
    await screen.run("setField", { field: "new-branch", text: "" });
    await eventually(() => expect(screen.composer().buttons.message.enabled).toBe(false));
    await screen.run("setField", { field: "new-branch", text: "feat/login" });
    await screen.run("setField", { field: "base-branch", text: "develop" });
    await eventually(() => expect(screen.form().location?.branch).toBe("develop"));
    await screen.ready();
    await screen.send("Add a login");
    const sent = await turn();
    expect(JSON.stringify(sent)).toContain("feat/login");
    expect(JSON.stringify(sent)).toContain("develop");
  });

  it("works in a worktree that is there, as opened or as picked", async () => {
    envMode = "worktree";
    const opened = await open({ environmentId: STUDIO, projectId: "ryco", worktreeId: "wt-login" });
    await opened.ready();
    expect(opened.form().location).toMatchObject({
      kind: "worktree",
      worktreeId: "wt-login",
      branch: "feat/login",
    });
    const picked = await open({ environmentId: STUDIO, projectId: "ryco" });
    await picked.ready();
    expect(picked.lists().worktrees).toMatchObject([{ id: "wt-login", label: "feat/login" }]);
    const pick = (worktreeId: string) =>
      picked.run("selectLocation", { kind: "worktree", worktreeId });
    expect(await pick("gone")).toEqual({ done: false });
    expect(await pick("wt-login")).toEqual({ done: true });
    await picked.ready();
    answerAsNode();
    await picked.send("Fix the login");
    await turn();
    expect(host.commands().find((command) => command.type === "thread.create")).toMatchObject({
      branch: "feat/login",
      worktreePath: "/work/trees/login",
    });
  });

  it("starts over on another machine and never sends one machine's project to another", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    expect(await screen.run("selectMachine", { environmentId: LAPTOP })).toEqual({ done: true });
    await eventually(() =>
      expect(screen.form()).toMatchObject({ machine: { id: LAPTOP }, project: { kind: "new" } }),
    );
    expect(
      await screen.run("selectProject", {
        project: { environmentId: LAPTOP, projectId: "ryco" },
      }),
    ).toEqual({ done: false });
    await screen.run("selectProject", { project: { environmentId: STUDIO, projectId: "site" } });
    await eventually(() =>
      expect(screen.form()).toMatchObject({
        machine: { id: STUDIO },
        project: { kind: "project", title: "site" },
      }),
    );
  });

  it("keeps what was picked by hand when the project's defaults arrive late", async () => {
    let answer = () => {};
    const late = new Promise<void>((resolve) => (answer = resolve));
    preferences.mockImplementationOnce(() => late.then(projectPreferences));
    envMode = "worktree";
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.run("selectLocation", { kind: "root", worktreeId: null });
    await settle();
    answer();
    await screen.ready();
    expect(screen.form().location?.kind).toBe("root");
  });

  it("says when the defaults cannot be read and reads them again", async () => {
    preferences.mockRejectedValueOnce(new Error("No."));
    const screen = await open({ environmentId: STUDIO });
    await eventually(() =>
      expect(screen.form().notices).toMatchObject([{ id: "preferences", isError: true }]),
    );
    expect(screen.composer().buttons.message.enabled).toBe(false);
    await screen.run("answerNotice", { notice: "preferences", accept: true });
    await screen.ready();
    expect(screen.form().notices).toEqual([]);
  });
});

it("starts a chat without a project", async () => {
  const screen = await open({ environmentId: STUDIO, chat: true });
  await screen.ready();
  expect(screen.form()).toMatchObject({
    title: "New Chat",
    project: { kind: "chat", title: "No project" },
    location: null,
    newProject: null,
  });
  await screen.send("What is a monad?");
  expect(await turn()).toMatchObject({ message: { text: "What is a monad?" } });
  expect(types()).toEqual(["thread.turn.start"]);
});

describe("while the machine is away", () => {
  const goAway = () => {
    host.goOffline(STUDIO);
    host.goOffline(LAPTOP);
  };
  const comeBack = (on: Host = host) => {
    on.setConnected(STUDIO, true);
    sync(on);
  };

  it("keeps the task on this phone and sends it once the machine is back", async () => {
    goAway();
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    expect(screen.composer()).toMatchObject({
      delivery: "later",
      notices: [
        {
          kind: "note",
          text: "Mac Studio is not connected. The task starts when it is back.",
        },
      ],
    });
    expect(await screen.send("Fix the build")).toEqual({ outcome: "saved" });
    const card = launch(screen);
    expect(card.read().state.card).toMatchObject({
      waiting: true,
      status: "Queued: starts when Mac Studio is back",
      editKey: `${STUDIO}:${screen.formId}`,
      canRemove: true,
    });
    await eventually(() =>
      expect(JSON.parse(host.storage.get(OUTBOX) ?? "null")).toMatchObject({
        version: 1,
        launches: [{ status: "queued", attempt: { prompt: "Fix the build" } }],
      }),
    );
    expect(types()).toEqual([]);

    answerAsNode();
    comeBack();
    expect(await turn()).toMatchObject({ threadId: screen.formId });
    await eventually(() => expect(host.storage.has(OUTBOX)).toBe(false));
  });

  it("holds a waiting task while it is written again, and sends only the new one", async () => {
    goAway();
    const first = await open({ environmentId: STUDIO, projectId: "ryco" });
    await first.ready();
    await first.send("Fix the build");
    const editLaunchKey = `${STUDIO}:${first.formId}`;

    const second = await open({ editLaunchKey });
    await eventually(() => expect(second.draft().text).toBe("Fix the build"));
    expect(second.form()).toMatchObject({
      machine: { id: STUDIO },
      project: { kind: "project", title: "ryco" },
    });
    answerAsNode();
    comeBack();
    await second.ready();
    await settle();
    expect(types()).toEqual([]);

    await second.send("Fix the tests");
    expect(await turn()).toMatchObject({
      threadId: second.formId,
      message: { text: "Fix the tests" },
    });
    expect(launch(first).read().state.card).toBeNull();
  });

  it("changes a waiting task after a restart, before the machine is back", async () => {
    goAway();
    const first = await open({ environmentId: STUDIO, projectId: "ryco", worktreeId: "wt-login" });
    await first.ready();
    await first.send("Fix the build");
    const editLaunchKey = `${STUDIO}:${first.formId}`;
    await eventually(() => expect(host.storage.has(OUTBOX)).toBe(true));
    host.dispose();
    newTaskLaunchStore.setState({ launchesByKey: {} });

    host = await boot(host.storage);
    host.addMachine(STUDIO, "Mac Studio", "owner", machineConfig);
    goAway();
    await eventually(() =>
      expect(newTaskLaunchStore.getState().launchesByKey[editLaunchKey]).toBeDefined(),
    );
    const second = await open({ editLaunchKey });
    await eventually(() => expect(second.draft().text).toBe("Fix the build"));
    expect(second.form()).toMatchObject({
      project: { kind: "project", title: "ryco" },
      location: { branch: "feat/login" },
    });
    expect(await second.send("Fix the tests")).toEqual({ outcome: "saved" });
    expect(
      newTaskLaunchStore.getState().launchesByKey[`${STUDIO}:${second.formId}`]?.attempt,
    ).toMatchObject({
      project: { kind: "existing", projectId: "ryco" },
      worktree: { kind: "existing", worktreeId: "wt-login" },
    });

    answerAsNode();
    comeBack();
    expect(await turn()).toMatchObject({
      threadId: second.formId,
      message: { text: "Fix the tests" },
    });
    expect(newTaskLaunchStore.getState().launchesByKey[editLaunchKey]).toBeUndefined();
  });

  it("lets the task go again when the screen closes without sending", async () => {
    goAway();
    const first = await open({ environmentId: STUDIO, projectId: "ryco" });
    await first.ready();
    await first.send("Fix the build");
    const second = await open({ editLaunchKey: `${STUDIO}:${first.formId}` });
    answerAsNode();
    comeBack();
    second.close();
    expect(await turn()).toMatchObject({ threadId: first.formId });
  });

  it("keeps holding the task when it is opened again while the last screen closes", async () => {
    goAway();
    const first = await open({ environmentId: STUDIO, projectId: "ryco" });
    await first.ready();
    await first.send("Fix the build");
    const editLaunchKey = `${STUDIO}:${first.formId}`;
    const closing = await open({ editLaunchKey });
    closing.close();
    const again = await open({ editLaunchKey });
    await eventually(async () => expect(await closing.run("selectChat")).toEqual({ done: false }));
    expect(newTaskLaunchStore.getState().launchesByKey[editLaunchKey]?.editing).toBe(true);
    answerAsNode();
    comeBack();
    again.close();
    expect(await turn()).toMatchObject({ threadId: first.formId });
  });

  it("forgets the task it was for when it moves to another project", async () => {
    goAway();
    const first = await open({ environmentId: STUDIO, projectId: "ryco" });
    await first.ready();
    await first.send("Fix the build");
    const editLaunchKey = `${STUDIO}:${first.formId}`;
    newTaskLaunchStore.setState(({ launchesByKey }) => {
      const launch = launchesByKey[editLaunchKey]!;
      const task = {
        environmentId: STUDIO,
        taskId: "task-1",
        title: "Build",
        projectId: launch.draft.projectId,
      };
      const edited = { ...launch, draft: { ...launch.draft, task } };
      return { launchesByKey: { ...launchesByKey, [editLaunchKey]: edited } };
    });
    const kept = await open({ editLaunchKey });
    await kept.ready();
    await kept.send("Fix the build");
    const taskOf = ({ formId }: Screen) =>
      newTaskLaunchStore.getState().launchesByKey[`${STUDIO}:${formId}`]!.attempt.localTaskId;
    expect(taskOf(kept)).toBe("task-1");

    const moved = await open({ editLaunchKey: `${STUDIO}:${kept.formId}` });
    await moved.run("selectProject", { project: { environmentId: STUDIO, projectId: "site" } });
    await moved.ready();
    await moved.send("Fix the build");
    expect(taskOf(moved) ?? null).toBeNull();
  });

  it("removes a waiting task, and every one of a machine that is forgotten", async () => {
    goAway();
    const waiting = host.open("waiting", {});
    const sent: Screen[] = [];
    for (const text of ["One", "Two"]) {
      const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
      await screen.ready();
      await screen.send(text);
      sent.push(screen);
    }
    await eventually(() => expect(waiting.read().lists.rows).toHaveLength(2));
    await host.run("removeLaunch", { environmentId: STUDIO, threadId: sent[0]!.formId });
    await eventually(() =>
      expect(waiting.read().lists.rows.map(({ title }) => title)).toEqual(["Two"]),
    );
    host.core.newTaskLaunches.forgetEnvironment(STUDIO);
    await eventually(() => expect(waiting.read().lists.rows).toEqual([]));
  });
});

describe("a chat for a task of the Tasks tab", () => {
  const forTask = { environmentId: STUDIO, projectId: "ryco", localTaskId: "fix" };
  const seeded = async (screen: Screen) => {
    await screen.ready();
    await eventually(() => expect(screen.draft().text).toContain("Fix login"));
  };

  it("starts with the task's words, on its own branch in a new worktree", async () => {
    const screen = await open(forTask);
    await seeded(screen);
    expect(screen.draft().text).toContain("Safari only");
    expect(screen.form()).toMatchObject({
      project: { kind: "project", title: "ryco" },
      location: { newBranch: "task/fix-login" },
      offersChat: false,
      notices: [{ id: "task", text: "Fix login" }],
    });
  });

  it("names the chats the task links to, but no temporary one: the text outlives it", async () => {
    tasks.tasks.set(
      "fix",
      localTask("fix", {
        title: "Fix login",
        projectId: "ryco",
        links: ["plain", "brief"].map((id) => ({ kind: "thread", threadId: ThreadId.make(id) })),
      }),
    );
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    sync(host, [
      thread("plain", { title: "Cookie notes" }),
      thread("brief", { title: "A secret", temporary: { rule, since: minutesAgo(1) } }),
    ]);
    const screen = await open(forTask);
    await seeded(screen);
    expect(screen.draft().text).toContain("Cookie notes");
    expect(screen.draft().text).not.toContain("secret");
  });

  it("waits for a task that is still to be read, and keeps what was typed until then", async () => {
    const answer = await tasks.server.listLocalTasks();
    let arrive = () => {};
    const reading = new Promise<void>((resolve) => (arrive = resolve));
    tasks.server.listLocalTasks.mockImplementation(() => reading.then(() => answer));
    const screen = await open(forTask);
    await eventually(() => expect(tasks.server.listLocalTasks).toHaveBeenCalledTimes(2));
    await settle();
    expect(await screen.send("Start with the tests")).toEqual({ outcome: "kept" });
    expect(screen.composer().buttons.message.enabled).toBe(false);
    arrive();
    await seeded(screen);
    expect(screen.draft().text).toMatch(/^Fix login[^]*Safari only[^]*\n\nStart with the tests$/);
  });

  it("does not wait for a task the machine no longer has", async () => {
    tasks.tasks.clear();
    const screen = await open(forTask);
    await screen.ready();
    expect(screen.draft().text).toBe("");
  });

  it("moves past a branch the project already has", async () => {
    branches = ["task/fix-login"];
    const screen = await open(forTask);
    await seeded(screen);
    await eventually(() => expect(screen.form().location?.newBranch).toBe("task/fix-login-2"));
  });

  it("starts the chat through the machine's task, which records it", async () => {
    answerAsNode();
    const screen = await open(forTask);
    await seeded(screen);
    expect(await screen.send(screen.draft().text)).toEqual({ outcome: "sent" });
    await eventually(() => expect(tasks.server.delegateLocalTask).toHaveBeenCalledOnce());
    expect(tasks.server.delegateLocalTask.mock.calls[0]![0]).toMatchObject({
      taskId: "fix",
      command: { type: "thread.turn.start", threadId: screen.formId },
    });
    expect(types()).not.toContain("thread.turn.start");
  });

  it("stays the machine's task when it starts from a pull request", async () => {
    answerAsNode();
    const screen = await open({ ...forTask, sourcePullRequest: "12", sourceTitle: "Add tabs" });
    await seeded(screen);
    expect(screen.form()).toMatchObject({
      location: { source: { label: "#12 Add tabs" } },
      notices: [{ id: "task" }],
    });
    expect(await screen.send(screen.draft().text)).toEqual({ outcome: "sent" });
    await eventually(() => expect(tasks.server.delegateLocalTask).toHaveBeenCalledOnce());
    expect(tasks.server.delegateLocalTask.mock.calls[0]![0]).toMatchObject({
      taskId: "fix",
      command: { threadId: createWorktree.mock.calls[0]![0].threadId },
    });
  });

  it("starts a plain chat once it is unlinked, with everything typed kept", async () => {
    answerAsNode();
    const screen = await open(forTask);
    await seeded(screen);
    await screen.run("answerNotice", { notice: "task", accept: true });
    expect(screen.form()).toMatchObject({ offersChat: true, notices: [] });
    expect(screen.draft().text).toContain("Fix login");
    await screen.send(screen.draft().text);
    await turn();
    expect(tasks.server.delegateLocalTask).not.toHaveBeenCalled();
  });
});

describe("a prompt link", () => {
  it("fills the prompt and the model, and says so until it is dismissed", async () => {
    const screen = await open({ prompt: "Write tests", provider: "claude", model: "opus" });
    await eventually(() => expect(screen.draft().text).toBe("Write tests"));
    await screen.ready();
    expect(screen.composer().model?.label).toBe("OPUS");
    expect(screen.form().notices).toMatchObject([{ id: "link", title: "Prompt from a link" }]);
    await screen.run("answerNotice", { notice: "link", accept: false });
    await eventually(() => expect(screen.form().notices).toEqual([]));
    expect(types()).toEqual([]);
  });

  it.each([
    ["use", "Write tests"],
    ["keep", "Half a thought"],
  ])("asks before it replaces the person's own text: %s", async (choice, text) => {
    host.goOffline(STUDIO);
    host.goOffline(LAPTOP);
    const first = await open({ environmentId: STUDIO });
    await first.ready();
    await first.send("Half a thought");
    const questions = host.openTopic<Composer["questions"]>("composer.questions", {});
    const screen = await open({
      prompt: "Write tests",
      editLaunchKey: `${STUDIO}:${first.formId}`,
    });
    const [question] = await eventually(() => {
      const { open } = questions.read().lists;
      expect(open).toMatchObject([{ title: "Linked prompt ready" }]);
      return open;
    });
    await host.runCommand("composer.answerQuestion", { id: question!.id, choice });
    await settle();
    expect(screen.draft().text).toBe(text);
  });
});

it("leaves nothing of a closed screen behind", async () => {
  const screen = await open({ environmentId: STUDIO });
  await screen.ready();
  await screen.compose("setDraft", { text: "Half a thought", revision: 0 });
  screen.close();
  await eventually(async () => expect(await screen.run("selectChat")).toEqual({ done: false }));
  expect(host.storage.get("ryco.composer.drafts.v1") ?? "").not.toContain("Half a thought");
  expect(useStore.getState().activeEnvironmentId).toBe(STUDIO);
});

describe("a task from a branch, pull request or issue", () => {
  const sourcesOf = async (screen: Screen, kind: string) => {
    const sources = host.open("sources", { formId: screen.formId });
    await screen.run("showSourceKind", { kind });
    return sources;
  };
  const titles = (sources: Awaited<ReturnType<typeof sourcesOf>>) =>
    sources.read().lists.rows.map((row) => row.title);

  it("lists the issues, narrows them, and asks the host for what is not among them", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const sources = await sourcesOf(screen, "issue");
    await eventually(() =>
      expect(titles(sources)).toEqual(["#42 Fix the login", "#43 Dark icons"]),
    );
    await screen.run("searchSources", { query: "dark" });
    expect(titles(sources)).toEqual(["#43 Dark icons"]);
    expect(searchIssues).not.toHaveBeenCalled();
    await screen.run("searchSources", { query: "crash" });
    expect(sources.read().state).toMatchObject({ loading: true, empty: null });
    await eventually(() => expect(titles(sources)).toEqual(["#7 An old crash"]));
    sources.close();
  });

  it("says when the list cannot be read, and reads it again", async () => {
    listIssues.mockRejectedValue(new Error("gh is not signed in."));
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const sources = await sourcesOf(screen, "issue");
    await eventually(() =>
      expect(sources.read().state.empty).toMatchObject({
        title: "The list could not be read",
        detail: "gh is not signed in.",
        retry: "Try again",
      }),
    );
    listIssues.mockResolvedValue([issue(42, "Fix the login")]);
    await screen.run("refreshSources");
    await eventually(() => expect(titles(sources)).toEqual(["#42 Fix the login"]));
    sources.close();
  });

  it("says why a project has no Jira items", async () => {
    listWorkItems.mockRejectedValue(
      new WorkItemProviderError({
        provider: "jira",
        operation: "workItems.resolveProject",
        detail: "This project is not linked to Jira yet.",
      }),
    );
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const sources = await sourcesOf(screen, "workItem");
    await eventually(() =>
      expect(sources.read().state.empty?.detail).toBe(
        "This project is not linked to Jira yet. Check its Jira link in Ryco on your computer.",
      ),
    );
    sources.close();
  });

  it("starts a new worktree from a branch", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const sources = await sourcesOf(screen, "branch");
    await eventually(() => expect(titles(sources)).toEqual(["main", "feat/login"]));
    expect(await screen.run("pickSource", { id: "branch:feat/login" })).toEqual({ done: true });
    expect(screen.form().location).toMatchObject({
      kind: "new-worktree",
      baseBranch: "feat/login",
      source: null,
    });
    expect(sources.read().lists.rows.find((row) => row.selected)?.title).toBe("feat/login");
    sources.close();
  });

  it("has the machine make the issue's worktree, and sends the task into its chat", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const sources = await sourcesOf(screen, "issue");
    await eventually(() => expect(titles(sources)).toHaveLength(2));
    await screen.run("pickSource", { id: "issue:42" });
    expect(screen.form().location).toMatchObject({
      label: "Worktree for #42 Fix the login",
      source: { label: "#42 Fix the login", busy: false },
    });
    // An older machine names the chat itself.
    createWorktree.mockResolvedValueOnce({ worktreeId: "wt-new", sessionId: "thread-of-node" });
    expect(await screen.send("Fix it")).toEqual({ outcome: "sent" });
    expect(createWorktree).toHaveBeenCalledWith({
      projectId: "ryco",
      intent: { kind: "issue", number: 42, title: "Fix the login" },
      threadId: expect.any(String),
      fetchOrigin: true,
    });
    expect(await turn()).toMatchObject({ threadId: "thread-of-node", message: { text: "Fix it" } });
    expect(types()).not.toContain("thread.create");
    expect(screen.form().started).toEqual({ environmentId: STUDIO, threadId: "thread-of-node" });
    sources.close();
  });

  it("opens with a pull request chosen, and keeps the draft when its worktree fails", async () => {
    const screen = await open({
      environmentId: STUDIO,
      projectId: "ryco",
      sourcePullRequest: "12",
      sourceTitle: "Add tabs",
    });
    await screen.ready();
    expect(screen.form().location?.source?.label).toBe("#12 Add tabs");
    createWorktree.mockRejectedValueOnce(new Error("The branch is gone."));
    expect(await screen.send("Review it")).toEqual({ outcome: "kept" });
    expect(JSON.stringify(screen.composer())).toContain("The branch is gone.");
    expect(screen.form()).toMatchObject({ started: null, location: { source: { busy: false } } });
    expect(await screen.send("Review it")).toEqual({ outcome: "sent" });
    // The second try asks for the same chat, and never for the one a plain task would take.
    const [first, second] = createWorktree.mock.calls.map(([input]) => input.threadId);
    expect(second).toBe(first);
    expect(first).not.toBe(screen.formId);
    await turn();
  });

  it("keeps for the chat what was written while its worktree was made", async () => {
    let finish = () => {};
    createWorktree.mockImplementationOnce(
      ({ threadId }) =>
        new Promise((resolve) => {
          finish = () => resolve({ worktreeId: "wt-new", sessionId: threadId });
        }),
    );
    const screen = await open({
      environmentId: STUDIO,
      projectId: "ryco",
      sourcePullRequest: "12",
    });
    await screen.ready();
    const { drafts } = host.core.composer.services;
    const sending = screen.send("Review it");
    await eventually(() => expect(screen.composer().controlsEnabled).toBe(false));
    drafts.replaceText(
      scopedThreadKey(unstartedChatRef(screen.formId)),
      (text) => `${text} and test it`,
    );
    // A share waits for the next form: this one's message is on its way.
    const share = { note: "Later", texts: [], files: [] };
    expect(await screen.run("receiveShare", { share })).toEqual({ done: false });
    finish();
    expect(await sending).toEqual({ outcome: "sent" });
    const command = await turn();
    expect(command).toMatchObject({ message: { text: "Review it" } });
    const chat = scopeThreadRef(STUDIO, ThreadId.make(String(command?.threadId)));
    expect(drafts.read(scopedThreadKey(chat)).text).toBe("and test it");
  });

  it("asks before it loses a task whose screen was closed while its worktree was made", async () => {
    let fail = () => {};
    createWorktree.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = () => reject(new Error("No connection.")))),
    );
    const screen = await open({
      environmentId: STUDIO,
      projectId: "ryco",
      sourcePullRequest: "12",
    });
    await screen.ready();
    const questions = host.openTopic<Composer["questions"]>("composer.questions", {});
    const seat = scopedThreadKey(unstartedChatRef(screen.formId));
    expect(host.core.composer.services.unstartedChats.get(seat)).toBeDefined();
    const sending = screen.send("Review it");
    await eventually(() => expect(screen.form().location?.source?.busy).toBe(true));
    const { drafts } = host.core.composer.services;
    drafts.replaceText(seat, (text) => `${text} and test it`);
    screen.close();
    await eventually(() =>
      expect(host.core.composer.services.unstartedChats.get(seat)).toBeUndefined(),
    );
    fail();
    await eventually(() => expect(questions.read().lists.open).toHaveLength(1));
    const [question] = questions.read().lists.open;
    expect(question).toMatchObject({ title: "“#12” was not started", message: "No connection." });
    await host.runCommand("composer.answerQuestion", { id: question?.id, choice: "retry" });
    expect(await sending).toEqual({ outcome: "sent" });
    const command = await turn();
    expect(command).toMatchObject({ message: { text: "Review it" } });
    // What was written on before the screen was closed is not lost with it.
    const chat = scopeThreadRef(STUDIO, ThreadId.make(String(command?.threadId)));
    expect(drafts.read(scopedThreadKey(chat)).text).toBe("and test it");
    questions.close();
  });

  it("drops the source with its project, and starts without it again", async () => {
    const params = { environmentId: STUDIO, projectId: "ryco", sourcePullRequest: "12" };
    const screen = await open(params);
    await screen.ready();
    await screen.run("selectLocation", { kind: "root", worktreeId: null });
    expect(screen.form().location).toMatchObject({ kind: "root", source: null });
    const other = await open(params);
    await other.ready();
    await other.run("selectProject", {
      project: { environmentId: STUDIO, projectId: "site" },
    });
    expect(other.form().location?.source).toBeNull();
  });
});

describe("what the share sheet left", () => {
  const png = {
    reference: "Application Support/Attachments/a/b/file.png",
    name: "shot.png",
    mimeType: "image/png",
    sizeBytes: 10,
  };
  const shared = (files: ReadonlyArray<Record<string, unknown>> = []) => ({
    note: "Look at this",
    texts: ["https://ryco.dev", "Look at this"],
    files,
  });

  it("joins the prompt and the attachments, and nothing is sent", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const files = [
      { name: "shot.png", isImage: true, copy: png },
      { name: "gone.pdf", isImage: false, copy: null },
      { name: "gone.txt", isImage: false, copy: null },
    ];
    expect(await screen.run("receiveShare", { share: shared(files) })).toEqual({ done: true });
    await eventually(() => expect(screen.draft().text).toBe("Look at this\n\nhttps://ryco.dev"));
    await eventually(() =>
      expect(screen.attachments()).toMatchObject([{ name: "shot.png", status: "ready" }]),
    );
    expect(screen.composer().notices).toContainEqual({
      kind: "error",
      text: "“gone.pdf” could not be read.\n“gone.txt” could not be read.",
    });
    expect(types()).toEqual([]);
  });

  it("says when it is not on the phone any more, until that is dismissed", async () => {
    const screen = await open({ environmentId: STUDIO });
    await screen.run("receiveShare", { share: null });
    await eventually(() => expect(screen.form().notices).toMatchObject([{ id: "share" }]));
    await screen.run("answerNotice", { notice: "share", accept: false });
    await eventually(() => expect(screen.form().notices).toEqual([]));
  });

  it("stays where it is when its files do not fit beside those of the message", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const image = { name: "shot.png", isImage: true, copy: png };
    const many = Array.from({ length: 11 }, () => image);
    expect(await screen.run("receiveShare", { share: shared(many) })).toEqual({ done: true });
    const second = { note: "", texts: ["Second"], files: many };
    expect(await screen.run("receiveShare", { share: second })).toEqual({ done: false });
    await eventually(() =>
      expect(screen.form().notices).toMatchObject([{ id: "share", title: "Not added yet" }]),
    );
    expect(screen.attachments()).toHaveLength(11);
    expect(screen.draft().text).not.toContain("Second");
    // Text alone always fits.
    const text = { note: "", texts: ["Third"], files: [] };
    expect(await screen.run("receiveShare", { share: text })).toEqual({ done: true });
    await eventually(() => expect(screen.draft().text).toContain("Third"));
  });

  it("stays where it is when its files are too large beside those of the message", async () => {
    const screen = await open({ environmentId: STUDIO, projectId: "ryco" });
    await screen.ready();
    const image = (megabytes: number) => ({
      name: "shot.png",
      isImage: true,
      copy: { ...png, sizeBytes: megabytes * 1024 * 1024 },
    });
    const large = Array.from({ length: 4 }, () => image(9));
    expect(await screen.run("receiveShare", { share: shared(large) })).toEqual({ done: true });
    const more = { note: "", texts: [], files: [image(9), image(9)] };
    expect(await screen.run("receiveShare", { share: more })).toEqual({ done: false });
    const less = { note: "", texts: [], files: [image(9)] };
    expect(await screen.run("receiveShare", { share: less })).toEqual({ done: true });
  });

  it("is not taken by a form whose screen has gone", async () => {
    const screen = await open({ environmentId: STUDIO });
    await screen.ready();
    screen.close();
    expect(await screen.run("receiveShare", { share: shared() })).toEqual({ done: false });
  });

  it("is not taken by a form that is gone", async () => {
    const answer = await host.run("receiveShare", { formId: "nobody", share: shared() });
    expect(answer).toMatchObject({ value: { done: false } });
  });
});
