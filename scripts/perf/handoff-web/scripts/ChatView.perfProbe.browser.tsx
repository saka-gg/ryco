// TEMPORARY measurement probe (not committed).
import "../index.css";

import {
  EventId,
  type MessageId,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type ThreadId,
  type TurnId,
} from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { useStore } from "../store";
import * as chatViewLazySurfaces from "./chat/chatViewLazySurfaces";
import {
  DEFAULT_VIEWPORT,
  LOCAL_ENVIRONMENT_ID,
  NOW_ISO,
  THREAD_ID,
  addThreadToSnapshot,
  createSnapshotForTargetUser,
  mountChatView,
  serverThreadPath,
  setupChatViewBrowserSuite,
  waitForComposerEditor,
  waitForLayout,
  waitForURL,
} from "./ChatView.browser.helpers";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

const probe = vi.hoisted(() => {
  const state = { commits: 0, fibers: 0, names: new Map<string, number>() };
  const isComp = (t: number) => t === 0 || t === 1 || t === 11 || t === 14 || t === 15;
  const nameOf = (f: any): string =>
    f.type?.displayName ||
    f.type?.name ||
    f.type?.type?.displayName ||
    f.type?.type?.name ||
    f.type?.render?.displayName ||
    f.type?.render?.name ||
    "?";
  (globalThis as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject() {
      return 1;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, root: any) {
      state.commits++;
      const stack: any[] = [root.current];
      while (stack.length) {
        const f = stack.pop();
        if (isComp(f.tag) && (f.flags & 1) !== 0) {
          state.fibers++;
          const n = nameOf(f);
          state.names.set(n, (state.names.get(n) ?? 0) + 1);
        }
        const alt = f.alternate;
        if (f.child && !(alt && alt.child === f.child)) {
          for (let c = f.child; c; c = c.sibling) stack.push(c);
        }
      }
    },
  };
  return {
    state,
    reset() {
      state.commits = 0;
      state.fibers = 0;
      state.names.clear();
    },
    report(label: string) {
      const top = [...state.names].toSorted((a, b) => b[1] - a[1]).slice(0, 40);
      (globalThis as any).__probeReports = ((globalThis as any).__probeReports ?? "") +
        `PROBE ${label}: commits=${state.commits} fibers=${state.fibers}\n` +
        top.map(([n, c]) => `  ${c}\t${n}`).join("\n") + "\n";
      return { commits: state.commits, fibers: state.fibers, names: new Map(state.names) };
    },
  };
});

const TURN_ID = "turn-probe" as TurnId;
const SECOND_THREAD = "thread-probe-second" as ThreadId;
let seq = 5_000;

function runningSnapshot(): OrchestrationReadModel {
  let snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-probe" as MessageId,
    targetText: "probe target",
  });
  snapshot = addThreadToSnapshot(snapshot, SECOND_THREAD);
  const first = snapshot.threads.find((t) => t.id === THREAD_ID)!;
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) => {
      if (thread.id === SECOND_THREAD) {
        return {
          ...thread,
          title: "Second",
          messages: first.messages.map((m) => ({ ...m, id: `${m.id}-b` as MessageId })),
        };
      }
      if (thread.id !== THREAD_ID) return thread;
      const started = Date.parse(NOW_ISO) + 60_000;
      return {
        ...thread,
        latestTurn: {
          turnId: TURN_ID,
          state: "running",
          requestedAt: new Date(started).toISOString(),
          startedAt: new Date(started).toISOString(),
          completedAt: null,
          assistantMessageId: null,
        },
        session: { ...thread.session!, status: "running", activeTurnId: TURN_ID },
      };
    }),
  } as OrchestrationReadModel;
}

function appendActivity(index: number) {
  seq += 1;
  const at = new Date(Date.parse(NOW_ISO) + 61_000 + index * 100).toISOString();
  useStore.getState().applyOrchestrationEvents(
    [
      {
        sequence: seq,
        eventId: EventId.make(`probe-${seq}`),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.activity-appended",
        payload: {
          threadId: THREAD_ID,
          activity: {
            id: EventId.make(`probe-activity-${index}`),
            tone: "tool",
            kind: "tool.completed",
            summary: "Ran command",
            payload: {
              itemType: "command_execution",
              status: "completed",
              title: "Ran command",
              detail: `bun run step-${index}`,
            },
            turnId: TURN_ID,
            createdAt: at,
          },
        },
      } as unknown as OrchestrationEvent,
    ],
    LOCAL_ENVIRONMENT_ID,
  );
}

async function settle() {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (probe.state.commits === last) return;
    last = probe.state.commits;
  }
}

describe("perf probe", () => {
  setupChatViewBrowserSuite();

  it("measures activity appends and warm thread switches", async () => {
    await Promise.all(Object.values(chatViewLazySurfaces).map((s) => s.preload()));
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot: runningSnapshot() });
    const open = async (threadId: ThreadId) => {
      await mounted.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: LOCAL_ENVIRONMENT_ID, threadId },
      });
      await waitForURL(mounted.router, (p) => p === serverThreadPath(threadId), "open");
      await waitForComposerEditor();
      await waitForLayout();
      await settle();
    };
    try {
      await vi.waitFor(() =>
        expect(document.querySelectorAll("[data-message-id]").length).toBeGreaterThan(0),
      );
      await settle();
      probe.reset();
      for (let i = 0; i < 5; i++) {
        appendActivity(i);
        await waitForLayout();
      }
      await settle();
      probe.report("activity x5");

      await open(SECOND_THREAD);
      await open(THREAD_ID);
      probe.reset();
      await open(SECOND_THREAD);
      probe.report("warm switch to second");
      probe.reset();
      await open(THREAD_ID);
      probe.report("warm switch back to first");
    } finally {
      await mounted.cleanup();
    }
    throw new Error("REPORT\n" + (globalThis as any).__probeReports);
  });
});
