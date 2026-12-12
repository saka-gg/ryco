/**
 * Independent WebSocket clients and isolated Ryco nodes. No container,
 * external tracker, provider, or existing Ryco home is needed.
 *
 * RYCO_TEST_WORK_TRACKING_E2E=1 bun run --cwd scripts test:e2e:cross-node -- workTracking.e2e.ts
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { EnvironmentId, ProjectId, ThreadId, WS_METHODS } from "@ryco/contracts";
import { Effect, Queue, Stream } from "effect";
import { expect, it } from "vitest";

import {
  connectCliRemote,
  type CliRemoteRpcClient,
} from "../../../apps/server/src/cliRemote/remotes.ts";
import {
  selectTaskView,
  useLocalTasksStore,
} from "../../../packages/client-runtime/src/state/tasks/store.ts";
import { createLocalTaskWriter } from "../../../packages/client-runtime/src/state/tasks/writes.ts";
import { pairOwner, registerProjectOnA, runCommand, startSourceNode } from "./harness.ts";

const projectId = ProjectId.make("tracking");
const ensureIssue = { kind: "issue", number: 42 } as const;
const create = (taskId: string) => ({
  taskId,
  projectId,
  title: "Investigate issue 42",
  notes: "",
  priority: "normal" as const,
  dueAt: null,
  threadGroup: "listed" as const,
  ensureIssue,
});

// Exercise the real tracker and repository RPC paths, replacing only the
// external CLI. There is no upstream transport or user configuration.
const issueCli = `#!/usr/bin/env node
const fs = require("node:fs");
const [kind, operation, number, flag, value] = process.argv.slice(2);
const pr = {
  id: "PR_42", number: 42, title: "Test review", url: "https://github.invalid/local/demo/pull/42",
  state: "OPEN", headRefOid: "a".repeat(40), baseRefOid: "b".repeat(40),
  baseRefName: "main", headRefName: "changes", mergedAt: null, body: "", comments: []
};
if (kind === "pr" && operation === "view" && number === "42") {
  process.stdout.write(JSON.stringify(pr));
  process.exit(0);
}
if (kind === "api" && operation === "graphql" && process.argv.includes("--input")) {
  const { query } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!query.includes("timelineItems") || query.includes("mutation ")) process.exit(1);
  process.stdout.write(JSON.stringify({data:{
    viewer:{login:"reviewer"}, repository:{viewerPermission:"WRITE",pullRequest:{
      ...pr, timelineItems:{nodes:[],pageInfo:{hasPreviousPage:false}},
      reviewThreads:{nodes:[],pageInfo:{hasNextPage:false}}
    }}
  }}));
  process.exit(0);
}
if (kind !== "issue" || number !== "42") process.exit(1);
const file = process.env.HOME + "/comments.json";
const comments = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
if (operation === "comment" && flag === "--body-file") {
  comments.push({ body: fs.readFileSync(value, "utf8").trim(), createdAt: new Date().toISOString() });
  fs.writeFileSync(file, JSON.stringify(comments));
} else if (operation === "view" && flag === "--json") {
  process.stdout.write(JSON.stringify({
    number: 42, title: "Test issue", url: "https://github.invalid/local/demo/issues/42", comments
  }));
} else process.exit(1);
`;

const checkDraftTransfer = (desktop: CliRemoteRpcClient, phone: CliRemoteRpcClient, cwd: string) =>
  Effect.gen(function* () {
    const target = {
      projectId,
      cwd,
      number: 42,
      provider: "github" as const,
      viewer: "reviewer",
      url: "https://github.invalid/local/demo/pull/42",
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      baseRefName: "main",
    };
    const method = WS_METHODS.sourceControlTransferReviewDraft;
    const draft = {
      summary: "Check the guide",
      event: "comment" as const,
      comments: [
        {
          path: "guide.md",
          subjectType: "file" as const,
          body: "Include an example",
          headSha: target.headSha,
        },
      ],
    };
    const create = { target, action: { kind: "save" as const, expectedVersion: null, draft } };
    const saved = yield* desktop[method](create);
    expect(saved.status).toBe("ok");
    const expectedVersion = saved.copy!.version;
    const inspect = { target, action: { kind: "inspect" as const } };
    const found = yield* phone[method](inspect);
    expect(found).toEqual(saved);
    expect(found.draft).toBeUndefined();
    expect((yield* phone[method](create)).status).toBe("conflict");
    expect(
      (yield* phone[method]({ target, action: { kind: "load", expectedVersion } })).draft,
    ).toEqual(draft);
    const removed = yield* phone[method]({ target, action: { kind: "remove", expectedVersion } });
    expect(removed).toEqual({ status: "ok", copy: null });
    expect((yield* desktop[method](inspect)).copy).toBeNull();
  });

const checkIssueChanges = (desktop: CliRemoteRpcClient, phone: CliRemoteRpcClient, cwd: string) =>
  Effect.gen(function* () {
    const tracker = { kind: "tracker", projectId, cwd } as const;
    const checkout = { kind: "repository", cwd } as const;
    const ref = { tracker: "github", key: "42" } as const;
    const watch = (client: CliRemoteRpcClient, scope: typeof tracker | typeof checkout) =>
      Effect.gen(function* () {
        const queue = yield* client[WS_METHODS.issuesSubscribeChanges]({ scope }).pipe(
          Stream.toQueue({ capacity: 8 }),
        );
        const next = Queue.take(queue).pipe(Effect.timeout("10 seconds"));
        return { first: yield* next, next };
      });
    const onDesktop = yield* watch(desktop, tracker);
    const onPhone = yield* watch(phone, checkout);
    const phoneTracker = yield* watch(phone, tracker);
    expect(onDesktop.first).toMatchObject({
      kind: "resync",
      feed: expect.any(String),
      sequence: 0,
    });
    expect(onPhone.first).toEqual(onDesktop.first);

    // Verify that the fixture CLI is serving the synthetic repository before
    // exercising either write path.
    const initial = yield* desktop[WS_METHODS.issuesGet]({ projectId, ref });
    expect(initial.url).toBe("https://github.invalid/local/demo/issues/42");
    expect(initial.comments).toEqual([]);
    yield* desktop[WS_METHODS.issuesAddComment]({ projectId, ref, body: "From desktop" });
    expect(yield* onPhone.next).toEqual({ ...tracker, ref });
    // Sharing an owner session must never suppress events on another socket.
    expect(yield* phoneTracker.next).toEqual({ ...tracker, ref });
    yield* phone[WS_METHODS.sourceControlAddIssueComment]({
      cwd,
      reference: ref.key,
      body: "From phone",
    });
    // The writer's own tracker hint must not have been echoed here.
    expect(yield* onDesktop.next).toEqual({ ...checkout, ref });
    expect(yield* phoneTracker.next).toEqual({ ...checkout, ref });
    const reopened = yield* watch(phone, tracker);
    expect(reopened.first).toEqual({ ...onDesktop.first, sequence: 2 });
    const elsewhere = yield* watch(phone, { ...checkout, cwd: path.join(cwd, "other") });
    expect(elsewhere.first).toEqual(onDesktop.first);
    const issue = yield* desktop[WS_METHODS.issuesGet]({ projectId, ref });
    expect(issue.comments.map((comment) => comment.body)).toEqual(["From desktop", "From phone"]);
  }).pipe(Effect.scoped);

/** Reading the first position is the subscription barrier, before the peer writes. */
const subscribe = (client: CliRemoteRpcClient) =>
  Effect.gen(function* () {
    const queue = yield* client[WS_METHODS.serverSubscribeLocalTaskChanges]({}).pipe(
      Stream.toQueue({ capacity: 16 }),
    );
    const next = Queue.take(queue).pipe(Effect.timeout("10 seconds"));
    const first = yield* next;
    expect(first.taskId).toBeUndefined();
    if (!first.position) throw new Error("Missing initial task feed position");
    return { position: first.position, next };
  });

const createFromBoth = (desktop: CliRemoteRpcClient, phone: CliRemoteRpcClient) =>
  Effect.gen(function* () {
    // Both connections must have completed their handshakes before the race.
    const [left, right] = yield* Effect.all([subscribe(desktop), subscribe(phone)], {
      concurrency: 2,
    });
    expect(left.position).toEqual(right.position);
    // The sidebar requests this sample alongside its live subscriptions.
    // A guard defect on a unary RPC used to terminate all streams on the
    // same socket, including the task changes awaited below.
    const sample = yield* desktop[WS_METHODS.serverGetHostResources]({});
    expect(sample.totalMemoryBytes).toBeGreaterThan(0);
    const [a, b] = yield* Effect.all(
      [
        desktop[WS_METHODS.serverCreateLocalTask](create("desktop-task")),
        phone[WS_METHODS.serverCreateLocalTask](create("phone-task")),
      ],
      { concurrency: 2 },
    );
    expect(b).toEqual(a);
    expect(["desktop-task", "phone-task"]).toContain(a.taskId);
    expect(a.links).toEqual([ensureIssue]);
    expect(yield* left.next).toEqual({ taskId: a.taskId });
    expect(yield* right.next).toEqual({ taskId: a.taskId });
    const page = yield* phone[WS_METHODS.serverListLocalTasks]({});
    expect(page.tasks).toEqual([a]);
    expect(page.nextCursor).toBeNull();
    expect(page.position?.sequence).toBeGreaterThan(left.position.sequence);
    return { task: a, position: page.position };
  }).pipe(Effect.scoped);

interface TrackingNode {
  readonly pairingUrl: string;
  readonly workspaceRoot: string;
}

const openProject = ({ pairingUrl, workspaceRoot }: TrackingNode) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const paired = yield* Effect.promise(() =>
      pairOwner({ name: "work-tracking", pairingUrl, scope }),
    );
    yield* Effect.promise(() =>
      registerProjectOnA({
        nodeA: paired.client,
        projectId,
        title: "Work tracking",
        workspaceRoot,
        scripts: [],
        customSystemPrompt: null,
      }),
    );
    return paired;
  });

const exercise = (node: TrackingNode) =>
  Effect.gen(function* () {
    const { workspaceRoot } = node;
    const { remote, client: desktop } = yield* openProject(node);

    // Close only the second socket after the reorder, keeping the desktop live.
    const beforeDisconnect = yield* Effect.scoped(
      Effect.gen(function* () {
        const phone = yield* connectCliRemote(remote);
        yield* checkIssueChanges(desktop, phone, workspaceRoot);
        yield* checkDraftTransfer(desktop, phone, workspaceRoot);

        const created = yield* createFromBoth(desktop, phone);
        const { taskId, revision } = created.task;

        // Start fresh streams after the concurrent creates. A creation hint
        // left in a queue must never satisfy the assertion for a later edit.
        const phoneChanges = yield* subscribe(phone);
        expect(phoneChanges.position).toEqual(created.position);
        const threadId = ThreadId.make("same-thread-id");
        const local = { kind: "thread", threadId } as const;
        const other = { ...local, environmentId: EnvironmentId.make("other-machine") };
        const pinned = yield* desktop[WS_METHODS.serverUpdateLocalTask]({
          taskId,
          expectedRevision: revision,
          threadGroup: "pinned",
          assignee: "QA",
          links: [ensureIssue, local, other],
        });
        expect(yield* phoneChanges.next).toEqual({ taskId });
        expect(pinned.revision).toBe(revision + 1);
        expect(pinned.threadGroup).toBe("pinned");
        expect(pinned.assignee).toBe("QA");
        expect(yield* phone[WS_METHODS.serverGetLocalTask]({ taskId })).toEqual(pinned);

        const stale = yield* phone[WS_METHODS.serverUpdateLocalTask]({
          taskId,
          expectedRevision: revision,
          links: [],
        }).pipe(Effect.flip);
        expect(stale).toMatchObject({ _tag: "LocalTaskError", reason: "conflict" });
        const desktopChanges = yield* subscribe(desktop);
        const reordered = yield* phone[WS_METHODS.serverUpdateLocalTask]({
          taskId,
          expectedRevision: pinned.revision,
          links: [ensureIssue, other, local],
        });
        expect(yield* desktopChanges.next).toEqual({ taskId });
        expect(yield* desktop[WS_METHODS.serverGetLocalTask]({ taskId })).toEqual(reordered);
        expect(reordered).toMatchObject({
          revision: revision + 2,
          threadGroup: "pinned",
          assignee: "QA",
          links: [ensureIssue, other, local],
          state: "todo",
          delegations: [],
        });
        const last = yield* phone[WS_METHODS.serverListLocalTasks]({});
        if (!last.position) throw new Error("Missing list position before disconnect");
        return { task: reordered, position: last.position };
      }),
    );

    const { taskId, revision } = beforeDisconnect.task;
    const hidden = yield* desktop[WS_METHODS.serverUpdateLocalTask]({
      taskId,
      expectedRevision: revision,
      threadGroup: "off",
    });
    const reconnected = yield* connectCliRemote(remote);
    const resumed = yield* subscribe(reconnected);
    expect(resumed.position.feed).toBe(beforeDisconnect.position.feed);
    expect(resumed.position.sequence).toBeGreaterThan(beforeDisconnect.position.sequence);
    const fresh = yield* reconnected[WS_METHODS.serverListLocalTasks]({});
    expect(fresh.position).toEqual(resumed.position);
    expect(fresh.tasks).toEqual([hidden]);
    expect(hidden.threadGroup).toBe("off");
    expect(hidden.links).toEqual(beforeDisconnect.task.links);
    yield* desktop[WS_METHODS.serverDeleteLocalTask]({ taskId, expectedRevision: hidden.revision });
    expect(yield* resumed.next).toEqual({ taskId, deleted: true });
    expect((yield* reconnected[WS_METHODS.serverListLocalTasks]({})).tasks).toEqual([]);
  });

async function withTrackingNode(run: (node: TrackingNode) => Promise<void>) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "ryco-tracking-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  try {
    await mkdir(home);
    await mkdir(workspace);
    // Only expose the runner's Node binary, never adjacent provider CLIs.
    await symlink(process.execPath, path.join(root, "node"));
    await writeFile(path.join(root, "gh"), issueCli, { mode: 0o700 });
    // The node refreshes PATH from a login shell at startup. Run its probe
    // in a plain shell so system login scripts cannot prepend other CLIs.
    const shell = path.join(root, "shell");
    await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 });
    // Allowlist a clean process environment. Never pass the runner's API
    // keys, SSH agent, Git config, provider homes, or desktop settings.
    const env = {
      HOME: home,
      SHELL: shell,
      TMPDIR: root,
      PATH: [root, "/usr/bin", "/bin"].join(path.delimiter),
      GH_CONFIG_DIR: path.join(home, "gh"),
      HTTP_PROXY: "http://127.0.0.1:1",
      HTTPS_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "127.0.0.1,localhost",
      NODE_USE_ENV_PROXY: "1",
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      RYCO_HOME: path.join(root, "state"),
      RYCO_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
      RYCO_HUB_CONNECTOR_ENABLED: "false",
      RYCO_TAILSCALE_SERVE: "false",
      RYCO_TELEMETRY_ENABLED: "false",
    };
    await runCommand("git", ["init", "--quiet"], { cwd: workspace, env });
    await runCommand("git", ["remote", "add", "origin", "https://github.invalid/local/demo.git"], {
      cwd: workspace,
      env,
    });
    const node = await startSourceNode({
      baseDir: path.join(root, "state"),
      env,
    }).catch(() => {
      // The source process prints a one-time credential on startup.
      throw new Error("The isolated work tracking node failed to start.");
    });
    try {
      await run({ pairingUrl: node.pairingUrl, workspaceRoot: workspace });
    } finally {
      await node.stop();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

const trackingTest = it.runIf(process.env.RYCO_TEST_WORK_TRACKING_E2E === "1");

trackingTest(
  "deduplicates issue tasks and transfers drafts, assignees and ordered thread groups across sockets",
  () =>
    withTrackingNode((node) =>
      Effect.runPromise(exercise(node).pipe(Effect.timeout("60 seconds"), Effect.scoped)),
    ),
);

// Use the board's actual writer, including its per-machine store and conflict
// handling. Do not retain a change feed here. The board must be one revision
// behind to exercise a refusal over the socket instead of a local check.
const prepareCard = (node: TrackingNode) =>
  Effect.gen(function* () {
    const { remote, client } = yield* openProject(node);
    const environmentId = EnvironmentId.make(remote.environmentId);
    const task = yield* client[WS_METHODS.serverCreateLocalTask](create("same-id"));
    const { tasks } = yield* client[WS_METHODS.serverListLocalTasks]({});
    expect(tasks).toEqual([task]);
    useLocalTasksStore.getState().applyList(environmentId, tasks, { since: 0, readAt: Date.now() });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => useLocalTasksStore.getState().clear(environmentId)),
    );
    const writer = createLocalTaskWriter({
      environmentId,
      api: {
        updateLocalTask: (input) =>
          Effect.runPromise(client[WS_METHODS.serverUpdateLocalTask](input)),
      },
      onError: (cause) => {
        throw cause;
      },
    });
    const pin = { taskId: task.taskId, expectedRevision: task.revision };
    return {
      environmentId,
      remote,
      pin,
      save: () =>
        Effect.promise(() => writer.updateAtRevision({ ...pin, assignee: "QA" }, () => true)),
      shown: () => selectTaskView(useLocalTasksStore.getState(), environmentId, pin.taskId),
      read: client[WS_METHODS.serverGetLocalTask]({ taskId: pin.taskId }),
    };
  });

const exerciseTwoMachines = (a: TrackingNode, b: TrackingNode) =>
  Effect.gen(function* () {
    const first = yield* prepareCard(a);
    const second = yield* prepareCard(b);
    expect(first.environmentId).not.toBe(second.environmentId);
    expect(first.pin).toEqual(second.pin);
    const phone = yield* connectCliRemote(second.remote);

    expect(yield* first.save()).toBe("saved");
    expect(first.shown()?.assignee).toBe("QA");
    expect(second.shown()?.assignee).toBeUndefined();
    const changed = yield* phone[WS_METHODS.serverUpdateLocalTask]({
      ...second.pin,
      assignee: "Design",
    });
    expect(yield* second.save()).toBe("changed");

    expect(yield* first.read).toMatchObject({
      assignee: "QA",
      revision: first.pin.expectedRevision + 1,
    });
    expect(yield* second.read).toEqual(changed);
    expect(changed.assignee).toBe("Design");
    expect(first.shown()?.assignee).toBe("QA");
  });

trackingTest(
  "keeps the first machine's save and the second machine's concurrent edit on identical task IDs",
  () =>
    withTrackingNode((first) =>
      withTrackingNode((second) =>
        Effect.runPromise(
          exerciseTwoMachines(first, second).pipe(Effect.timeout("60 seconds"), Effect.scoped),
        ),
      ),
    ),
);
