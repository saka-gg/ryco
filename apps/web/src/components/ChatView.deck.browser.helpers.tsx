/**
 * A chat with things going on beside its turn, for the deck on the composer: agents, commands,
 * delegated chats, watched pull requests, questions, approvals and the node's follow-up queue.
 */
import {
  CommandId,
  EventId,
  MessageId,
  ORCHESTRATION_WS_METHODS,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  WorktreeId,
  WS_METHODS,
  type EnvironmentApi,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationThreadActivity,
  type QueuedFollowUp,
  type ThreadPullRequestWatchSummary,
} from "@ryco/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@ryco/contracts/settings";
import { Option } from "effect";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
  readEnvironmentApi,
} from "../environmentApi";
import { useStore } from "../store";
import {
  addThreadToSnapshot,
  createSnapshotForTargetUser,
  DEFAULT_VIEWPORT,
  fixture,
  LOCAL_ENVIRONMENT_ID,
  mountChatView,
  rpcHarness,
  THREAD_ID,
  THREAD_REF,
  waitForComposerEditor,
} from "./ChatView.browser.helpers";
import { LazyComposerDeck } from "./chat/chatViewLazySurfaces";

const DECK_TURN = TurnId.make("deck-turn");
const DECK_RUNTIME = "runtime-deck";

type Thread = OrchestrationReadModel["threads"][number];
type Check = "ok" | "run" | "wait" | "bad";
type RecordedCommand = { readonly type: string } & Record<string, unknown>;

const now = () => new Date().toISOString();

const RAW_CHECK = {
  ok: { status: "completed", conclusion: Option.some("success") },
  bad: { status: "completed", conclusion: Option.some("failure") },
  run: { status: "in_progress", conclusion: Option.none() },
  wait: { status: "queued", conclusion: Option.none() },
} as const;

function queuedOnNode(id: string, text: string): QueuedFollowUp {
  return {
    messageId: MessageId.make(id),
    text,
    attachments: [],
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: now(),
    updatedAt: now(),
    revision: 1,
    status: "queued",
    author: "user",
  };
}

export const question = (text: string, labels: ReadonlyArray<string>, id = "0") => ({
  id,
  header: "Question",
  question: text,
  options: labels.map((label) => ({ label, description: label })),
});

export async function mountDeckChat(
  options: {
    readonly running?: boolean;
    readonly viewport?: Parameters<typeof mountChatView>[0]["viewport"];
    readonly messages?: Thread["messages"];
    readonly children?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  } = {},
) {
  const running = options.running ?? true;
  localStorage.setItem(
    "ryco:client-settings:v1",
    JSON.stringify({
      ...DEFAULT_CLIENT_SETTINGS,
      followUpBehavior: "queue",
      sendShortcut: "enter",
    }),
  );
  await LazyComposerDeck.preload();
  const base = createSnapshotForTargetUser({
    targetMessageId: MessageId.make("deck-user"),
    targetText: "Get 0.2 out of the door.",
    sessionStatus: running ? "running" : "ready",
  });
  const childIds = (options.children ?? []).map(({ id }) => ThreadId.make(id));
  const withChildren = childIds.reduce(addThreadToSnapshot, base);
  const snapshot: OrchestrationReadModel = {
    ...withChildren,
    threads: withChildren.threads.map((thread) => {
      if (thread.id === THREAD_ID) {
        return {
          ...thread,
          ...(options.messages ? { messages: options.messages } : {}),
          session: {
            ...thread.session!,
            providerInstanceId: ProviderInstanceId.make("codex"),
            runtimeSessionId: RuntimeSessionId.make(DECK_RUNTIME),
            activeTurnId: running ? DECK_TURN : null,
          },
        };
      }
      return {
        ...thread,
        title: options.children!.find(({ id }) => id === thread.id)!.title,
        lineage: {
          parentThreadId: THREAD_ID,
          rootThreadId: THREAD_ID,
          relationship: "delegated" as const,
        },
      };
    }),
  };
  const pullRequests = new Map<string, { title: string; checks: ReadonlyArray<Check> }>();
  const mounted = await mountChatView({
    viewport: options.viewport ?? DEFAULT_VIEWPORT,
    snapshot,
    configureFixture: (value) => {
      value.serverConfig = {
        ...value.serverConfig,
        environment: {
          ...value.serverConfig.environment,
          capabilities: {
            ...value.serverConfig.environment.capabilities,
            serverFollowUpQueue: true,
          },
        },
        pullRequestWatch: { available: true },
        providers: value.serverConfig.providers.map((provider) => ({
          ...provider,
          supportsTurnSteering: true,
        })),
      };
    },
    resolveRpc: (body) => {
      if (body._tag !== WS_METHODS.sourceControlGetChangeRequestDetail) return undefined;
      const { reference } = body as unknown as { readonly reference: string };
      const pullRequest = pullRequests.get(reference);
      if (!pullRequest) return undefined;
      return {
        provider: "github",
        number: Number(reference),
        title: pullRequest.title,
        url: `https://github.com/acme/app/pull/${reference}`,
        baseRefName: "main",
        headRefName: "release-0.2",
        state: "open",
        updatedAt: Option.none(),
        headSha: "head-1",
        body: "",
        comments: [],
        truncated: false,
        checkRollup: pullRequest.checks.map((check, index) => ({
          kind: "check-run",
          name: `check ${index + 1}`,
          status: Option.some(RAW_CHECK[check].status),
          conclusion: RAW_CHECK[check].conclusion,
          url: Option.none(),
          startedAt: Option.none(),
          completedAt: Option.none(),
        })),
      };
    },
  });
  await waitForComposerEditor();

  const commands: RecordedCommand[] = [];
  const refused = new Set<string>();
  const api = readEnvironmentApi(LOCAL_ENVIRONMENT_ID)!;
  const dispatchCommand: EnvironmentApi["orchestration"]["dispatchCommand"] = async (command) => {
    commands.push(command as unknown as RecordedCommand);
    if (refused.delete(command.type)) throw new Error("The node refused it.");
    return { sequence };
  };
  __setEnvironmentApiOverrideForTests(LOCAL_ENVIRONMENT_ID, {
    ...api,
    orchestration: { ...api.orchestration, dispatchCommand },
  });

  let sequence = snapshot.snapshotSequence + 1_000;
  /** Applies a node's event to the store, as its thread stream would. */
  const emit = (threadId: ThreadId, type: OrchestrationEvent["type"], payload: object) => {
    sequence += 1;
    useStore.getState().applyOrchestrationEvents(
      [
        {
          sequence,
          eventId: EventId.make(`deck-event-${sequence}`),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now(),
          commandId: CommandId.make(`deck-command-${sequence}`),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type,
          payload: { threadId, ...payload },
        } as OrchestrationEvent,
      ],
      LOCAL_ENVIRONMENT_ID,
    );
  };
  const makeActivity = (
    kind: string,
    payload: object,
    id = `deck-activity-${sequence + 1}`,
    turnId = DECK_TURN,
  ): OrchestrationThreadActivity => ({
    id: EventId.make(id),
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId,
    sequence: sequence + 1,
    createdAt: now(),
  });
  const activity = (kind: string, payload: object, id?: string, turnId?: TurnId) =>
    emit(THREAD_ID, "thread.activity-appended", {
      activity: makeActivity(kind, payload, id, turnId),
    });
  const identity = (requestId: string) => ({
    requestEventId: `event-${requestId}`,
    runtimeSessionId: DECK_RUNTIME,
  });
  /** What the sidebar and the deck know of a thread. */
  const shells = new Map<ThreadId, object>();
  const shell = (threadId: ThreadId, patch: object) => {
    const thread = fixture.snapshot.threads.find((candidate) => candidate.id === threadId)!;
    const { messages, activities, proposedPlans, checkpoints, deletedAt, ...rest } = thread;
    const next = {
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      ...rest,
      ...shells.get(threadId),
      ...patch,
    };
    shells.set(threadId, next);
    sequence += 1;
    rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeShell, {
      kind: "thread-upserted",
      sequence,
      thread: next,
    });
  };
  const watches = new Map<string, ThreadPullRequestWatchSummary>();
  const childQuestion = (requestId: string, text: string, labels: ReadonlyArray<string>) => ({
    requestId,
    runtimeSessionId: DECK_RUNTIME,
    userInputIdentity: identity(requestId),
    questions: [question(text, labels)],
  });

  return {
    commands,
    refuseNext: (type: string) => refused.add(type),
    ofType: (type: string) => commands.filter((command) => command.type === type),
    emit,
    activity,
    agent: (id: string, title: string, model: string, summary?: string) => {
      activity("task.started", {
        taskId: id,
        agentKind: "agent",
        taskType: "local_agent",
        title,
        description: title,
        model,
        status: "running",
        runtimeSessionId: DECK_RUNTIME,
      });
      if (summary) {
        activity("task.progress", {
          taskId: id,
          agentKind: "agent",
          summary,
          description: summary,
          runtimeSessionId: DECK_RUNTIME,
        });
      }
    },
    agentDoes: (id: string, summary: string) =>
      activity("task.progress", {
        taskId: id,
        agentKind: "agent",
        summary,
        description: summary,
        runtimeSessionId: DECK_RUNTIME,
      }),
    agentEnds: (id: string, summary: string, status = "completed") =>
      activity("task.completed", {
        taskId: id,
        agentKind: "agent",
        status,
        summary,
        runtimeSessionId: DECK_RUNTIME,
      }),
    task: (id: string, title: string) =>
      activity("task.started", {
        taskId: id,
        agentKind: "background",
        taskType: "local_bash",
        isBackgrounded: true,
        canStop: true,
        title,
        description: title,
        status: "running",
        runtimeSessionId: DECK_RUNTIME,
      }),
    taskEnds: (id: string) =>
      activity("task.completed", {
        taskId: id,
        agentKind: "background",
        status: "completed",
        runtimeSessionId: DECK_RUNTIME,
      }),
    ask: (
      requestId: string,
      questions: ReadonlyArray<ReturnType<typeof question>>,
      soft = false,
      turnId?: TurnId,
    ) =>
      activity(
        "user-input.requested",
        {
          requestId,
          runtimeSessionId: DECK_RUNTIME,
          userInputIdentity: identity(requestId),
          ...(soft ? { nonBlocking: true, itemId: `item-${requestId}` } : {}),
          questions,
        },
        `event-${requestId}`,
        turnId,
      ),
    askSettled: (requestId: string) =>
      activity("user-input.resolved", {
        requestId,
        runtimeSessionId: DECK_RUNTIME,
        userInputIdentity: identity(requestId),
        answers: {},
      }),
    approve: (requestId: string, command: string) =>
      activity(
        "approval.requested",
        {
          requestId,
          requestKind: "command",
          detail: command,
          runtimeSessionId: DECK_RUNTIME,
          approvalIdentity: identity(requestId),
        },
        `event-${requestId}`,
      ),
    approvalSettled: (requestId: string) =>
      activity("approval.resolved", {
        requestId,
        runtimeSessionId: DECK_RUNTIME,
        approvalIdentity: identity(requestId),
        decision: "accept",
      }),
    queue: (id: string, text: string) =>
      emit(THREAD_ID, "thread.queue-entry-added", {
        entry: queuedOnNode(id, text),
        beforeMessageId: null,
      }),
    /** A chat this one handed work to: it works, waits for the reader, or is done. */
    child: (
      id: string,
      state: "work" | "ask" | "done",
      asks?: { readonly question: string; readonly options: ReadonlyArray<string> },
    ) => {
      const threadId = ThreadId.make(id);
      if (asks) {
        const requestId = `ask-${id}`;
        const asked = makeActivity(
          "user-input.requested",
          childQuestion(requestId, asks.question, asks.options),
          `event-${requestId}`,
        );
        // Its window may be held already, or be opened by the question.
        emit(threadId, "thread.activity-appended", { activity: asked });
        fixture.snapshot = {
          ...fixture.snapshot,
          snapshotSequence: sequence,
          threads: fixture.snapshot.threads.map((thread) =>
            thread.id === threadId
              ? {
                  ...thread,
                  activities: [asked],
                }
              : thread,
          ),
        };
      }
      const turnId = TurnId.make(`${id}-turn`);
      const thread = fixture.snapshot.threads.find((candidate) => candidate.id === threadId)!;
      shell(threadId, {
        hasPendingUserInput: state === "ask",
        latestTurn: {
          turnId,
          state: state === "done" ? "completed" : "running",
          requestedAt: now(),
          startedAt: now(),
          completedAt: state === "done" ? now() : null,
          assistantMessageId: null,
        },
        session: {
          ...thread.session,
          runtimeSessionId: DECK_RUNTIME,
          status: state === "done" ? "ready" : "running",
          activeTurnId: state === "done" ? null : turnId,
        },
      });
    },
    watch: (
      number: number,
      title: string,
      checks: ReadonlyArray<Check>,
      patch: Partial<ThreadPullRequestWatchSummary> = {},
    ) => {
      pullRequests.set(String(number), { title, checks });
      const key = `watch-${number}`;
      watches.set(key, {
        watchId: key,
        number,
        url: `https://github.com/acme/app/pull/${number}`,
        worktreeId: WorktreeId.make("worktree-deck"),
        startedAt: now(),
        startedBy: "agent",
        news: true,
        autoFix: null,
        headSha: "head-1",
        failingChecks: checks.filter((check) => check === "bad").length,
        passed: checks.every((check) => check === "ok"),
        conflicting: false,
        delivering: false,
        lastChangeAt: now(),
        ...patch,
      });
      shell(THREAD_ID, { pullRequestWatches: { active: [...watches.values()], ended: [] } });
    },
    cleanup: async () => {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "");
      __resetEnvironmentApiOverridesForTests();
      localStorage.removeItem("ryco:client-settings:v1");
      await mounted.cleanup();
    },
  };
}
