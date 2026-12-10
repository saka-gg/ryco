/**
 * A fork carried from another node, end to end on this node ("B"): real SQLite, the real Git
 * driver, and a bare origin with two clones (the source machine "A" pushes, B fetches).
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  type CarriedThreadHistory,
  type ChatAttachment,
  CommandId,
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  THREAD_FORKED_ACTIVITY_KIND,
  type ThreadForkCarriedRequest,
  ThreadForkError,
  ThreadId,
} from "@ryco/contracts";
import { readThreadForkedActivity, threadFilesArriving } from "@ryco/shared/threadFork";
import { Effect } from "effect";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { buildContextHandoffDocument } from "../../orchestration/contextHandoff/ContextHandoffBuilder.ts";
import { threadForkIdentity } from "../forkLedger.ts";
import {
  createForkHarness,
  type ForkHarness,
  type ForkHarnessOptions,
  historyAt,
  seedProject,
} from "../threadFork.fixtures.ts";

const roots: string[] = [];
const harnesses: ForkHarness[] = [];

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.dispose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const projectId = ProjectId.make("project-on-b");

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function configure(repo: string) {
  git(repo, "config", "user.name", "Carried fixture");
  git(repo, "config", "user.email", "carried@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
}

/**
 * A bare origin, machine A's clone and machine B's clone. B cloned before A pushed `feature`,
 * so only a fetch on B can see it.
 */
async function machines() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-carried-git-")));
  roots.push(root);
  const origin = path.join(root, "origin.git");
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  await mkdir(origin);
  git(origin, "init", "--bare", "--initial-branch=main");
  git(root, "clone", origin, a);
  configure(a);
  await writeFile(path.join(a, "app.txt"), "v1\n");
  git(a, "add", ".");
  git(a, "commit", "-m", "first");
  git(a, "push", "origin", "main");
  git(root, "clone", origin, b);
  configure(b);
  git(a, "checkout", "-b", "feature");
  await writeFile(path.join(a, "app.txt"), "feature work\n");
  git(a, "commit", "-am", "feature work");
  git(a, "push", "-u", "origin", "feature");
  return { root, a, b, featureCommit: git(a, "rev-parse", "HEAD") };
}

async function harness(root: string, options: ForkHarnessOptions = {}) {
  const created = await createForkHarness({
    ...options,
    settings: { worktreeRoot: path.join(root, "worktrees"), ...options.settings },
  });
  harnesses.push(created);
  return created;
}

const turn = (index: number) =>
  `turn-on-a-${index}` as NonNullable<CarriedThreadHistory["messages"][number]["turnId"]>;

const history: CarriedThreadHistory = {
  schemaVersion: 1,
  source: {
    machineLabel: "Machine A",
    threadTitle: "Feature work",
    threadId: "thread-on-a" as CarriedThreadHistory["source"]["threadId"],
    environmentId: "environment-a" as CarriedThreadHistory["source"]["environmentId"],
    targetMachineLabel: "Machine B",
  },
  messages: [
    { role: "user", text: "Start the feature", createdAt: historyAt(0), turnId: turn(1) },
    { role: "assistant", text: "Started in app.txt", createdAt: historyAt(3), turnId: turn(1) },
    { role: "user", text: "Now push it", createdAt: historyAt(10), turnId: turn(2) },
    { role: "assistant", text: "Pushed feature", createdAt: historyAt(13), turnId: turn(2) },
  ],
  proposedPlans: [],
  turnOutcomes: [],
  model: { driver: ProviderDriverKind.make("codex"), model: "gpt-fixture" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

const carried = (
  forkKey: string,
  commit: string,
  baseRef = "origin/feature",
): ThreadForkCarriedRequest => ({
  forkKey,
  projectId,
  destination: { kind: "new-worktree", start: { kind: "base-ref", baseRef, commit } },
  history,
});

const carriedChat = (forkKey: string): ThreadForkCarriedRequest => ({
  forkKey,
  projectId: null,
  destination: { kind: "new-chat" },
  history,
});

/** Machine A adds a commit to `feature` and pushes it; returns the new commit. */
async function pushAnotherCommit(a: string, text: string) {
  await writeFile(path.join(a, "app.txt"), `${text}\n`);
  git(a, "commit", "-am", text);
  git(a, "push", "origin", "feature");
  return git(a, "rev-parse", "HEAD");
}

const forkWorktrees = (repo: string) =>
  git(repo, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("branch refs/heads/ryco/fork-"));

describe("ThreadFork carried from another machine", () => {
  it("fetches the branch with this node's remote and creates the fork in a new worktree", async () => {
    const { root, a, b, featureCommit } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    expect(git(b, "branch", "-r")).not.toContain("origin/feature");
    const aBefore = git(a, "for-each-ref", "--format=%(refname) %(objectname)");

    const forkKey = "carried-worktree-key-0001";
    const result = await h.run(h.forks.forkCarried(carried(forkKey, featureCommit)));
    const forkThreadId = threadForkIdentity(forkKey).forkThreadId;
    expect(result).toMatchObject({
      threadId: forkThreadId,
      projectId,
      replayed: false,
      providerContext: "handoff",
      checkout: { kind: "new-worktree", start: "base-ref", baseRef: "origin/feature" },
    });
    if (result.checkout.kind !== "new-worktree") throw new Error("expected a new worktree");
    // B fetched origin/feature itself and started the fork's own branch there.
    expect(git(b, "rev-parse", "refs/remotes/origin/feature")).toBe(featureCommit);
    expect(git(result.checkout.worktreePath, "rev-parse", "HEAD")).toBe(featureCommit);
    expect(result.checkout.branch).toMatch(/^ryco\/fork-[0-9a-f]{8}$/);
    expect(await readFile(path.join(result.checkout.worktreePath, "app.txt"), "utf8")).toBe(
      "feature work\n",
    );
    expect(result.checkout.worktreePath.startsWith(path.join(root, "worktrees"))).toBe(true);
    expect(forkWorktrees(b)).toHaveLength(1);
    // Machine A was never touched.
    expect(git(a, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(aBefore);

    const fork = await h.detail(forkThreadId);
    expect(fork?.worktreePath).toBe(result.checkout.worktreePath);
    expect(fork?.messages.map((message) => message.text)).toEqual(
      history.messages.map((message) => message.text),
    );
    expect(fork?.lineage).toMatchObject({ relationship: "forked" });
    const provenance = fork?.activities.find(
      (activity) => activity.kind === THREAD_FORKED_ACTIVITY_KIND,
    );
    expect(provenance === undefined ? null : readThreadForkedActivity(provenance)).toMatchObject({
      providerContext: "handoff",
      checkout: { kind: "new-worktree", baseRef: "origin/feature" },
      origin: { kind: "other-machine", machineLabel: "Machine A", sourceThreadId: "thread-on-a" },
    });
    // A conversation-only fork is no move: it never names a destination, whatever was sent.
    expect(
      provenance === undefined ? null : readThreadForkedActivity(provenance)?.origin,
    ).not.toHaveProperty("targetMachineLabel");

    // The first send hands the carried conversation to a fresh session as a fork handoff.
    const firstMessageId = MessageId.make("carried-first-own-message");
    await h.run(
      h.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("carried-first-turn"),
        threadId: forkThreadId,
        message: { messageId: firstMessageId, role: "user", text: "Continue", attachments: [] },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      }),
    );
    const sent = await h.detail(forkThreadId);
    const handoff = sent?.activities.find(
      (activity) => activity.kind === CONTEXT_HANDOFF_ACTIVITY_KIND,
    );
    expect(handoff?.payload).toMatchObject({ reason: "fork", status: "requested" });
    const endpoint = {
      providerInstanceId: ProviderInstanceId.make("codex"),
      driverKind: ProviderDriverKind.make("codex"),
      modelSlug: "gpt-fixture",
    };
    const built = buildContextHandoffDocument({
      thread: sent!,
      targetMessageId: firstMessageId,
      source: endpoint,
      target: endpoint,
    });
    expect(built.document.messages.map((message) => message.text)).toEqual(
      history.messages.map((message) => message.text),
    );
  });

  it("refuses a branch this node cannot fetch, before recording anything", async () => {
    const { root, b, featureCommit } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    const missing = await h.run(
      Effect.flip(
        h.forks.forkCarried(carried("carried-missing-0001", featureCommit, "origin/not-pushed")),
      ),
    );
    expect(missing).toBeInstanceOf(ThreadForkError);
    expect(missing).toMatchObject({ reason: "base-ref-unavailable", attempt: "none" });
    const elsewhere = await h.run(
      Effect.flip(
        h.forks.forkCarried(carried("carried-upstream-0001", featureCommit, "upstream/feature")),
      ),
    );
    expect(elsewhere).toMatchObject({ reason: "base-ref-invalid", attempt: "none" });
    expect(await h.ledgerRows()).toEqual([]);
    expect(forkWorktrees(b)).toEqual([]);
  });

  it("starts from the carried commit, not a newer tip of origin", async () => {
    const { root, a, b, featureCommit } = await machines();
    const newer = await pushAnotherCommit(a, "work pushed after the conversation");
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    const result = await h.run(h.forks.forkCarried(carried("carried-pinned-0001", featureCommit)));
    if (result.checkout.kind !== "new-worktree") throw new Error("expected a new worktree");
    expect(git(b, "rev-parse", "refs/remotes/origin/feature")).toBe(newer);
    expect(git(result.checkout.worktreePath, "rev-parse", "HEAD")).toBe(featureCommit);
    expect(result.checkout.baseRef).toBe("origin/feature");
  });

  it("refuses unless this node's origin holds the carried commit", async () => {
    const { root, a, b } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    // A commit only machine A has (never pushed), as when B's origin is another repository.
    await writeFile(path.join(a, "app.txt"), "not pushed\n");
    git(a, "commit", "-am", "not pushed");
    const unpushed = git(a, "rev-parse", "HEAD");
    const unknown = await h.run(
      Effect.flip(h.forks.forkCarried(carried("carried-unknown-0001", unpushed))),
    );
    expect(unknown).toMatchObject({
      reason: "base-ref-unavailable",
      retryable: true,
      attempt: "none",
    });
    expect(unknown.message).toContain(`does not contain ${unpushed.slice(0, 12)}`);
    // A commit B knows, but not on origin/feature (the branch was rewritten, or another branch).
    git(a, "checkout", "-b", "side", "main");
    await writeFile(path.join(a, "side.txt"), "side\n");
    git(a, "add", ".");
    git(a, "commit", "-m", "side");
    git(a, "push", "origin", "side");
    const side = git(a, "rev-parse", "HEAD");
    git(b, "fetch", "origin", "side");
    const elsewhere = await h.run(
      Effect.flip(h.forks.forkCarried(carried("carried-elsewhere-0001", side))),
    );
    expect(elsewhere).toMatchObject({ reason: "base-ref-unavailable", attempt: "none" });
    expect(await h.ledgerRows()).toEqual([]);
    expect(forkWorktrees(b)).toEqual([]);
  });

  it("fetches the branch again even right after another fetch of it", async () => {
    const { root, a, b } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    // The composer prefetched origin/feature a moment ago; then A pushed again.
    await h.run(
      Effect.flatMap(Effect.service(GitWorkflowService), (gitWorkflow) =>
        gitWorkflow.prefetchWorktreeBase({ cwd: b, refName: "origin/feature" }),
      ),
    );
    const pushed = await pushAnotherCommit(a, "pushed right before the fork");
    const result = await h.run(h.forks.forkCarried(carried("carried-fresh-0001", pushed)));
    if (result.checkout.kind !== "new-worktree") throw new Error("expected a new worktree");
    expect(git(result.checkout.worktreePath, "rev-parse", "HEAD")).toBe(pushed);
  });

  it("fetches before it takes a fork permit, so a slow remote holds up no other fork", async () => {
    const { root, b, featureCommit } = await machines();
    let fetchStarted!: () => void;
    const fetching = new Promise<void>((resolve) => (fetchStarted = resolve));
    let releaseFetch!: () => void;
    const released = new Promise<void>((resolve) => (releaseFetch = resolve));
    const h = await harness(root, {
      chatsRoot: path.join(root, "chats"),
      service: { maxConcurrentForks: 1 },
      prefetchWorktreeBase: (real) => (input) =>
        Effect.promise(async () => {
          fetchStarted();
          await released;
        }).pipe(Effect.andThen(real(input))),
    });
    await seedProject(h, { projectId, workspaceRoot: b });
    const slow = h.run(h.forks.forkCarried(carried("carried-slow-remote-0001", featureCommit)));
    await fetching;
    // The only permit is free while the slow fork waits for its remote.
    const chat = await h.run(h.forks.forkCarried(carriedChat("carried-while-fetching-0001")));
    expect(chat).toMatchObject({ replayed: false, checkout: { kind: "new-chat" } });
    releaseFetch();
    expect(await slow).toMatchObject({ replayed: false, checkout: { kind: "new-worktree" } });
  });

  it("finishes once after a restart that stopped it past checkout-ready", async () => {
    const { root, b, featureCommit } = await machines();
    const databasePath = path.join(root, "state.sqlite");
    const forkKey = "carried-restart-key-0001";
    const forkThreadId = threadForkIdentity(forkKey).forkThreadId;
    const first = await harness(root, {
      databasePath,
      service: {
        onRunPoint: (point) =>
          point === "provider-ready" ? Effect.die(new Error("simulated crash")) : Effect.void,
      },
    });
    await seedProject(first, { projectId, workspaceRoot: b });
    const stopped = await first.run(
      Effect.flip(first.forks.forkCarried(carried(forkKey, featureCommit))),
    );
    expect(stopped).toMatchObject({ retryable: true, attempt: "running" });
    expect(await first.ledgerRows()).toEqual([{ forkKey, phase: "provider-ready" }]);
    expect(forkWorktrees(b)).toHaveLength(1);
    await first.dispose();
    harnesses.splice(harnesses.indexOf(first), 1);

    const second = await harness(root, { databasePath });
    await second.run(second.forks.recover());
    expect(await second.ledgerRows()).toEqual([{ forkKey, phase: "completed" }]);
    expect((await second.threadIds()).filter((id) => id === forkThreadId)).toHaveLength(1);
    expect(forkWorktrees(b)).toHaveLength(1);
    expect((await second.detail(forkThreadId))?.messages).toHaveLength(history.messages.length);
    const replay = await second.run(second.forks.forkCarried(carried(forkKey, featureCommit)));
    expect(replay).toMatchObject({ threadId: forkThreadId, replayed: true });
  });

  it("refuses a carried publication that names a local source, inherits activity or shares a checkout", async () => {
    const { root, b } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    const forkThreadId = ThreadId.make("fork-forged-carried");
    const localThread = ThreadId.make("local-thread-on-b");
    await h.run(
      h.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("seed-local-thread-on-b"),
        threadId: localThread,
        projectId,
        title: "Local",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-fixture" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: historyAt(0),
      }),
    );
    const sourceMessageId = MessageId.make("carried-0001");
    const message = (id: string) => ({
      id: MessageId.make(`${forkThreadId}:inherited:${id}`),
      role: "assistant" as const,
      text: "Reply",
      turnId: turn(1),
      streaming: false,
      createdAt: historyAt(3),
      updatedAt: historyAt(3),
    });
    const publication = (sourceThreadId: ThreadId, overrides: Record<string, unknown> = {}) => ({
      type: "thread.fork.create" as const,
      commandId: CommandId.make(
        `forged-carried-${Object.keys(overrides).join("-") || sourceThreadId}`,
      ),
      threadId: forkThreadId,
      projectId,
      title: "Forged (fork)",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-fixture" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      createdAt: historyAt(20),
      sourceThreadId,
      sourceMessageId,
      sourceTurnId: turn(1),
      worktreeId: null,
      newWorktree: null,
      messages: [message("carried-0001")],
      proposedPlans: [],
      activities: [],
      forked: {
        schemaVersion: 1 as const,
        sourceThreadId,
        sourceMessageId,
        sourceTurnId: turn(1),
        sourceTitle: "Forged",
        inheritedMessageCount: 1,
        providerContext: "handoff" as const,
        checkout: { kind: "new-chat" as const, folder: b },
        notices: [],
        origin: {
          kind: "other-machine" as const,
          machineLabel: "Machine A",
          sourceEnvironmentId: "environment-a" as never,
          sourceThreadId: "thread-on-a" as never,
          sourceThreadTitle: "Forged",
        },
      },
      ...overrides,
    });
    const refused = (command: ReturnType<typeof publication>) =>
      h.run(Effect.flip(h.engine.dispatch(command as never))).then((error) => String(error));
    const placeholder = ThreadId.make(`${forkThreadId}:origin`);
    expect(await refused(publication(localThread))).toContain("has no local source");
    expect(
      await refused(
        publication(placeholder, {
          activities: [
            {
              id: `${forkThreadId}:inherited:tool`,
              tone: "tool",
              kind: "tool.completed",
              summary: "Ran a tool",
              payload: {},
              turnId: turn(1),
              createdAt: historyAt(2),
            },
          ],
        }),
      ),
    ).toContain("inherits only user and assistant text");
    expect(
      await refused(publication(placeholder, { worktreeId: "worktree-shared-on-b" })),
    ).toContain("has a checkout of its own");
    expect(await h.threadIds()).toEqual([localThread]);
  });
});

/**
 * "Continue on another computer": the client exported A's checkout (`projects.exportStart`) and
 * uploaded its commits bundle and changes patch to B as project copy transfers; the fork claims
 * them by id. The fake below stands in for the claimed files.
 */
describe("ThreadFork carried with its workspace", () => {
  const BUNDLE_ID = "6f2b1c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
  const PATCH_ID = "7a3c2d4e-5f6a-4b7c-9d8e-9f0a1b2c3d4e";
  const STAGED_ID = "9c5e4f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a";

  /** A's unpushed commit on `feature` and every kind of uncommitted change, exported. */
  async function exportWorkspace(root: string, a: string) {
    await writeFile(path.join(a, "local.txt"), "only on A\n");
    git(a, "add", "local.txt");
    git(a, "commit", "-m", "unpushed on A");
    const commit = git(a, "rev-parse", "HEAD");
    await writeFile(path.join(a, "app.txt"), "uncommitted on A\n");
    await writeFile(path.join(a, "new.txt"), "untracked on A\n");
    await writeFile(path.join(a, "staged.txt"), "only staged on A\n");
    git(a, "add", "staged.txt");
    const staged = path.join(root, "staged.patch");
    git(a, "diff", "--cached", "--binary", "--full-index", `--output=${staged}`, "HEAD");
    const bundle = path.join(root, "commits.bundle");
    git(a, "bundle", "create", bundle, "HEAD", "--not", "--remotes=origin");
    const index = path.join(root, "export-index");
    await writeFile(index, await readFile(path.join(a, ".git", "index")));
    const withIndex = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync("git", ["add", "-A"], { cwd: a, env: withIndex });
    const patch = path.join(root, "changes.patch");
    execFileSync(
      "git",
      ["diff", "--cached", "--binary", "--full-index", `--output=${patch}`, "HEAD"],
      {
        cwd: a,
        env: withIndex,
      },
    );
    return { commit, bundle, patch, staged };
  }

  function transfers(files: Record<string, string>) {
    const claims: string[] = [];
    const releases: string[] = [];
    const shape = {
      claimForImport: ({ importId, transfers: wanted }) =>
        Effect.sync(() => {
          claims.push(importId);
          return wanted.map((entry) => ({
            transferId: entry.transferId,
            purpose: entry.purpose,
            path: files[entry.transferId]!,
            byteLength: 1,
            sha256: "0".repeat(64),
          }));
        }),
      releaseImport: (importId) => Effect.sync(() => void releases.push(importId)),
    } as Partial<NonNullable<ForkHarnessOptions["projectTransfers"]>>;
    return {
      claims,
      releases,
      shape: shape as NonNullable<ForkHarnessOptions["projectTransfers"]>,
    };
  }

  const workspaceRequest = (
    forkKey: string,
    commit: string,
    options: {
      readonly bundle: boolean;
      readonly patch: boolean;
      readonly staged?: boolean;
      readonly attachments?: string;
      readonly history?: CarriedThreadHistory;
    },
  ): ThreadForkCarriedRequest => ({
    forkKey,
    projectId,
    destination: {
      kind: "new-worktree",
      start: {
        kind: "workspace",
        workspace: {
          commit,
          branch: "feature",
          commitsTransferId: options.bundle ? BUNDLE_ID : null,
          unpushedCommitCount: options.bundle ? 1 : 0,
          changesTransferId: options.patch ? PATCH_ID : null,
          ...(options.attachments === undefined
            ? {}
            : { attachmentsTransferId: options.attachments }),
          ...(options.staged === true ? { stagedTransferId: STAGED_ID } : {}),
        },
      },
    },
    history: options.history ?? history,
  });

  it("starts a worktree at the unpushed commit with the changes uncommitted, in approval-required mode", async () => {
    const { root, a, b } = await machines();
    const exported = await exportWorkspace(root, a);
    const aBefore = {
      refs: git(a, "for-each-ref", "--format=%(refname) %(objectname)"),
      status: git(a, "status", "--porcelain"),
    };
    const fake = transfers({
      [BUNDLE_ID]: exported.bundle,
      [PATCH_ID]: exported.patch,
      [STAGED_ID]: exported.staged,
    });
    const h = await harness(root, { projectTransfers: fake.shape });
    await seedProject(h, { projectId, workspaceRoot: b });

    const forkKey = "carried-workspace-key-0001";
    const result = await h.run(
      h.forks.forkCarried(
        workspaceRequest(forkKey, exported.commit, { bundle: true, patch: true, staged: true }),
      ),
    );
    const forkThreadId = threadForkIdentity(forkKey).forkThreadId;
    if (result.checkout.kind !== "new-worktree") throw new Error("expected a new worktree");
    const worktree = result.checkout.worktreePath;
    expect(git(worktree, "rev-parse", "HEAD")).toBe(exported.commit);
    expect(await readFile(path.join(worktree, "local.txt"), "utf8")).toBe("only on A\n");
    expect(await readFile(path.join(worktree, "app.txt"), "utf8")).toBe("uncommitted on A\n");
    expect(await readFile(path.join(worktree, "new.txt"), "utf8")).toBe("untracked on A\n");
    expect(
      git(worktree, "status", "--porcelain")
        .split("\n")
        .map((line) => line.trim())
        .toSorted(),
    ).toEqual(["?? new.txt", "A  staged.txt", "M app.txt"]);
    // Staged stays staged, unstaged stays unstaged: exactly as on A.
    expect(git(worktree, "status", "--porcelain")).toBe(aBefore.status);
    // B's own checkout is untouched.
    expect(git(b, "status", "--porcelain")).toBe("");

    const fork = await h.detail(forkThreadId);
    expect(fork?.runtimeMode).toBe("approval-required");
    expect(fork?.worktreePath).toBe(worktree);
    // The claimed files were released once the fork was recorded.
    expect(fake.claims).toHaveLength(1);
    expect(fake.releases).toEqual(fake.claims);
    // A was never touched.
    expect(git(a, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(aBefore.refs);
    expect(git(a, "status", "--porcelain")).toBe(aBefore.status);

    // A retry of the same move answers the same fork.
    const replay = await h.run(
      h.forks.forkCarried(
        workspaceRequest(forkKey, exported.commit, { bundle: true, patch: true, staged: true }),
      ),
    );
    expect(replay).toMatchObject({ threadId: forkThreadId, replayed: true });
  });

  it("carries the attachments and the thread's state with it, the queue held", async () => {
    const ATTACHMENTS_ID = "8b4d3e5f-6a7b-4c8d-ae9f-0a1b2c3d4e5f";
    const { root, b, featureCommit } = await machines();
    // A's attachment store, packed as A's export packs it.
    const store = path.join(root, "a-attachments");
    await mkdir(store);
    const imageId = "thread-on-a-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const logId = "thread-on-a-2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e-txt";
    await writeFile(path.join(store, `${imageId}.png`), "png bytes");
    await writeFile(path.join(store, logId), "log bytes");
    const archive = path.join(root, "thread-attachments.tar.gz");
    const tar = await import("tar");
    await tar.create({ gzip: true, file: archive, cwd: store, portable: true }, [
      `${imageId}.png`,
      logId,
    ]);
    const image = {
      type: "image" as const,
      id: imageId,
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 9,
    };
    const log = {
      type: "file" as const,
      id: logId,
      name: "build.txt",
      mimeType: "text/plain",
      sizeBytes: 9,
    };
    const moved: CarriedThreadHistory = {
      ...history,
      messages: history.messages.map((message, index) =>
        index === 0 ? { ...message, attachments: [image] } : message,
      ),
      state: {
        goal: {
          objective: "Ship the feature",
          status: "active",
          tokenBudget: 10_000,
          tokensUsed: 2_000,
          timeUsedSeconds: 60,
          createdAt: historyAt(1),
        },
        tags: ["Client", "Urgent"],
        snooze: { until: "2099-01-01T00:00:00.000Z", at: historyAt(14) },
        settlement: { override: "active", settledAt: null },
        manualPosition: 3,
        followUpQueue: {
          entries: [
            {
              text: "Then add a test",
              model: { driver: ProviderDriverKind.make("claudeAgent"), model: "claude-fixture" },
              interactionMode: "default",
              attachments: [log],
              createdAt: historyAt(15),
            },
          ],
          hold: null,
        },
      },
    };
    const fake = transfers({ [ATTACHMENTS_ID]: archive });
    const h = await harness(root, { projectTransfers: fake.shape });
    await seedProject(h, { projectId, workspaceRoot: b });

    const forkKey = "carried-workspace-state-0001";
    await h.run(
      h.forks.forkCarried(
        workspaceRequest(forkKey, featureCommit, {
          bundle: false,
          patch: false,
          attachments: ATTACHMENTS_ID,
          history: moved,
        }),
      ),
    );
    const forkThreadId = threadForkIdentity(forkKey).forkThreadId;
    const fork = await h.detail(forkThreadId);
    // A moved thread keeps its title; its attachments are stored under ids of its own.
    expect(fork?.title).toBe("Feature work");
    const [carriedImage] = fork?.messages[0]?.attachments ?? [];
    expect(carriedImage).toMatchObject({ type: "image", name: "screen.png" });
    expect(carriedImage?.id).not.toBe(image.id);
    const stored = async (attachment: ChatAttachment | undefined) =>
      readFile(
        resolveAttachmentPath({
          attachmentsDir: h.config.attachmentsDir,
          attachment: attachment!,
        })!,
        "utf8",
      );
    expect(await stored(carriedImage)).toBe("png bytes");

    expect(fork?.goal).toMatchObject({
      objective: "Ship the feature",
      status: "active",
      tokenBudget: 10_000,
      tokensUsed: 2_000,
      timeUsedSeconds: 60,
    });
    expect(fork?.tags).toEqual(["Client", "Urgent"]);
    expect(fork?.snoozedUntil).toBe("2099-01-01T00:00:00.000Z");
    expect(fork?.settledOverride).toBe("active");
    expect(fork?.manualPosition).toBe(3);
    // The queue arrives held, in approval-required mode, with this node's instance of its driver.
    const queue = fork?.followUpQueue;
    expect(queue?.hold).toMatchObject({ reason: "paused" });
    expect(queue?.hold?.detail).toContain("Machine A");
    expect(queue?.entries).toHaveLength(1);
    const [entry] = queue?.entries ?? [];
    expect(entry).toMatchObject({
      text: "Then add a test",
      modelSelection: { instanceId: "claudeAgent", model: "claude-fixture" },
      runtimeMode: "approval-required",
      status: "queued",
      author: "user",
    });
    expect(entry?.attachments[0]?.id).not.toBe(logId);
    expect(await stored(entry?.attachments[0])).toBe("log bytes");
    expect(fake.releases).toEqual(fake.claims);
  });

  it("refuses changes that do not apply, recording nothing and leaving no worktree", async () => {
    const { root, a, b, featureCommit } = await machines();
    const broken = path.join(root, "broken.patch");
    await writeFile(
      broken,
      "diff --git a/missing.txt b/missing.txt\n--- a/missing.txt\n+++ b/missing.txt\n@@ -1 +1 @@\n-gone\n+changed\n",
    );
    const fake = transfers({ [PATCH_ID]: broken });
    const h = await harness(root, { projectTransfers: fake.shape });
    await seedProject(h, { projectId, workspaceRoot: b });
    const refused = await h.run(
      Effect.flip(
        h.forks.forkCarried(
          workspaceRequest("carried-workspace-bad-0001", featureCommit, {
            bundle: false,
            patch: true,
          }),
        ),
      ),
    );
    expect(refused).toBeInstanceOf(ThreadForkError);
    expect(refused).toMatchObject({ reason: "preparation-failed" });
    expect(String(refused.message)).toContain("could not be laid over");
    // The claimed files went with the refusal: nothing is left behind for a key never retried.
    expect(fake.claims).toHaveLength(1);
    expect(fake.releases).toEqual(fake.claims);
    expect(await h.threadIds()).toEqual([]);
    expect(forkWorktrees(b)).toHaveLength(0);
    expect(git(b, "for-each-ref", "refs/ryco")).toBe("");
    expect(git(a, "status", "--porcelain")).toBe("");
  });

  it("opens a moved thread at once, blocked until its files arrive in a worktree", async () => {
    const ATTACHMENTS_ID = "5d7f6a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
    const { root, a, b } = await machines();
    const exported = await exportWorkspace(root, a);
    const aStatus = git(a, "status", "--porcelain");
    const store = path.join(root, "a-attachments");
    await mkdir(store);
    const imageId = "thread-on-a-4c5d6e7f-8a9b-4c0d-9e1f-2a3b4c5d6e7f";
    await writeFile(path.join(store, `${imageId}.png`), "png bytes");
    const archive = path.join(root, "thread-attachments.tar.gz");
    const tar = await import("tar");
    await tar.create({ gzip: true, file: archive, cwd: store, portable: true }, [`${imageId}.png`]);
    const image = {
      type: "image" as const,
      id: imageId,
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 9,
    };
    const moved: CarriedThreadHistory = {
      ...history,
      source: { ...history.source, tasks: [{ taskId: "task-login", title: "Login bugs" }] },
      messages: history.messages.map((message, index) =>
        index === 0 ? { ...message, attachments: [image] } : message,
      ),
    };
    const fake = transfers({
      [BUNDLE_ID]: exported.bundle,
      [PATCH_ID]: exported.patch,
      [STAGED_ID]: exported.staged,
      [ATTACHMENTS_ID]: archive,
    });
    const h = await harness(root, { projectTransfers: fake.shape });
    await seedProject(h, { projectId, workspaceRoot: b });

    // Step one: the conversation alone. The thread is there at once, at the project's root.
    const forkKey = "carried-arriving-key-0001";
    const forkThreadId = threadForkIdentity(forkKey).forkThreadId;
    const opened = await h.run(
      h.forks.forkCarried({
        forkKey,
        projectId,
        destination: { kind: "new-worktree", start: { kind: "arriving" } },
        history: moved,
      }),
    );
    expect(opened.threadId).toBe(forkThreadId);
    expect(fake.claims).toEqual([]);
    const arriving = await h.detail(forkThreadId);
    expect(arriving?.title).toBe("Feature work");
    expect(arriving?.runtimeMode).toBe("approval-required");
    expect(arriving?.worktreePath).toBeNull();
    expect(threadFilesArriving(arriving?.activities ?? [])).toEqual({ machineLabel: "Machine A" });
    expect(forkWorktrees(b)).toHaveLength(0);
    // A move's divider names both machines.
    const provenance = arriving?.activities.find(
      (activity) => activity.kind === THREAD_FORKED_ACTIVITY_KIND,
    );
    expect(
      provenance === undefined ? null : readThreadForkedActivity(provenance)?.origin,
    ).toMatchObject({
      machineLabel: "Machine A",
      targetMachineLabel: "Machine B",
      // The Tasks stay on A; the divider names them.
      tasks: [{ taskId: "task-login", title: "Login bugs" }],
    });

    // Nothing runs before the files are here: not a turn, not in B's own checkout.
    const turn = (commandId: string) =>
      h.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make(commandId),
        threadId: forkThreadId,
        message: {
          messageId: MessageId.make(`${commandId}-message`),
          role: "user",
          text: "Continue",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      });
    const blocked = await h.run(Effect.flip(turn("arriving-turn-blocked")));
    expect(String(blocked.message)).toContain("still arriving from Machine A");

    // An attachment the thread does not reference is refused before anything is written.
    const arrival = {
      forkKey,
      workspace: {
        commit: exported.commit,
        branch: "feature",
        commitsTransferId: BUNDLE_ID,
        unpushedCommitCount: 1,
        changesTransferId: PATCH_ID,
        stagedTransferId: STAGED_ID,
        attachmentsTransferId: ATTACHMENTS_ID,
      },
      attachments: [image],
    };
    const stranger = await h.run(
      Effect.flip(
        h.forks.forkCarriedArrive({
          ...arrival,
          attachments: [{ ...image, id: "thread-on-a-5d6e7f8a-9b0c-4d1e-8f2a-3b4c5d6e7f8a" }],
        }),
      ),
    );
    expect(stranger).toMatchObject({ reason: "history-invalid" });
    expect(fake.claims).toEqual([]);

    // Step two: the files. The thread moves into its new worktree, as A's checkout was.
    const result = await h.run(h.forks.forkCarriedArrive(arrival));
    expect(result.threadId).toBe(forkThreadId);
    const worktree = result.worktreePath;
    expect(git(worktree, "rev-parse", "HEAD")).toBe(exported.commit);
    expect(git(worktree, "status", "--porcelain")).toBe(aStatus);
    const arrived = await h.detail(forkThreadId);
    expect(arrived?.worktreePath).toBe(worktree);
    expect(arrived?.branch).toBe(result.branch);
    expect(arrived?.worktreeId).not.toBeNull();
    expect(threadFilesArriving(arrived?.activities ?? [])).toBeNull();
    const [carriedImage] = arrived?.messages[0]?.attachments ?? [];
    expect(
      await readFile(
        resolveAttachmentPath({
          attachmentsDir: h.config.attachmentsDir,
          attachment: carriedImage!,
        })!,
        "utf8",
      ),
    ).toBe("png bytes");
    expect(fake.releases).toEqual(fake.claims);
    // Its pins went with the arrival; B's own checkout is untouched.
    expect(git(b, "for-each-ref", "refs/ryco")).toBe("");
    expect(git(b, "status", "--porcelain")).toBe("");

    // Now it may run turns; a repeat of the arrival answers the same worktree.
    await h.run(turn("arrived-turn"));
    expect(await h.run(h.forks.forkCarriedArrive(arrival))).toEqual(result);
    expect(fake.claims).toHaveLength(1);
  });

  describe("after a crash during an arrival", () => {
    /**
     * A moved thread still waiting for its files, and what a crash right after `git worktree add`
     * leaves: the worktree on the arrival's branch, at its base, and the arrival record.
     */
    async function interruptedArrival(
      options: { readonly databasePath?: string; readonly forkKey: string } & {
        readonly commitInStray?: boolean;
      },
    ) {
      const { root, a, b } = await machines();
      const exported = await exportWorkspace(root, a);
      const fake = transfers({
        [BUNDLE_ID]: exported.bundle,
        [PATCH_ID]: exported.patch,
        [STAGED_ID]: exported.staged,
      });
      const h = await harness(root, {
        projectTransfers: fake.shape,
        ...(options.databasePath === undefined ? {} : { databasePath: options.databasePath }),
      });
      await seedProject(h, { projectId, workspaceRoot: b });
      const { forkKey } = options;
      await h.run(
        h.forks.forkCarried({
          forkKey,
          projectId,
          destination: { kind: "new-worktree", start: { kind: "arriving" } },
          history,
        }),
      );
      const branch = threadForkIdentity(forkKey).branch(DEFAULT_WORKTREE_BRANCH_PREFIX);
      const stray = path.join(root, "worktrees", "stray-arrival");
      const baseCommit = git(b, "rev-parse", "HEAD");
      git(b, "worktree", "add", "-b", branch, stray, baseCommit);
      if (options.commitInStray === true) {
        await writeFile(path.join(stray, "work.txt"), "someone's work\n");
        git(stray, "add", "work.txt");
        git(stray, "commit", "-m", "work in the stray worktree");
      }
      const written = await h.run(
        h.ledger.compareAndSetPhase({
          forkKey,
          expectedPhase: "completed",
          nextPhase: "completed",
          patch: {
            arrival: {
              worktreeId: threadForkIdentity(forkKey).worktreeId,
              branch,
              worktreePath: stray,
              repositoryRoot: b,
              baseCommit,
              startedAt: new Date().toISOString(),
            },
          },
          updatedAt: new Date().toISOString(),
        }),
      );
      expect(written._tag).toBe("Some");
      const arrival = {
        forkKey,
        workspace: {
          commit: exported.commit,
          branch: "feature",
          commitsTransferId: BUNDLE_ID,
          unpushedCommitCount: 1,
          changesTransferId: PATCH_ID,
          stagedTransferId: STAGED_ID,
        },
        attachments: [],
      };
      return { root, a, b, h, branch, stray, arrival, exported };
    }

    const branchExists = (repo: string, branch: string) =>
      git(repo, "branch", "--list", branch).length > 0;

    it("removes the stray worktree and branch on the next attempt, then arrives", async () => {
      const m = await interruptedArrival({ forkKey: "carried-crash-retry-0001" });
      const result = await m.h.run(m.h.forks.forkCarriedArrive(m.arrival));
      // The stray went first: the arrival took its branch name and worked.
      expect(result.branch).toBe(m.branch);
      expect(result.worktreePath).not.toBe(m.stray);
      expect(forkWorktrees(m.b)).toEqual([`branch refs/heads/${m.branch}`]);
      expect(existsSync(m.stray)).toBe(false);
      expect(git(result.worktreePath, "rev-parse", "HEAD")).toBe(m.exported.commit);
      expect(await m.h.run(m.h.ledger.listPendingArrivals())).toEqual([]);
      expect(git(m.b, "for-each-ref", "refs/ryco")).toBe("");
      // Idempotent: the same move id answers with the same worktree.
      expect(await m.h.run(m.h.forks.forkCarriedArrive(m.arrival))).toEqual(result);
    });

    it("keeps a stray worktree that holds commits, and says so", async () => {
      const m = await interruptedArrival({
        forkKey: "carried-crash-kept-0001",
        commitInStray: true,
      });
      const refused = await m.h.run(Effect.flip(m.h.forks.forkCarriedArrive(m.arrival)));
      expect(refused).toMatchObject({ reason: "destination-unavailable" });
      expect(String(refused.message)).toContain(m.stray);
      expect(git(m.stray, "log", "-1", "--format=%s")).toBe("work in the stray worktree");
      expect(branchExists(m.b, m.branch)).toBe(true);
      // Settled once: the record is gone, the thread still waits for its files.
      expect(await m.h.run(m.h.ledger.listPendingArrivals())).toEqual([]);
      const thread = await m.h.detail(threadForkIdentity("carried-crash-kept-0001").forkThreadId);
      expect(threadFilesArriving(thread?.activities ?? [])).toEqual({
        machineLabel: "Machine A",
      });
    });

    it("cleans up on the next start, leaving the thread waiting for its files", async () => {
      const forkKey = "carried-crash-restart-0001";
      const scratch = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-carried-db-")));
      roots.push(scratch);
      const databasePath = path.join(scratch, "state.sqlite");
      const m = await interruptedArrival({ forkKey, databasePath });
      await m.h.dispose();
      harnesses.splice(harnesses.indexOf(m.h), 1);

      const second = await harness(m.root, { databasePath });
      await second.run(second.forks.recover());
      expect(forkWorktrees(m.b)).toEqual([]);
      expect(existsSync(m.stray)).toBe(false);
      expect(branchExists(m.b, m.branch)).toBe(false);
      expect(await second.run(second.ledger.listPendingArrivals())).toEqual([]);
      const thread = await second.detail(threadForkIdentity(forkKey).forkThreadId);
      expect(thread?.worktreePath).toBeNull();
      expect(threadFilesArriving(thread?.activities ?? [])).toEqual({
        machineLabel: "Machine A",
      });
    });

    it("only forgets the record once the thread moved into its worktree", async () => {
      const m = await interruptedArrival({ forkKey: "carried-crash-moved-0001" });
      // The arrival itself finished; only the record's clearing was lost.
      await m.h.run(m.h.forks.forkCarriedArrive(m.arrival));
      const arrived = await m.h.detail(threadForkIdentity("carried-crash-moved-0001").forkThreadId);
      const worktreePath = arrived!.worktreePath!;
      await m.h.run(
        m.h.ledger.compareAndSetPhase({
          forkKey: m.arrival.forkKey,
          expectedPhase: "completed",
          nextPhase: "completed",
          patch: {
            arrival: {
              worktreeId: threadForkIdentity(m.arrival.forkKey).worktreeId,
              branch: arrived!.branch!,
              worktreePath,
              repositoryRoot: m.b,
              baseCommit: m.exported.commit,
              startedAt: new Date().toISOString(),
            },
          },
          updatedAt: new Date().toISOString(),
        }),
      );
      await m.h.run(m.h.forks.recover());
      expect(await m.h.run(m.h.ledger.listPendingArrivals())).toEqual([]);
      expect(forkWorktrees(m.b)).toHaveLength(1);
      expect(existsSync(worktreePath)).toBe(true);
      expect(git(worktreePath, "rev-parse", "HEAD")).toBe(m.exported.commit);
    });
  });

  it("is refused as unavailable on a node without project copy transfers", async () => {
    const { root, b, featureCommit } = await machines();
    const h = await harness(root);
    await seedProject(h, { projectId, workspaceRoot: b });
    const refused = await h.run(
      Effect.flip(
        h.forks.forkCarried(
          workspaceRequest("carried-workspace-old-0001", featureCommit, {
            bundle: false,
            patch: false,
          }),
        ),
      ),
    );
    expect(refused).toMatchObject({ reason: "unavailable" });
    expect(await h.threadIds()).toEqual([]);
  });
});
