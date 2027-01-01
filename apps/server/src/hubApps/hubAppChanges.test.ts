import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { type AgentControlProposal, AgentControlRequestId, ProjectId } from "@ryco/contracts";
import type { HubAppRequest } from "@ryco/contracts/hub-app-calls";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { AgentControlActionValidator } from "../agentControl/Services/AgentControlActionValidator.ts";
import { AgentControlProposalStore } from "../agentControl/Services/AgentControlProposalStore.ts";
import { createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

let requests = 0;
const requestId = () => `request-${(requests += 1)}`;

const activeRequests = async (node: HubAppsHarness): Promise<ReadonlyArray<AgentControlProposal>> =>
  (await node.run(node.proposals.getQueue({}))).active;

const accept = (node: HubAppsHarness, proposal: AgentControlProposal) =>
  node.run(
    node.proposals.accept({
      proposalId: proposal.proposalId,
      decidedAt: new Date().toISOString(),
    }),
  );

describe("changes that run at once", () => {
  let node: HubAppsHarness;
  beforeAll(async () => {
    node = await createHubAppsHarness();
    await node.addProject("ryco", "Ryco");
    await node.addProject("notes", "Meeting notes", { repository: false });
  });
  afterAll(() => node.dispose());

  it("starts a thread in a new worktree with the model and level a person named", async () => {
    const input = {
      requestId: requestId(),
      project: "ryco",
      prompt: "Fix the login bug\n\nIt fails with SSO.",
      model: "fable 5.2",
      effort: "high",
    };
    const started = await node.ok<HubAppRequest>("threads.start", input);
    expect(started).toMatchObject({
      requestId: input.requestId,
      state: "done",
      thread: {
        title: "Fix the login bug",
        project: { projectId: "ryco", title: "Ryco" },
        model: "Claude Fable 5.2",
        status: "working",
        archived: false,
      },
      project: null,
    });
    expect(started.message).toContain("Claude Fable 5.2 (high)");
    expect(started.message).toContain("in its own worktree on branch");
    const shell = await node.thread(started.thread!.threadId);
    expect(shell).toMatchObject({
      runtimeMode: "full-access",
      modelSelection: {
        instanceId: "claude",
        model: "claude-fable-5-2",
        options: [{ id: "effort", value: "high" }],
      },
    });
    expect(existsSync(join(shell!.worktreePath!, "README.md"))).toBe(true);
    // Nobody named it, so Ryco's own title takes its place after the first turn starts.
    expect(await node.events(shell!.id, "thread.turn-start-requested")).toEqual([
      expect.objectContaining({ titleSeed: "Fix the login bug" }),
    ]);

    // A retry after a lost answer finds it again, whatever the names mean by then.
    const again = await node.ok<HubAppRequest>("threads.start", {
      ...input,
      project: "renamed meanwhile",
    });
    expect(again.thread?.threadId).toBe(started.thread?.threadId);
    expect(await node.refused("threads.start", { ...input, prompt: "Something else" })).toEqual([
      "invalid",
      expect.stringContaining("requestId"),
    ]);
  });

  it("answers two retries sent at once with one thread", async () => {
    const input = { requestId: requestId(), project: "ryco", prompt: "Once only" };
    const [first, second] = await Promise.all([
      node.ok<HubAppRequest>("threads.start", input),
      node.ok<HubAppRequest>("threads.start", input),
    ]);
    expect(first.thread?.threadId).toBeDefined();
    expect(second.thread?.threadId).toBe(first.thread?.threadId);
  });

  it("starts from the branch named, in the checkout named, under the title given", async () => {
    const root = join(node.root, "ryco");
    execFileSync("git", ["checkout", "-q", "release"], { cwd: root });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "release only",
      ],
      { cwd: root },
    );
    execFileSync("git", ["checkout", "-q", "main"], { cwd: root });
    const from = await node.ok<HubAppRequest>("threads.start", {
      requestId: requestId(),
      project: "ryco",
      prompt: "Ship it",
      title: "Release work",
      baseBranch: "release",
    });
    expect(from.thread?.title).toBe("Release work");
    const { worktreePath } = (await node.thread(from.thread!.threadId))!;
    expect(
      execFileSync("git", ["log", "-1", "--format=%s"], { cwd: worktreePath! }).toString().trim(),
    ).toBe("release only");

    const local = await node.ok<HubAppRequest>("threads.start", {
      requestId: requestId(),
      project: "ryco",
      prompt: "Look around",
      workspace: "local",
    });
    expect(local.message).toContain("in the project's own folder");
    expect((await node.thread(local.thread!.threadId))?.worktreePath).toBeNull();
  });

  it("works in the folder of a project without Git, and says why it has no worktree", async () => {
    const started = await node.ok<HubAppRequest>("threads.start", {
      requestId: requestId(),
      project: "meeting notes",
      prompt: "Summarize",
    });
    expect((await node.thread(started.thread!.threadId))?.worktreePath).toBeNull();
    const start = (input: object) =>
      node.refused("threads.start", {
        requestId: requestId(),
        project: "meeting notes",
        prompt: "Summarize",
        ...input,
      });
    expect(await start({ workspace: "worktree" })).toEqual([
      "invalid",
      expect.stringContaining("is not a Git repository"),
    ]);
    expect(await start({ baseBranch: "main" })).toEqual([
      "invalid",
      expect.stringContaining("baseBranch"),
    ]);
    expect(await start({ project: "ryco", baseBranch: "no-such-branch" })).toEqual([
      "not-found",
      expect.stringContaining("no such branch"),
    ]);
    expect(await start({ prompt: "   " })).toEqual([
      "invalid",
      expect.stringContaining("prompt is empty"),
    ]);
    expect(await start({ project: "something" })).toEqual([
      "not-found",
      'There is no project "something" on this device. It has: "Ryco", "Meeting notes (folder notes)".',
    ]);
  });

  it("runs a thread at the ceiling, at less when asked, and never above", async () => {
    const access = { maxRuntimeMode: "auto" } as const;
    const start = (input: object = {}) => ({
      requestId: requestId(),
      project: "notes",
      prompt: "Go",
      ...input,
    });
    const modeOf = async (input?: object) => {
      const { thread } = await node.ok<HubAppRequest>("threads.start", start(input), { access });
      return (await node.thread(thread!.threadId))?.runtimeMode;
    };
    expect(await modeOf()).toBe("auto");
    expect(await modeOf({ runtimeMode: "approval-required" })).toBe("approval-required");
    // Claude Haiku cannot run in Auto.
    expect(await modeOf({ model: "haiku" })).toBe("auto-accept-edits");
    expect(
      await node.refused("threads.start", start({ runtimeMode: "full-access" }), { access }),
    ).toEqual(["refused", expect.stringContaining("Auto at most, not Full access")]);
    expect(
      await node.refused("threads.start", start({ runtimeMode: "auto", model: "haiku" }), {
        access,
      }),
    ).toEqual(["invalid", expect.stringContaining("cannot run with Auto")]);
  });

  it("queues a message, and not into a thread that may do more than the app", async () => {
    const thread = await node.addThread("open-thread", "ryco", { title: "Open work" });
    const input = { requestId: requestId(), threadId: thread, message: "Also add a test" };
    const sent = await node.ok<HubAppRequest>("threads.send", input);
    expect(sent).toMatchObject({
      state: "done",
      message: '"Open work" has the message in its queue and takes it as soon as it is free.',
      thread: { status: "working" },
    });
    expect((await node.thread(thread))?.followUpQueueSummary).toMatchObject({
      count: 1,
      headPreview: "Also add a test",
    });
    await node.ok("threads.send", input);
    expect((await node.thread(thread))?.followUpQueueSummary?.count).toBe(1);

    expect(
      await node.refused(
        "threads.send",
        { ...input, requestId: requestId() },
        { access: { maxRuntimeMode: "auto-accept-edits" } },
      ),
    ).toEqual(["refused", expect.stringContaining("runs with Full access")]);
  });

  it("stops a running turn, and has nothing to stop in an idle one", async () => {
    const thread = await node.addThread("running", "ryco", { title: "Busy" });
    expect(
      await node.ok<HubAppRequest>("threads.stop", { requestId: requestId(), threadId: thread }),
    ).toMatchObject({ state: "done", message: expect.stringContaining("nothing to stop") });

    await node.setSession(thread, "running", "turn-1");
    expect(
      await node.refused("threads.update", {
        requestId: requestId(),
        threadId: thread,
        archived: true,
      }),
    ).toEqual(["refused", expect.stringContaining("still working")]);
    const stopping = node.ok<HubAppRequest>(
      "threads.stop",
      { requestId: requestId(), threadId: thread },
      // Stopping gives an agent nothing to do: the thread's own mode does not matter.
      { access: { maxRuntimeMode: "approval-required" } },
    );
    await vi.waitFor(async () =>
      expect(await node.events(thread, "thread.turn-interrupt-requested")).toHaveLength(1),
    );
    await node.setSession(thread, "interrupted");
    expect(await stopping).toMatchObject({ state: "done", message: 'Stopped "Busy".' });
  });

  it("never stops a turn that began after a stop had nothing to stop", async () => {
    for (const access of [{}, { approvals: "device" as const }]) {
      const thread = await node.addThread(`idle-${requestId()}`, "ryco", { title: "Idle" });
      await node.setSession(thread, "ready");
      const input = { requestId: requestId(), threadId: thread };
      const first = await node.ok<HubAppRequest>("threads.stop", input, { access });
      // Nobody is asked to approve stopping nothing.
      expect(first).toMatchObject({
        state: "done",
        message: expect.stringContaining("nothing to stop"),
      });
      await node.setSession(thread, "running", "turn-2");
      const again = await node.ok<HubAppRequest>("threads.stop", input, { access });
      expect(again).toMatchObject({ state: "done", message: first.message });
      expect(await node.events(thread, "thread.turn-interrupt-requested")).toEqual([]);
    }
  });

  it("starts a thread at the speed named, and changes it later", async () => {
    const started = await node.ok<HubAppRequest>("threads.start", {
      requestId: requestId(),
      project: "ryco",
      prompt: "Go fast",
      model: "gpt 5.6 codex",
      speed: "fast",
    });
    expect(started.thread).toMatchObject({ model: "GPT-5.6 Codex", speed: "fast" });
    expect(started.message).toContain("GPT-5.6 Codex (fast)");
    const threadId = started.thread!.threadId;
    expect((await node.thread(threadId))?.modelSelection.options).toEqual([
      { id: "fastMode", value: true },
      { id: "ultrafastMode", value: false },
    ]);

    const update = (input: object) =>
      node.ok<HubAppRequest>("threads.update", { requestId: requestId(), threadId, ...input });
    expect((await update({ speed: "ultrafast", effort: "high" })).thread?.speed).toBe("ultrafast");
    expect((await node.thread(threadId))?.modelSelection.options).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: false },
      { id: "ultrafastMode", value: true },
    ]);
    expect((await update({ speed: "standard" })).thread).not.toHaveProperty("speed");
    // Off is written out, so a provider that keeps a session's flag is told to drop it.
    expect((await node.thread(threadId))?.modelSelection.options).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: false },
      { id: "ultrafastMode", value: false },
    ]);
    expect(
      await node.refused("threads.start", {
        requestId: requestId(),
        project: "ryco",
        prompt: "Go",
        model: "fable 5.1",
        speed: "fast",
      }),
    ).toEqual(["invalid", expect.stringContaining("standard speed only")]);
  });

  it("renames, re-models, archives and restores a thread", async () => {
    const thread = await node.addThread("tidy", "ryco", { title: "Old name" });
    await node.setSession(thread, "ready");
    const update = (input: object) =>
      node.ok<HubAppRequest>("threads.update", {
        requestId: requestId(),
        threadId: thread,
        ...input,
      });
    expect((await update({ title: "New name", model: "fable 5.1" })).thread).toMatchObject({
      title: "New name",
      model: "Claude Fable 5.1",
    });
    expect((await update({ effort: "low" })).thread).toMatchObject({ title: "New name" });
    expect((await node.thread(thread))?.modelSelection).toEqual({
      instanceId: "claude",
      model: "claude-fable-5-1",
      options: [{ id: "effort", value: "low" }],
    });
    expect((await update({ archived: true })).thread?.archived).toBe(true);
    for (const [operation, input] of [
      ["threads.update", { title: "Again" }],
      ["threads.send", { message: "Hello" }],
    ] as const) {
      expect(
        await node.refused(operation, { requestId: requestId(), threadId: thread, ...input }),
      ).toEqual(["refused", expect.stringContaining("is archived")]);
    }
    expect((await update({ archived: false })).thread?.archived).toBe(false);
    expect(
      await node.refused("threads.update", { requestId: requestId(), threadId: thread }),
    ).toEqual(["invalid", expect.stringContaining("Say what to change")]);
  });

  it("changes a project's name and the default model new threads use", async () => {
    const updated = await node.ok<HubAppRequest>("projects.update", {
      requestId: requestId(),
      project: "notes",
      title: "Notes",
      defaultModel: "gpt 5.6 codex",
      defaultEffort: "high",
    });
    expect(updated).toMatchObject({
      state: "done",
      project: { title: "Notes", defaultModel: "GPT-5.6 Codex", isRepository: false },
    });
    const settings = await node.run(node.settings.getSettings);
    expect(settings.projectPreferences[ProjectId.make("notes")]?.initialModelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-5.6-codex",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    const { thread } = await node.ok<HubAppRequest>("threads.start", {
      requestId: requestId(),
      project: "Notes",
      prompt: "Go",
    });
    expect(thread?.model).toBe("GPT-5.6 Codex");
    expect(thread).not.toHaveProperty("speed");

    // New threads there run fast from now on, unless one is started at another speed.
    await node.ok<HubAppRequest>("projects.update", {
      requestId: requestId(),
      project: "Notes",
      defaultSpeed: "fast",
    });
    const start = (input: object) =>
      node.ok<HubAppRequest>("threads.start", {
        requestId: requestId(),
        project: "Notes",
        prompt: "Go",
        ...input,
      });
    expect((await start({})).thread?.speed).toBe("fast");
    expect((await start({ speed: "standard" })).thread).not.toHaveProperty("speed");
    expect(
      await node.refused("projects.update", {
        requestId: requestId(),
        project: "Notes",
        defaultSpeed: "ultrafast",
      }),
    ).toEqual(["invalid", expect.stringContaining("standard or fast")]);
    expect(
      await node.ok<HubAppRequest>("projects.update", {
        requestId: requestId(),
        project: "Notes",
        title: "Notes",
      }),
    ).toMatchObject({ state: "done", message: '"Notes" is like that already.' });
  });

  it("never adds a project without a person", async () => {
    const folder = join(node.root, "new-app");
    mkdirSync(folder);
    const input = { requestId: requestId(), path: folder };
    const asked = await node.ok<HubAppRequest>("projects.create", input);
    expect(asked).toMatchObject({ state: "waiting", project: null });
    const [proposal] = await activeRequests(node);
    expect(proposal?.principal).not.toHaveProperty("routine");
    const read = node.ok<HubAppRequest>("requests.read", {
      requestId: input.requestId,
      timeoutSeconds: 20,
    });
    await accept(node, proposal!);
    expect(await read).toMatchObject({
      state: "done",
      message: 'Added "new-app" as a project.',
      project: { title: "new-app", folder: "new-app" },
    });
    expect(
      await node.ok<HubAppRequest>("projects.create", { requestId: requestId(), path: folder }),
    ).toMatchObject({ state: "done", message: expect.stringContaining("already") });
    for (const path of [join(node.root, "missing"), join(node.root, "ryco")]) {
      expect(
        await node.refused(
          "projects.create",
          { requestId: requestId(), path },
          { access: { projectIds: ["notes"] }, connectionId: `hac_${"s".repeat(22)}` },
        ),
      ).toEqual(["failed", expect.stringContaining("cannot be added")]);
    }
    expect(
      await node.refused("projects.create", { requestId: requestId(), path: "code/app" }),
    ).toEqual(["invalid", expect.stringContaining("full path")]);
  });
});

describe("changes that wait for a person", () => {
  let node: HubAppsHarness;
  beforeAll(async () => {
    node = await createHubAppsHarness({
      settings: { hubApps: { enabled: true, approvals: "device" } },
    });
    await node.addProject("ryco", "Ryco");
  });
  afterAll(() => node.dispose());

  it("waits for approval on the device whatever the Hub says, then runs", async () => {
    const input = { requestId: requestId(), project: "ryco", prompt: "Fix it" };
    const asked = await node.ok<HubAppRequest>("threads.start", input, {
      access: { approvals: "none" },
      name: "ChatGPT (work)",
    });
    expect(asked).toMatchObject({
      state: "waiting",
      message: expect.stringContaining("open Ryco on the device"),
      thread: null,
    });
    const [proposal] = await activeRequests(node);
    expect(proposal).toMatchObject({
      status: "pending-user-approval",
      promptSummary: "ChatGPT (work) asks to start a thread",
      principal: {
        kind: "external-integration",
        label: "ChatGPT (work)",
        hubConnectionId: `hac_${"a".repeat(22)}`,
      },
    });
    expect(
      await node.ok<HubAppRequest>("requests.read", { requestId: input.requestId }),
    ).toMatchObject({ state: "waiting" });
    await accept(node, proposal!);
    expect(
      await node.ok<HubAppRequest>("requests.read", {
        requestId: input.requestId,
        timeoutSeconds: 20,
      }),
    ).toMatchObject({ state: "done", thread: { title: "Fix it" } });
  });

  it("tells the app when its person said no", async () => {
    const thread = await node.addThread("t1", "ryco");
    const input = { requestId: requestId(), threadId: thread, message: "Deploy" };
    expect(await node.ok<HubAppRequest>("threads.send", input)).toMatchObject({ state: "waiting" });
    const [proposal] = await activeRequests(node);
    await node.run(
      node.proposals.reject({
        proposalId: proposal!.proposalId,
        decidedAt: new Date().toISOString(),
      }),
    );
    expect(await node.ok<HubAppRequest>("requests.read", { requestId: input.requestId })).toEqual({
      requestId: input.requestId,
      state: "refused",
      message: "The request was declined in Ryco on the device.",
      thread: null,
      project: null,
    });
    expect((await node.thread(thread))?.followUpQueueSummary).toBeUndefined();
  });

  it("knows only this app's own requests", async () => {
    const input = { requestId: requestId(), project: "ryco", prompt: "Mine" };
    await node.ok("threads.start", input);
    expect(
      await node.refused(
        "requests.read",
        { requestId: input.requestId },
        { connectionId: `hac_${"b".repeat(22)}` },
      ),
    ).toEqual(["not-found", expect.stringContaining("made no request")]);
  });
});

describe("access that changed after a request", () => {
  let node: HubAppsHarness;
  beforeAll(async () => {
    node = await createHubAppsHarness();
    await node.addProject("ryco", "Ryco");
  });
  afterAll(() => node.dispose());

  /** The proposal of a thread that was started, as the executor would check it again. */
  const startedProposal = async (access?: Parameters<HubAppsHarness["call"]>[2]) => {
    const { requestId: id } = await node.ok<HubAppRequest>(
      "threads.start",
      { requestId: requestId(), project: "ryco", prompt: "Go", workspace: "local" },
      access,
    );
    const proposal = (await node.run(node.proposals.getQueue({}))).recent.find(
      (candidate) => candidate.requestId === id,
    )!;
    expect(proposal.principal).toMatchObject({ routine: true });
    return proposal;
  };
  const recheck = (proposal: AgentControlProposal) =>
    node.run(
      Effect.flatMap(Effect.service(AgentControlActionValidator), (validator) =>
        validator
          .revalidateExecution(proposal)
          .pipe(Effect.match({ onSuccess: () => "runs", onFailure: ({ reason }) => reason })),
      ),
    );

  it("stops a change nobody approved once either side asks for approval or lowers the ceiling", async () => {
    const proposal = await startedProposal();
    expect(await recheck(proposal)).toBe("runs");
    const node_ = (hubApps: object) => node.run(node.settings.updateSettings({ hubApps }));

    await node_({ approvals: "device" });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node_({ approvals: "none", maxRuntimeMode: "auto" });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node_({ maxRuntimeMode: "full-access" });
    expect(await recheck(proposal)).toBe("runs");

    // The Hub's side arrives with the app's next request.
    await node.ok("projects.list", {}, { access: { approvals: "device" } });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node.ok("projects.list", {}, { access: { permissions: ["projects:read"] } });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node.ok("projects.list", {}, { access: { projectIds: ["other"] } });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node.ok("projects.list", {});
    expect(await recheck(proposal)).toBe("runs");

    await node_({ enabled: false });
    expect(await recheck(proposal)).toBe("caller-stale");
    await node_({ enabled: true });
  });

  it("never lets a standalone integration run without a person", async () => {
    const proposal = await startedProposal();
    const { principal } = proposal;
    if (principal.kind !== "external-integration") throw new Error("unexpected principal");
    const { hubConnectionId: _hub, ...standalone } = principal;
    await node.run(node.settings.updateSettings({ agentControl: { enabled: true } }));
    const submitted = await node.run(
      Effect.flatMap(Effect.service(AgentControlProposalStore), (store) =>
        store.submit({
          principal: standalone,
          requestId: AgentControlRequestId.make(`${proposal.requestId}-standalone`),
          plan: proposal.plan,
          riskTags: [],
          promptSummary: null,
          authorizeRoutine: true,
          now: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ),
    );
    expect(submitted.proposal.status).toBe("pending-user-approval");
    await node.run(node.settings.updateSettings({ agentControl: { enabled: false } }));
  });

  it("tells the app why a change it was promised failed", async () => {
    const folder = join(node.root, "later");
    mkdirSync(folder);
    const input = { requestId: requestId(), path: folder };
    await node.ok("projects.create", input);
    const proposal = (await activeRequests(node)).find(
      ({ requestId: id }) => id === input.requestId,
    );
    await node.addProject("later", "Later", { repository: false });
    await accept(node, proposal!);
    expect(
      await node.ok<HubAppRequest>("requests.read", {
        requestId: input.requestId,
        timeoutSeconds: 20,
      }),
    ).toMatchObject({
      state: "failed",
      message:
        "Another active project already uses this workspace directory. Use a new requestId to ask again.",
    });
  });
});
