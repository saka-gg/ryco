/**
 * Whether a phone that reconnects still shows every request that waits for the user, when it gets
 * a bounded thread window instead of the events it missed. The node's real projection feeds the
 * real client store, and the cards are read as the app reads them.
 *
 * Request rows carry an orchestration sequence and an agent's work rows carry none, so display
 * order puts every request after all work. Windows, history pages and the client's activity cap
 * must not pick by that order: answered requests would push out both an older open one and the
 * newest work. An answered approval leaves three rows, so the counts below pass the phone's window
 * (60), the 150 it reads up to, and the client's cap (500).
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
} from "@ryco/client-runtime/state/session";
import {
  applyOrchestrationEvents,
  selectThreadByRef,
  syncServerThreadHistoryPage,
  syncServerThreadWindow,
  type AppState,
} from "@ryco/client-runtime/state/threads";
import {
  ApprovalRequestId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationThreadActivity,
} from "@ryco/contracts";
import { deriveBackgroundWork } from "@ryco/shared/backgroundWork";
import { pendingSecretRequests } from "@ryco/shared/secretRequestState";
import { userActionRequestHints } from "@ryco/shared/userActionHints";
import { pendingUserActionRequests } from "@ryco/shared/userActionRequestState";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { ServerConfig } from "../config.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../project/Services/ProjectAvatarStore.ts";
import { OrchestrationEngineLive } from "./Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "./ThreadBackgroundLiveness.ts";
import * as ThreadSessionModelSelections from "./ThreadSessionModelSelections.ts";

/** What the phone asks for first (`apps/mobile/src/connection/environmentDriver.ts`). */
const PHONE_WINDOW = { messages: 30, proposedPlans: 30, activities: 60, checkpoints: 30 };
/** How many activities the phone holds once it has read the rest of the usual window. */
const BACKFILLED_ACTIVITIES = 150;

const environmentId = EnvironmentId.make("open-requests-environment");
const projectId = ProjectId.make("open-requests-project");
const runtimeSessionId = RuntimeSessionId.make("open-requests-runtime");
const turnId = TurnId.make("open-requests-turn");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
const createdAt = "2026-01-01T00:00:00.000Z";
const nowMs = Date.parse(createdAt) + 60_000;
const expiresAt = "2026-01-02T00:00:00.000Z";
const emptyState: AppState = { activeEnvironmentId: null, environmentStateById: {} };

const questions = [
  {
    id: "0",
    header: "Audience",
    question: "Who reads this?",
    options: [{ label: "Engineers", description: "People who build it" }],
  },
];

const REQUESTS = {
  approval: {
    requestId: "waiting-approval",
    kind: "approval.requested",
    payload: { requestKind: "command", runtimeSessionId },
  },
  "blocking question": {
    requestId: "waiting-question",
    kind: "user-input.requested",
    payload: { runtimeSessionId, questions },
  },
  "optional question": {
    requestId: "waiting-optional",
    kind: "user-input.requested",
    payload: { runtimeSessionId, questions, nonBlocking: true, itemId: "item-1" },
  },
  "secret request": {
    requestId: `secret-request-${"a".repeat(32)}`,
    kind: "secret.requested",
    payload: {
      key: "API_KEY",
      purpose: "Call the service",
      file: ".env",
      expiresAt,
      checkoutId: "b".repeat(32),
    },
  },
  "browser or terminal hand-off": {
    requestId: `user-action-${"c".repeat(32)}`,
    kind: "user-action.requested",
    payload: { surface: "terminal", need: "sign-in", message: "Sign in", expiresAt },
  },
} as const;
type RequestName = keyof typeof REQUESTS;
const REQUEST_NAMES = Object.keys(REQUESTS) as RequestName[];

const RESOLUTIONS: Record<RequestName, { kind: string; payload: object }> = {
  approval: { kind: "approval.resolved", payload: { runtimeSessionId, decision: "accept" } },
  "blocking question": {
    kind: "user-input.resolved",
    payload: { runtimeSessionId, answers: { "0": "Engineers" } },
  },
  "optional question": {
    kind: "user-input.resolved",
    payload: { runtimeSessionId, answers: { "0": "Engineers" } },
  },
  "secret request": { kind: "secret.resolved", payload: { status: "provided" } },
  "browser or terminal hand-off": { kind: "user-action.resolved", payload: { outcome: "done" } },
};

/** What the app held when its connection dropped, and the sequence it resumes from. */
interface Connected {
  readonly state: AppState;
  readonly sequence: number;
}

/** The request ids of the cards the app shows for these activities. */
function cards(activities: ReadonlyArray<OrchestrationThreadActivity>): string[] {
  return [
    ...derivePendingApprovals(activities),
    ...derivePendingUserInputs(activities),
    ...pendingSecretRequests(activities, nowMs),
    ...pendingUserActionRequests(activities, nowMs),
  ].map((request) => request.requestId);
}

async function createSystem() {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(OrchestrationProjectionPipelineLive),
      ),
      OrchestrationProjectionSnapshotQueryLive,
    ).pipe(
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(ThreadSessionModelSelections.layer),
      Layer.provide(
        Layer.succeed(ProjectAvatarStore, {
          write: () => Effect.die("ProjectAvatarStore.write not implemented in test"),
          read: () => Effect.succeed(null),
          remove: () => Effect.void,
        }),
      ),
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "ryco-open-requests-test-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const query = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  let commands = 0;
  const dispatch = (command: OrchestrationCommand) => runtime.runPromise(engine.dispatch(command));
  const nextCommandId = () => CommandId.make(`open-requests-command-${++commands}`);

  await dispatch({
    type: "project.create",
    commandId: nextCommandId(),
    projectId,
    title: "Open requests",
    workspaceRoot: process.cwd(),
    defaultModelSelection: modelSelection,
    createdAt,
  });

  let threads = 0;
  return {
    dispose: () => runtime.dispose(),
    startThread: async () => {
      const threadId = ThreadId.make(`open-requests-thread-${++threads}`);
      let rows = 0;
      await dispatch({
        type: "thread.create",
        commandId: nextCommandId(),
        threadId,
        projectId,
        title: "Open requests",
        modelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      });
      await dispatch({
        type: "thread.session.set",
        commandId: nextCommandId(),
        threadId,
        session: {
          threadId,
          status: "running",
          providerName: "codex",
          runtimeSessionId,
          runtimeMode: "approval-required",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      });

      const append = async (
        kind: string,
        payload: object,
        tone: OrchestrationThreadActivity["tone"] = "info",
      ) => {
        const id = EventId.make(`${threadId}:${++rows}:${kind}`);
        // Each row a little later than the last, as an agent's are.
        const at = new Date(Date.parse(createdAt) + rows).toISOString();
        await dispatch({
          type: "thread.activity.append",
          commandId: nextCommandId(),
          threadId,
          activity: { id, kind, tone, summary: kind, turnId, payload, createdAt: at },
          createdAt: at,
        });
        return id;
      };
      const respond = async (requestId: string, requestEventId: EventId) => {
        const commandId = nextCommandId();
        await dispatch({
          type: "thread.approval.respond",
          commandId,
          threadId,
          requestId: ApprovalRequestId.make(requestId),
          decision: "accept",
          approvalIdentity: { requestEventId, runtimeSessionId },
          createdAt: new Date(Date.parse(createdAt) + rows).toISOString(),
        });
        return commandId;
      };
      const readWindow = () =>
        runtime.runPromise(query.getThreadWindow!({ threadId, limits: PHONE_WINDOW }));

      return {
        /** The app as it was when the connection dropped. */
        connect: async (): Promise<Connected> => {
          const window = await readWindow();
          return {
            state: syncServerThreadWindow(emptyState, window, environmentId),
            sequence: window.snapshotSequence,
          };
        },
        open: (name: RequestName) =>
          append(REQUESTS[name].kind, {
            requestId: REQUESTS[name].requestId,
            ...REQUESTS[name].payload,
          }),
        resolve: (name: RequestName) =>
          append(RESOLUTIONS[name].kind, {
            requestId: REQUESTS[name].requestId,
            ...RESOLUTIONS[name].payload,
          }),
        respond,
        /** A code the surface found for the open hand-off. */
        hint: (code: string) =>
          append("user-action.hint", {
            requestId: REQUESTS["browser or terminal hand-off"].requestId,
            links: [],
            codes: [code],
          }),
        backgroundTask: (kind: "task.started" | "task.completed", payload: object) =>
          append(kind, { taskId: "task", agentKind: "background", runtimeSessionId, ...payload }),
        /** The window's activities and every older page's, as sent. */
        readAll: async (limit: number) => {
          const window = await readWindow();
          const ids = window.thread.activities.map((activity) => activity.id);
          let page = window.history.activities;
          let pages = 0;
          while (page.hasMoreBefore) {
            const older = await runtime.runPromise(
              query.getThreadHistoryPage!({
                threadId,
                collection: "activities",
                mode: { kind: "before", cursor: page.oldestCursor! },
                limit,
              }),
            );
            if (older.collection !== "activities") throw new Error("Expected activities");
            ids.push(...older.items.map((activity) => activity.id));
            page = older.page;
            pages += 1;
          }
          return { ids, pages };
        },
        /** The rows an agent's own work leaves; like every such row, without a sequence. */
        work: async (count: number) => {
          for (let index = 0; index < count; index += 1) await append("tool.completed", {}, "tool");
        },
        /** Approvals asked, answered and settled: three rows each. */
        answeredApprovals: async (count: number) => {
          for (let index = 0; index < count; index += 1) {
            const requestId = `answered-approval-${index}`;
            const requestEventId = await append("approval.requested", {
              requestId,
              requestKind: "command",
              runtimeSessionId,
            });
            const responseAttemptId = await respond(requestId, requestEventId);
            await append("approval.resolved", {
              requestId,
              runtimeSessionId,
              approvalIdentity: { requestEventId, runtimeSessionId },
              responseAttemptId,
              decision: "accept",
            });
          }
        },
        replay: async (connected: Connected) => {
          let from = connected.sequence;
          let next = connected.state;
          for (;;) {
            const page = await runtime.runPromise(engine.readEventsPage(from, 500));
            next = applyOrchestrationEvents(
              next,
              page.events.filter((event) => event.aggregateId === threadId),
              environmentId,
            );
            from = page.nextSequence;
            if (!page.hasMore) return next;
          }
        },
        window: async ({ state }: Connected) =>
          syncServerThreadWindow(state, await readWindow(), environmentId),
        /** The window plus the older page the app reads after it, up to 150 activities. */
        backfilledWindow: async ({ state }: Connected) => {
          const window = await readWindow();
          const synced = syncServerThreadWindow(state, window, environmentId);
          const cursor = window.history.activities.oldestCursor;
          if (!window.history.activities.hasMoreBefore || cursor === null) return synced;
          const page = await runtime.runPromise(
            query.getThreadHistoryPage!({
              threadId,
              collection: "activities",
              mode: { kind: "before", cursor },
              limit: BACKFILLED_ACTIVITIES - PHONE_WINDOW.activities,
            }),
          );
          return syncServerThreadHistoryPage(synced, page, threadId, environmentId);
        },
        /** Whether the thread list says this thread waits for the user. */
        listedAsWaiting: async () => {
          const shell = await runtime.runPromise(query.getShellSnapshot());
          const row = shell.threads.find((thread) => thread.id === threadId)!;
          return row.hasPendingApprovals || row.hasPendingUserInput;
        },
        activities: (state: AppState) =>
          selectThreadByRef(state, { environmentId, threadId })!.activities,
      };
    },
  };
}

type TestThread = Awaited<ReturnType<Awaited<ReturnType<typeof createSystem>>["startThread"]>>;
const ARMS = ["replay", "window", "backfilledWindow", "fresh open"] as const;
type Arm = (typeof ARMS)[number];

/** The thread's activities as the app holds them after each way of catching up. */
async function catchUp(
  thread: TestThread,
  connected: Connected,
): Promise<Record<Arm, ReadonlyArray<OrchestrationThreadActivity>>> {
  const [replay, window, backfilledWindow, freshOpen] = await Promise.all([
    thread.replay(connected),
    thread.window(connected),
    thread.backfilledWindow(connected),
    thread.window({ state: emptyState, sequence: 0 }),
  ]);
  return {
    replay: thread.activities(replay),
    window: thread.activities(window),
    backfilledWindow: thread.activities(backfilledWindow),
    "fresh open": thread.activities(freshOpen),
  };
}

let system: Awaited<ReturnType<typeof createSystem>>;
beforeAll(async () => {
  system = await createSystem();
});
afterAll(() => system.dispose());

describe("requests left open before an agent's work", () => {
  it.each(REQUEST_NAMES)("shows the %s however much work came after it", async (name) => {
    const thread = await system.startThread();
    await thread.open(name);
    const connected = await thread.connect();
    expect(cards(thread.activities(connected.state))).toEqual([REQUESTS[name].requestId]);

    // Inside the phone's window, past it, past the 150 it reads up to, past the client's 500 cap.
    for (const count of [10, 90, 100, 320]) {
      await thread.work(count);
      const held = await catchUp(thread, connected);
      for (const arm of ARMS) expect(cards(held[arm]), arm).toEqual([REQUESTS[name].requestId]);
    }
  });

  it.each(REQUEST_NAMES)("shows no %s that was settled meanwhile", async (name) => {
    const thread = await system.startThread();
    await thread.open(name);
    const connected = await thread.connect();
    await thread.work(40);
    await thread.resolve(name);
    await thread.work(100);
    const held = await catchUp(thread, connected);
    for (const arm of ARMS) expect(cards(held[arm]), arm).toEqual([]);
  });

  it("keeps an answer that is still on its way to the provider", async () => {
    const thread = await system.startThread();
    const requestEventId = await thread.open("approval");
    const connected = await thread.connect();
    const responseAttemptId = await thread.respond(REQUESTS.approval.requestId, requestEventId);
    await thread.work(100);
    const held = await catchUp(thread, connected);
    for (const arm of ARMS) {
      expect(derivePendingApprovals(held[arm]), arm).toMatchObject([
        {
          requestId: REQUESTS.approval.requestId,
          responseState: "submitting",
          responseAttemptId,
        },
      ]);
    }
  });
});

describe("what belongs to an open request", () => {
  it("keeps an answer under way after 170 answered approvals", async () => {
    const thread = await system.startThread();
    const requestEventId = await thread.open("approval");
    const connected = await thread.connect();
    const responseAttemptId = await thread.respond(REQUESTS.approval.requestId, requestEventId);
    await thread.answeredApprovals(170);
    const held = await catchUp(thread, connected);
    for (const arm of ARMS) {
      expect(derivePendingApprovals(held[arm]), arm).toMatchObject([
        { responseState: "submitting", responseAttemptId },
      ]);
    }
  });

  it("keeps a hand-off's newest link after more work than the client holds", async () => {
    const name = "browser or terminal hand-off";
    const thread = await system.startThread();
    await thread.open(name);
    await thread.hint("first");
    await thread.hint("second");
    const connected = await thread.connect();
    await thread.work(520);
    const held = await catchUp(thread, connected);
    for (const arm of ARMS) {
      const hint = userActionRequestHints(held[arm]).get(REQUESTS[name].requestId);
      expect(hint?.codes, arm).toEqual(["second"]);
    }
  });
});

describe("background work in a window with answered approvals", () => {
  it("ends when its completion arrives after the window", async () => {
    const thread = await system.startThread();
    await thread.backgroundTask("task.started", { isBackgrounded: true, title: "Run checks" });
    await thread.answeredApprovals(2);
    const connected = await thread.connect();
    expect(deriveBackgroundWork(thread.activities(connected.state)).tasks).toHaveLength(1);

    await thread.backgroundTask("task.completed", { status: "completed" });
    const held = await catchUp(thread, connected);
    for (const arm of ARMS) expect(deriveBackgroundWork(held[arm]).tasks, arm).toEqual([]);
  });
});

describe("paging back from a window", () => {
  it("reads every activity, and none twice, in pages of work and requests alike", async () => {
    const thread = await system.startThread();
    await thread.work(70);
    await thread.answeredApprovals(30);
    await thread.work(20);
    await thread.answeredApprovals(10);
    const { ids, pages } = await thread.readAll(40);
    expect(ids).toHaveLength(70 + 90 + 20 + 30);
    expect(new Set(ids).size).toBe(ids.length);
    expect(pages).toBe(Math.ceil((ids.length - PHONE_WINDOW.activities) / 40));
  });
});

describe.each([15, 25, 60, 170])("a request left open before %i answered approvals", (count) => {
  describe.each(REQUEST_NAMES)("%s", (name) => {
    let thread: TestThread;
    let held: Awaited<ReturnType<typeof catchUp>>;
    beforeAll(async () => {
      thread = await system.startThread();
      await thread.open(name);
      const connected = await thread.connect();
      await thread.answeredApprovals(count);
      held = await catchUp(thread, connected);
    });

    for (const arm of ARMS) {
      it(`has its card after: ${arm}`, () => {
        expect(cards(held[arm])).toEqual([REQUESTS[name].requestId]);
      });
    }

    // Without its card, the thread would say it waits and show nothing to answer.
    it.skipIf(name === "optional question")("is still announced in the thread list", async () => {
      expect(await thread.listedAsWaiting()).toBe(true);
    });
  });
});

describe.each([15, 25, 60, 170])(
  "the newest work of a thread with %i answered approvals",
  (count) => {
    let held: Awaited<ReturnType<typeof catchUp>>;
    beforeAll(async () => {
      const thread = await system.startThread();
      const connected = await thread.connect();
      await thread.answeredApprovals(count);
      await thread.work(10);
      held = await catchUp(thread, connected);
    });
    for (const arm of ARMS) {
      it(`is held after: ${arm}`, () => {
        expect(held[arm].filter((activity) => activity.kind === "tool.completed")).toHaveLength(10);
      });
    }
  },
);
