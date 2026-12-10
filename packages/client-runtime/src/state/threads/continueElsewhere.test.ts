import {
  type EnvironmentId,
  type LocalTaskLink,
  type MessageId,
  type ProjectId,
  ProviderInstanceId,
  type RepositoryIdentity,
  type ThreadContinuationRecordCommand,
  type ThreadForkKey,
  type ThreadForkResult,
  ThreadId,
  TrimmedNonEmptyString,
  type TurnId,
  WorktreeId,
} from "@ryco/contracts";
import type {
  ProjectExportArtifactKind,
  ProjectExportResult,
  ProjectExportStartInput,
} from "@ryco/contracts/project-copy";
import type {
  ThreadForkCarriedArriveInput,
  ThreadForkCarriedInput,
} from "@ryco/contracts/thread-fork-carried";
import { describe, expect, it } from "vite-plus/test";

import type { ProjectCopyIo, ProjectCopyNodeApi } from "../../projectCopy/io.ts";
import type { CarriedForkSourceRead } from "./carriedFork.ts";
import {
  CONTINUE_ELSEWHERE_COPY,
  type ContinueElsewhereArrival,
  type ContinueElsewhereCandidate,
  type ContinueElsewhereOutcome,
  type ContinueElsewhereProgress,
  type ContinueElsewhereRetry,
  continueElsewhereExportCheck,
  listContinueElsewhereLinkedTasks,
  listContinueElsewhereTargets,
  startContinueElsewhere,
} from "./continueElsewhere.ts";
import type { ThreadForkOutcome } from "./threadFork.ts";

const SOURCE = "env-laptop" as EnvironmentId;
const TARGET = "env-mini" as EnvironmentId;
const HEAD = "c".repeat(40);
const sourceProject = "project-on-laptop" as ProjectId;
const targetProject = "project-on-mini" as ProjectId;
const threadId = ThreadId.make("thread-on-laptop");

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const base64 = (text: string) => btoa(text);

/** A node that exports a fixed checkout and keeps the transfers it is sent. */
class FakeNode {
  readonly calls: string[] = [];
  readonly exports: ProjectExportStartInput[] = [];
  readonly transfers = new Map<
    string,
    { purpose: string; byteLength: number; received: number; committed: boolean }
  >();
  readonly aborted: string[] = [];
  readonly disposed: string[] = [];
  hasConflicts = false;
  skipped: ProjectExportResult["skipped"] = [];
  readonly artifacts: Partial<Record<ProjectExportArtifactKind, string>> = {
    "commits-bundle": "bundle bytes",
    "changes-patch": "patch bytes",
  };

  readonly api: ProjectCopyNodeApi = {
    orchestration: { dispatchCommand: async () => ({ sequence: 1 }) },
    projects: {
      exportStart: async (input) => {
        await tick();
        this.calls.push("exportStart");
        this.exports.push(input);
        const kinds = (["commits-bundle", "changes-patch", "thread-attachments"] as const).filter(
          (kind) =>
            this.artifacts[kind] !== undefined &&
            (kind === "commits-bundle"
              ? input.include.commits
              : kind === "changes-patch"
                ? input.include.workingTreeChanges
                : input.include.threadAttachments !== undefined),
        );
        return {
          exportId: input.exportId,
          repository: {
            rootPath: "/Users/ada/Code/app",
            isGitRepository: true,
            branch: "feature/login",
            headOid: HEAD,
            isDetached: false,
            remotes: [{ name: "origin", url: "git@github.com:ada/app.git" }],
            primaryRemoteName: "origin",
            cloneRemoteName: "origin",
            canonicalKey: "github.com/ada/app",
            isShallow: false,
            hasSubmodules: false,
            usesLfs: false,
          },
          pushedState: {
            headOnRemote: false,
            upstreamBranch: "origin/feature/login",
            unpushedCommitCount: 2,
          },
          workingTree: {
            trackedChangeCount: 1,
            untrackedCount: 1,
            hasConflicts: this.hasConflicts,
            ignoredCandidates: [],
          },
          settings: {
            title: "App",
            scripts: [],
            customSystemPrompt: null,
            preferredRemoteName: null,
            projectMetadataDir: ".ryco",
            hasCustomAvatar: false,
            overrides: {},
            relativeRootInRepository: "",
          },
          artifacts: kinds.map((kind) => ({
            artifactId: `artifact-${kind}`,
            kind,
            byteLength: this.artifacts[kind]!.length,
            sha256: (kind === "commits-bundle" ? "1" : kind === "changes-patch" ? "2" : "3").repeat(
              64,
            ),
          })),
          skipped: this.skipped,
          expiresAt: "2026-12-09T12:00:00.000Z",
        } satisfies ProjectExportResult;
      },
      exportReadChunk: async (input) => {
        await tick();
        const kind = input.artifactId.replace("artifact-", "") as ProjectExportArtifactKind;
        const text = this.artifacts[kind]!.slice(input.offset, input.offset + input.length);
        return {
          dataBase64: base64(text),
          offset: input.offset,
          length: text.length,
          eof: true,
        };
      },
      exportDispose: async (input) => {
        this.disposed.push(input.exportId);
        return {};
      },
      transferBegin: async (input) => {
        await tick();
        this.calls.push("transferBegin");
        const known = this.transfers.get(input.transferId);
        if (!known) {
          this.transfers.set(input.transferId, {
            purpose: input.purpose,
            byteLength: input.byteLength,
            received: 0,
            committed: false,
          });
        }
        return { transferId: input.transferId, receivedBytes: known?.received ?? 0 };
      },
      transferAppend: async (input) => {
        await tick();
        const transfer = this.transfers.get(input.transferId)!;
        transfer.received = input.offset + atob(input.dataBase64).length;
        return { transferId: input.transferId, receivedBytes: transfer.received };
      },
      transferCommit: async (input) => {
        await tick();
        const transfer = this.transfers.get(input.transferId)!;
        transfer.committed = true;
        return { transferId: input.transferId, byteLength: transfer.byteLength, sha256: "x" };
      },
      transferAbort: async (input) => {
        this.aborted.push(input.transferId);
        this.transfers.delete(input.transferId);
        return {};
      },
    },
  };
}

function setup() {
  const source = new FakeNode();
  const target = new FakeNode();
  const nodes = new Map([
    [SOURCE, source],
    [TARGET, target],
  ]);
  let ids = 0;
  const io: ProjectCopyIo = {
    acquireNode: async (request) => ({
      environmentId: request.environmentId,
      transport: "direct",
      release: () => undefined,
    }),
    withLease: (environmentId, call) => call(nodes.get(environmentId)!.api),
    withNode: (environmentId, call) =>
      call(nodes.get(environmentId)!.api, new AbortController().signal),
    now: () => Date.now(),
    uuid: () => `00000000-0000-4000-8000-${(ids += 1).toString(16).padStart(12, "0")}`,
    sleep: async () => tick(),
  };
  return { source, target, io };
}

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 9, 10, 0, seconds)).toISOString();

const read: CarriedForkSourceRead = {
  thread: {
    id: threadId,
    title: "Fix the login flow",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-fixture" },
    runtimeMode: "full-access",
    interactionMode: "default",
    latestTurn: null,
  },
  messages: [
    {
      id: "m1" as MessageId,
      role: "user",
      text: "Fix the login flow",
      turnId: "t1" as TurnId,
      createdAt: at(0),
      streaming: false,
    },
    {
      id: "m2" as MessageId,
      role: "assistant",
      text: "Fixed it in login.ts",
      turnId: "t1" as TurnId,
      createdAt: at(5),
      streaming: false,
    },
  ],
  proposedPlans: [],
  turnOutcomes: [],
};

const forkResult = (): ThreadForkResult => ({
  threadId: ThreadId.make("thread-on-mini"),
  projectId: targetProject,
  replayed: false,
  providerContext: "handoff",
  checkout: {
    kind: "new-worktree",
    worktreeId: WorktreeId.make("worktree-on-mini"),
    worktreePath: "/Users/ada/.ryco/worktrees/app/fork",
    branch: "ryco/fork-12345678",
    start: "base-ref",
    baseRef: "feature/login",
  },
  notices: [],
});

function move(
  options: {
    readonly forkCarried?: (input: ThreadForkCarriedInput) => Promise<ThreadForkOutcome>;
    readonly recordOnSource?: (command: ThreadContinuationRecordCommand) => Promise<void>;
    readonly retry?: ContinueElsewhereRetry | null;
    readonly machines?: ReturnType<typeof setup>;
    readonly read?: CarriedForkSourceRead;
    readonly checkSize?: (input: { readonly attachmentBytes: number }) => Promise<string | null>;
    readonly carryOver?: (
      result: ThreadForkResult,
      context: { readonly sourceMarked: boolean },
    ) => Promise<ReadonlyArray<string>>;
    readonly forkCarriedArrive?: (
      input: ThreadForkCarriedArriveInput,
    ) => Promise<ContinueElsewhereArrival>;
    readonly discardOnTarget?: (threadId: ThreadId) => Promise<void>;
    readonly onCreated?: (result: ThreadForkResult) => void;
    readonly linkedTasks?: () => Promise<
      ReadonlyArray<{ readonly taskId: string; readonly title: string }>
    >;
  } = {},
) {
  const machines = options.machines ?? setup();
  const sent: ThreadForkCarriedInput[] = [];
  const recorded: ThreadContinuationRecordCommand[] = [];
  const progress: ContinueElsewhereProgress[] = [];
  let keys = 0;
  const run = startContinueElsewhere({
    source: {
      environmentId: SOURCE,
      label: "Laptop",
      threadId,
      projectId: sourceProject,
      checkoutPath: "/Users/ada/Code/app-worktree",
    },
    target: { environmentId: TARGET, label: "Mac mini", projectId: targetProject },
    io: machines.io,
    readSource: async () => options.read ?? read,
    sourceProviders: () => [
      { instanceId: "codex", driver: "codex" },
      { instanceId: "claude-work", driver: "claude" },
    ],
    checkSize: options.checkSize,
    carryOver: options.carryOver,
    forkCarried: async (input) => {
      sent.push(input);
      return options.forkCarried
        ? options.forkCarried(input)
        : { status: "succeeded", result: forkResult() };
    },
    recordOnSource: async (command) => {
      recorded.push(command);
      await options.recordOnSource?.(command);
    },
    mintForkKey: () => `fork-key-attempt-${(keys += 1)}` as ThreadForkKey,
    uuid: machines.io.uuid,
    now: () => new Date(at(30)),
    retry: options.retry ?? null,
    onProgress: (entry) => progress.push(entry),
    forkCarriedArrive: options.forkCarriedArrive,
    discardOnTarget: options.discardOnTarget,
    onCreated: options.onCreated,
    linkedTasks: options.linkedTasks,
  });
  return { ...machines, run, sent, recorded, progress };
}

describe("startContinueElsewhere", () => {
  it("sends the checkout's work, creates the thread there, and only then marks the original", async () => {
    const m = move();
    const outcome = await m.run.done;
    expect(outcome).toMatchObject({ status: "moved", notMarkedReason: null });

    // The thread's own checkout was exported, with its commits and changes.
    expect(m.source.exports).toEqual([
      expect.objectContaining({
        projectId: sourceProject,
        checkoutPath: "/Users/ada/Code/app-worktree",
        include: expect.objectContaining({ commits: true, workingTreeChanges: true }),
      }),
    ]);
    // Both files reached the target, committed, and nothing there was imported.
    const transfers = Array.from(m.target.transfers.entries());
    expect(transfers.map(([, transfer]) => [transfer.purpose, transfer.committed])).toEqual([
      ["commits-bundle", true],
      ["changes-patch", true],
    ]);
    expect(m.source.disposed).toHaveLength(1);

    const [request] = m.sent;
    expect(request).toMatchObject({
      forkKey: "fork-key-attempt-1",
      projectId: targetProject,
      destination: {
        kind: "new-worktree",
        start: {
          kind: "workspace",
          workspace: {
            commit: HEAD,
            branch: "feature/login",
            commitsTransferId: transfers[0]![0],
            unpushedCommitCount: 2,
            changesTransferId: transfers[1]![0],
          },
        },
      },
      history: {
        runtimeMode: "approval-required",
        source: { machineLabel: "Laptop", threadId, environmentId: SOURCE },
      },
    });
    expect(request!.history.messages.map((message) => message.text)).toEqual([
      "Fix the login flow",
      "Fixed it in login.ts",
    ]);

    expect(m.recorded).toEqual([
      expect.objectContaining({
        type: "thread.continuation.record",
        threadId,
        continuation: {
          schemaVersion: 1,
          machineLabel: "Mac mini",
          targetEnvironmentId: TARGET,
          targetThreadId: "thread-on-mini",
          workspace: {
            commit: HEAD,
            branch: "feature/login",
            unpushedCommitCount: 2,
            changes: true,
          },
        },
      }),
    ]);
    const phases = m.progress.map((entry) => entry.phase);
    expect(phases.indexOf("uploading")).toBeLessThan(phases.indexOf("creating"));
    expect(phases.indexOf("creating")).toBeLessThan(phases.indexOf("marking"));
    expect(phases.at(-1)).toBe("done");
  });

  it("leaves the original untouched when the target refuses, and drops the files sent", async () => {
    const m = move({
      forkCarried: async () => ({
        status: "failed",
        reason: "preparation-failed",
        retryable: false,
        attempt: "none",
        message: "The fork could not be prepared.",
        detail: "The uncommitted changes could not be laid over c here.",
      }),
    });
    const outcome = await m.run.done;
    expect(outcome).toMatchObject({
      status: "failed",
      detail: "The uncommitted changes could not be laid over c here.",
      retry: null,
    });
    expect(m.recorded).toEqual([]);
    expect(m.target.transfers.size).toBe(0);
    expect(m.target.aborted).toHaveLength(2);
    expect(m.source.disposed).toHaveLength(1);
  });

  it("tries an uncertain request again as it was, without sending the work twice", async () => {
    const machines = setup();
    const first = move({
      machines,
      forkCarried: async () => ({
        status: "uncertain",
        message: "The connection dropped.",
        error: new Error("closed"),
      }),
    });
    const failed = (await first.run.done) as Extract<
      ContinueElsewhereOutcome,
      { status: "failed" }
    >;
    expect(failed.status).toBe("failed");
    expect(failed.retry).toEqual({ forkKey: "fork-key-attempt-1", sent: first.sent[0] });
    expect(first.recorded).toEqual([]);
    const exportsBefore = machines.source.exports.length;

    const second = move({ machines, retry: failed.retry });
    expect(await second.run.done).toMatchObject({ status: "moved", notMarkedReason: null });
    expect(second.sent).toEqual([first.sent[0]]);
    expect(machines.source.exports).toHaveLength(exportsBefore);
    expect(second.recorded).toHaveLength(1);
  });

  it("opens the thread on the target before its files go, and marks the original once they arrived", async () => {
    const events: string[] = [];
    const arrivals: ThreadForkCarriedArriveInput[] = [];
    const m = move({
      forkCarried: async (input) => {
        events.push(
          `fork:${input.destination.kind === "new-worktree" ? input.destination.start.kind : "chat"}`,
        );
        return { status: "succeeded", result: forkResult() };
      },
      onCreated: (result) => events.push(`opened:${result.threadId}`),
      forkCarriedArrive: async (input) => {
        arrivals.push(input);
        events.push("arrive");
        return {
          status: "arrived",
          result: {
            threadId: ThreadId.make("thread-on-mini"),
            worktreeId: WorktreeId.make("worktree-on-mini"),
            worktreePath: TrimmedNonEmptyString.make("/Users/ada/.ryco/worktrees/app/fork"),
            branch: TrimmedNonEmptyString.make("ryco/fork-12345678"),
          },
        };
      },
      recordOnSource: async () => void events.push("marked"),
    });
    const outcome = await m.run.done;
    expect(outcome).toMatchObject({
      status: "moved",
      notMarkedReason: null,
      // The thread as it is once its files arrived, for what travels after it.
      result: { checkout: { kind: "new-worktree", worktreeId: "worktree-on-mini" } },
    });
    // The conversation first, the user on the thread at once, then the files, then the marker.
    expect(events).toEqual(["fork:arriving", "opened:thread-on-mini", "arrive", "marked"]);
    expect(m.sent[0]).toMatchObject({
      forkKey: "fork-key-attempt-1",
      destination: { kind: "new-worktree", start: { kind: "arriving" } },
    });
    const transfers = Array.from(m.target.transfers.keys());
    expect(arrivals).toEqual([
      {
        forkKey: "fork-key-attempt-1",
        workspace: expect.objectContaining({
          commit: HEAD,
          commitsTransferId: transfers[0],
          changesTransferId: transfers[1],
        }),
        attachments: [],
      },
    ]);
    expect(m.recorded[0]?.continuation.workspace).toMatchObject({ commit: HEAD, changes: true });
    const phases = m.progress.map((entry) => entry.phase);
    expect(phases.indexOf("creating")).toBeLessThan(phases.indexOf("uploading"));
    expect(phases.indexOf("uploading")).toBeLessThan(phases.indexOf("arriving"));
  });

  it("puts the opened thread in Trash when its files can't arrive, and never marks the original", async () => {
    const discarded: ThreadId[] = [];
    const m = move({
      forkCarriedArrive: async () => ({
        status: "failed",
        message: "The worktree could not be prepared.",
        detail: null,
      }),
      discardOnTarget: async (id) => void discarded.push(id),
    });
    const outcome = await m.run.done;
    expect(outcome).toMatchObject({
      status: "failed",
      message: "The worktree could not be prepared.",
      retry: null,
      afterSwitch: { threadId: "thread-on-mini", discarded: true },
    });
    expect(discarded).toEqual(["thread-on-mini"]);
    expect(m.recorded).toEqual([]);
  });

  it("reports a move whose original could not be marked, which stays usable", async () => {
    const m = move({
      recordOnSource: async () => {
        throw new Error("Wait for the turn to finish, then move the thread again.");
      },
    });
    expect(await m.run.done).toMatchObject({
      status: "moved",
      notMarkedReason: "Wait for the turn to finish, then move the thread again.",
    });
  });

  it("refuses a checkout with merge conflicts before anything reaches the target's threads", async () => {
    const machines = setup();
    machines.source.hasConflicts = true;
    const m = move({ machines });
    expect(await m.run.done).toMatchObject({
      status: "failed",
      message: CONTINUE_ELSEWHERE_COPY.blocked.conflicts,
    });
    expect(m.sent).toEqual([]);
    expect(m.recorded).toEqual([]);
  });

  it("carries the attachments' files and the thread's state with the conversation", async () => {
    const image = {
      type: "image" as const,
      id: "thread-on-laptop-img1",
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 1_000,
    };
    const file = {
      type: "file" as const,
      id: "thread-on-laptop-log2",
      name: "build.log",
      mimeType: "text/plain",
      sizeBytes: 500,
    };
    const machines = setup();
    machines.source.artifacts["thread-attachments"] = "tar bytes";
    const sizes: number[] = [];
    const m = move({
      machines,
      checkSize: async (input) => {
        sizes.push(input.attachmentBytes);
        return null;
      },
      read: {
        ...read,
        thread: {
          ...read.thread,
          goal: {
            objective: "Ship the login fix",
            status: "active",
            tokenBudget: 50_000,
            tokensUsed: 1_200,
            timeUsedSeconds: 90,
            createdAt: at(1),
            updatedAt: at(2),
          },
          // A tag the current rules refuse (two lines) stays behind.
          tags: ["Client", "bad\ntag"],
          snoozedUntil: "2026-12-10T09:00:00.000Z",
          snoozedAt: at(3),
          settledOverride: "active",
          settledAt: null,
          hiddenAt: null,
          manualPosition: 2.5,
          manualStatusBucket: null,
          followUpQueue: {
            entries: [
              {
                messageId: "queued-1" as MessageId,
                text: "Now add a test",
                modelSelection: {
                  instanceId: ProviderInstanceId.make("claude-work"),
                  model: "claude-fixture",
                },
                runtimeMode: "full-access",
                interactionMode: "default",
                attachments: [file],
                createdAt: at(6),
                updatedAt: at(6),
                revision: 1,
                status: "queued",
                author: "user",
              },
            ],
            hold: {
              reason: "limit",
              detail: "Usage limit",
              causeKeys: ["limit:codex"],
              heldAt: at(7),
            },
          },
        },
        messages: read.messages.map((message) =>
          message.id === "m1" ? { ...message, attachments: [image] } : message,
        ),
      },
    });
    expect(await m.run.done).toMatchObject({ status: "moved" });
    expect(sizes).toEqual([1_500]);

    // Only the thread's own attachments were packed, and their archive reached the target.
    expect(m.source.exports[0]!.include.threadAttachments).toEqual({
      threadId,
      attachmentIds: [image.id, file.id],
    });
    const transfers = Array.from(m.target.transfers.entries());
    const attachmentsTransfer = transfers.find(
      ([, transfer]) => transfer.purpose === "thread-attachments",
    );
    expect(attachmentsTransfer?.[1].committed).toBe(true);

    const [request] = m.sent;
    expect(request!.destination).toMatchObject({
      start: { workspace: { attachmentsTransferId: attachmentsTransfer![0] } },
    });
    expect(request!.history.messages[0]!.attachments).toEqual([image]);
    expect(request!.history.state).toEqual({
      goal: {
        objective: "Ship the login fix",
        status: "active",
        tokenBudget: 50_000,
        tokensUsed: 1_200,
        timeUsedSeconds: 90,
        createdAt: at(1),
      },
      tags: ["Client"],
      snooze: { until: "2026-12-10T09:00:00.000Z", at: at(3) },
      settlement: { override: "active", settledAt: null },
      manualPosition: 2.5,
      followUpQueue: {
        // The follow-up keeps its own model by driver; a usage limit here is no hold there.
        entries: [
          {
            text: "Now add a test",
            model: { driver: "claude", model: "claude-fixture" },
            interactionMode: "default",
            attachments: [file],
            createdAt: at(6),
          },
        ],
        hold: null,
      },
    });
  });

  it("says a move is too large before anything is packed", async () => {
    const m = move({ checkSize: async () => "Too large to send through the Hub (30 MB)." });
    expect(await m.run.done).toMatchObject({
      status: "failed",
      message: "Too large to send through the Hub (30 MB).",
      retry: null,
    });
    expect(m.source.exports).toEqual([]);
    expect(m.sent).toEqual([]);
  });

  it("carries the thread's links over once the original is marked, and reports what stayed", async () => {
    const contexts: boolean[] = [];
    const m = move({
      carryOver: async (result, context) => {
        expect(result.threadId).toBe("thread-on-mini");
        contexts.push(context.sourceMarked);
        return ["Pull request #7 couldn't be linked on Mac mini (offline)."];
      },
    });
    const outcome = await m.run.done;
    expect(outcome).toMatchObject({
      status: "moved",
      warnings: ["Pull request #7 couldn't be linked on Mac mini (offline)."],
    });
    expect(contexts).toEqual([true]);

    const unmarked = move({
      recordOnSource: async () => {
        throw new Error("refused");
      },
      carryOver: async (_result, context) => {
        contexts.push(context.sourceMarked);
        return [];
      },
    });
    await unmarked.run.done;
    expect(contexts).toEqual([true, false]);
  });

  it("carries a prompt that got no reply as a follow-up waiting for Retry, ahead of the queue", async () => {
    const image = {
      type: "image" as const,
      id: "thread-on-laptop-img9",
      name: "bug.png",
      mimeType: "image/png",
      sizeBytes: 12,
    };
    const unanswered: CarriedForkSourceRead = {
      ...read,
      thread: {
        ...read.thread,
        followUpQueue: {
          entries: [
            {
              messageId: "queued-docs" as MessageId,
              text: "Then update the docs",
              modelSelection: read.thread.modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              attachments: [],
              createdAt: at(20),
              updatedAt: at(20),
              revision: 1,
              status: "queued",
              author: "user",
            },
          ],
          hold: null,
        },
      },
      messages: [
        ...read.messages,
        {
          id: "m3" as MessageId,
          role: "user",
          text: "Now also fix the logout flow",
          turnId: "t2" as TurnId,
          createdAt: at(10),
          streaming: false,
          attachments: [image],
        },
      ],
    };
    const m = move({ read: unanswered });
    expect(await m.run.done).toMatchObject({ status: "moved" });
    const history = m.sent[0]!.history;
    // The conversation still ends at the reply; the prompt is not a message there.
    expect(history.messages.map((message) => message.text)).toEqual([
      "Fix the login flow",
      "Fixed it in login.ts",
    ]);
    expect(history.state?.followUpQueue?.entries.map((entry) => entry.text)).toEqual([
      "Now also fix the logout flow",
      "Then update the docs",
    ]);
    expect(history.state?.followUpQueue?.entries[0]).toMatchObject({
      model: { driver: "codex", model: "gpt-fixture" },
      attachments: [image],
      createdAt: at(10),
      failure: {
        reason: "start-failed",
        detail: CONTINUE_ELSEWHERE_COPY.unansweredPrompt("Laptop"),
      },
    });
    // Its file travels with the move like any queued follow-up's.
    expect(m.source.exports[0]?.include.threadAttachments?.attachmentIds).toEqual([image.id]);
  });

  it("refuses a move whose unanswered prompts and queue are more than a move carries", async () => {
    const prompts = Array.from({ length: 21 }, (_, index) => ({
      id: `p${index}` as MessageId,
      role: "user" as const,
      text: `prompt ${index}`,
      turnId: `tp${index}` as TurnId,
      createdAt: at(10 + index),
      streaming: false,
    }));
    const m = move({ read: { ...read, messages: [...read.messages, ...prompts] } });
    expect(await m.run.done).toMatchObject({
      status: "failed",
      message: CONTINUE_ELSEWHERE_COPY.blocked.tooManyFollowUps(20),
      retry: null,
    });
    expect(m.source.exports).toEqual([]);
    expect(m.sent).toEqual([]);
  });

  it("names the source's Tasks on the moved thread when the target takes them", async () => {
    const m = move({
      linkedTasks: async () => [
        { taskId: "task-login", title: "Login bugs" },
        { taskId: "bad id!", title: "Never sent" },
      ],
    });
    expect(await m.run.done).toMatchObject({ status: "moved" });
    expect(m.sent[0]!.history.source.tasks).toEqual([
      { taskId: "task-login", title: "Login bugs" },
    ]);

    // A failing read moves the thread without them.
    const failing = move({
      linkedTasks: async () => {
        throw new Error("offline");
      },
    });
    expect(await failing.run.done).toMatchObject({ status: "moved" });
    expect(failing.sent[0]!.history.source).not.toHaveProperty("tasks");
  });

  it("refuses an export that left changed Git LFS files out, before the target gets anything", async () => {
    const machines = setup();
    machines.source.skipped = [{ kind: "changes-patch", reason: "lfs: assets/logo.psd" }];
    const m = move({ machines });
    expect(await m.run.done).toMatchObject({
      status: "failed",
      message: CONTINUE_ELSEWHERE_COPY.blocked.lfsUncommitted("assets/logo.psd"),
      retry: null,
    });
    expect(m.sent).toEqual([]);
    expect(m.recorded).toEqual([]);
  });

  it("can be cancelled before the request goes out", async () => {
    const m = move();
    m.run.cancel();
    expect(await m.run.done).toEqual({ status: "cancelled" });
    expect(m.sent).toEqual([]);
    expect(m.recorded).toEqual([]);
  });
});

describe("continueElsewhereExportCheck", () => {
  const inspection = (
    lfsChanges?: NonNullable<
      Parameters<typeof continueElsewhereExportCheck>[0]["inspection"]
    >["lfsChanges"],
  ) => ({
    estimates: [{ kind: "changes-patch" as const, estimatedBytes: 1_000, skippedReason: null }],
    ...(lfsChanges === undefined ? {} : { lfsChanges }),
  });

  it("stops a checkout with changed Git LFS files, naming them, before the Hub's cap", () => {
    expect(
      continueElsewhereExportCheck({
        relayed: false,
        inspection: inspection({
          uncommittedPaths: ["a.psd", "b.psd", "c.psd", "d.psd", "e.psd", "f.psd"],
          uncommittedCount: 8,
          unpushedPaths: [],
          unpushedCount: 0,
        }),
        attachmentBytes: 0,
      }),
    ).toBe(
      CONTINUE_ELSEWHERE_COPY.blocked.lfsUncommitted(
        "a.psd, b.psd, c.psd, d.psd, e.psd and 3 more",
      ),
    );
    expect(
      continueElsewhereExportCheck({
        relayed: true,
        inspection: inspection({
          uncommittedPaths: [],
          uncommittedCount: 0,
          unpushedPaths: ["model.bin"],
          unpushedCount: 1,
        }),
        attachmentBytes: 0,
      }),
    ).toBe(CONTINUE_ELSEWHERE_COPY.blocked.lfsUnpushed("model.bin"));
  });

  it("passes a checkout without LFS changes, or a source that predates the check", () => {
    expect(
      continueElsewhereExportCheck({ relayed: true, inspection: inspection(), attachmentBytes: 0 }),
    ).toBeNull();
    expect(
      continueElsewhereExportCheck({ relayed: false, inspection: null, attachmentBytes: 0 }),
    ).toBeNull();
    // The Hub's cap still applies.
    expect(
      continueElsewhereExportCheck({
        relayed: true,
        inspection: inspection(),
        attachmentBytes: 30 * 1024 * 1024,
      }),
    ).not.toBeNull();
  });
});

describe("listContinueElsewhereLinkedTasks", () => {
  it("finds the Tasks that link or started the thread, newest first, across pages", async () => {
    const task = (
      taskId: string,
      updatedAt: string,
      fields: {
        readonly links?: ReadonlyArray<LocalTaskLink>;
        readonly delegations?: ReadonlyArray<{ readonly threadId: ThreadId }>;
      },
    ) => ({
      taskId,
      title: `Task ${taskId}`,
      updatedAt,
      links: fields.links ?? [],
      delegations: fields.delegations ?? [],
    });
    const pages = [
      {
        tasks: [
          task("linked", at(1), { links: [{ kind: "thread", threadId }] }),
          task("other", at(2), {
            links: [{ kind: "thread", threadId: ThreadId.make("another-thread") }],
          }),
          // A link to a chat on another machine with the same id is not this thread.
          task("foreign", at(3), {
            links: [{ kind: "thread", threadId, environmentId: TARGET }],
          }),
        ],
        nextCursor: "page-2",
      },
      {
        tasks: [task("started", at(4), { delegations: [{ threadId }] })],
        nextCursor: null,
      },
    ];
    const asked: Array<string | undefined> = [];
    const tasks = await listContinueElsewhereLinkedTasks({
      listTasks: async (input) => {
        asked.push(input.afterId);
        return pages[asked.length - 1]!;
      },
      threadId,
    });
    expect(tasks).toEqual([
      { taskId: "started", title: "Task started" },
      { taskId: "linked", title: "Task linked" },
    ]);
    expect(asked).toEqual([undefined, "page-2"]);
  });
});

describe("listContinueElsewhereTargets", () => {
  const repositoryIdentity: RepositoryIdentity = {
    canonicalKey: "github.com/ada/app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:ada/app.git",
    },
    rootPath: "/Users/ada/Code/app",
    remotes: [],
  };
  const candidate = (
    environmentId: string,
    overrides: Partial<ContinueElsewhereCandidate> = {},
  ): ContinueElsewhereCandidate => ({
    environmentId: environmentId as EnvironmentId,
    label: environmentId,
    access: { hosted: false, role: "owner", phase: "connected" },
    supported: true,
    workspaceSupported: true,
    connected: true,
    chatsAvailable: true,
    providers: [{ instanceId: "codex", driver: "codex", enabled: true }],
    projects: [
      {
        id: `project-${environmentId}` as ProjectId,
        cwd: "/Users/ada/Code/app",
        repositoryIdentity,
        isChat: false,
      },
    ],
    ...overrides,
  });

  it("lists every other machine, disabling those that can't take the thread with the reason", () => {
    const targets = listContinueElsewhereTargets({
      sourceEnvironmentId: SOURCE,
      source: { projectId: sourceProject, cwd: "/Users/ada/Code/app", repositoryIdentity },
      driver: "codex",
      candidates: [
        candidate(SOURCE),
        candidate("ready"),
        candidate("offline", {
          connected: false,
          access: { hosted: false, role: "owner", phase: "disconnected" },
        }),
        candidate("old", { workspaceSupported: false }),
        candidate("noprovider", { providers: [] }),
        candidate("noproject", { projects: [] }),
      ],
    });
    expect(
      targets.map((target) => [target.environmentId, target.enabled, target.disabledReason]),
    ).toEqual([
      ["ready", true, undefined],
      ["noproject", false, CONTINUE_ELSEWHERE_COPY.target.noProject("noproject")],
      ["noprovider", false, "No codex provider is turned on there."],
      ["offline", false, CONTINUE_ELSEWHERE_COPY.target.offline],
      ["old", false, CONTINUE_ELSEWHERE_COPY.target.outdated("old")],
    ]);
    expect(targets[0]).toMatchObject({ projectId: "project-ready" });
  });
});
