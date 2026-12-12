import {
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  type ThreadId,
} from "@ryco/contracts";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  setupChatViewBrowserSuite,
  DEFAULT_VIEWPORT,
  LOCAL_ENVIRONMENT_ID,
  NOW_ISO,
  PROJECT_DRAFT_KEY,
  PROJECT_ID,
  createDraftOnlySnapshot,
  fixture,
  mountChatView,
  rpcHarness,
  waitForLayout,
  waitForSendButton,
  waitForServerConfigToApply,
  wsRequests,
} from "./ChatView.browser.helpers";
import { WsRpcFailure } from "../../test/wsRpcHarness";

// Hoisted per suite: a mock registered from the shared helpers runs after this file's static imports.
vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

const DRAFT_ID = DraftId.make("draft-first-send-rollback");
const DRAFT_THREAD_ID = "thread-first-send-rollback" as ThreadId;
const DRAFT_THREAD_REF = scopeThreadRef(LOCAL_ENVIRONMENT_ID, DRAFT_THREAD_ID);
const PROMPT = "Fix the flaky build";
const FAILURE = "The provider could not start.";

function seedProjectDraft(): void {
  useComposerDraftStore.setState({
    draftThreadsByThreadKey: {
      [DRAFT_ID]: {
        threadId: DRAFT_THREAD_ID,
        environmentId: LOCAL_ENVIRONMENT_ID,
        projectId: PROJECT_ID,
        logicalProjectKey: PROJECT_DRAFT_KEY,
        createdAt: NOW_ISO,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        envMode: "local",
      },
    },
    logicalProjectDraftThreadKeyByLogicalProjectKey: { [PROJECT_DRAFT_KEY]: DRAFT_ID },
  });
}

/** The node created the draft's thread (`dispatchBootstrapTurnStart`): the shell lists it. */
function emitThreadCreated(): void {
  const template = fixture.snapshot.projects[0]!;
  rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeShell, {
    kind: "thread-upserted",
    sequence: fixture.snapshot.snapshotSequence + 1,
    thread: {
      id: DRAFT_THREAD_ID,
      projectId: PROJECT_ID,
      title: PROMPT,
      modelSelection: template.defaultModelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      session: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    },
  });
}

/** The turn start failed after the create: the node deletes the thread again. */
function emitThreadDeleted(): void {
  rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeShell, {
    kind: "thread-removed",
    sequence: fixture.snapshot.snapshotSequence + 2,
    threadId: DRAFT_THREAD_ID,
  });
}

function turnStartCount(): number {
  return wsRequests.filter(
    (request) =>
      request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
      (request as { type?: string }).type === "thread.turn.start",
  ).length;
}

function draftRow(): Element | null {
  return document.querySelector(`[data-testid="thread-row-${DRAFT_THREAD_ID}"]`);
}

function errorToast(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-slot="toast-root"][data-type="error"]');
}

describe("ChatView first send the node rolls back (full app)", () => {
  setupChatViewBrowserSuite();

  it.each([
    ["the deletion arrives before the rejection", "deleted-first"],
    ["the rejection arrives before the deletion", "rejected-first"],
  ] as const)("keeps the draft, its prompt and the error when %s", async (_label, order) => {
    seedProjectDraft();
    let deletedAfterRejection = false;
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      initialPath: `/draft/${DRAFT_ID}`,
      resolveRpc: (body) => {
        if (body._tag !== ORCHESTRATION_WS_METHODS.dispatchCommand) return undefined;
        if ((body as { type?: string }).type !== "thread.turn.start") {
          return { sequence: fixture.snapshot.snapshotSequence };
        }
        emitThreadCreated();
        if (order === "deleted-first") {
          emitThreadDeleted();
        } else {
          // Once the client has applied the rejection (restored the composer).
          setTimeout(() => {
            emitThreadDeleted();
            deletedAfterRejection = true;
          }, 250);
        }
        return new WsRpcFailure(new OrchestrationDispatchCommandError({ message: FAILURE }));
      },
    });

    try {
      await waitForServerConfigToApply();
      await vi.waitFor(() => expect(draftRow()).not.toBeNull(), { timeout: 8_000, interval: 16 });
      useComposerDraftStore.getState().setPrompt(DRAFT_ID, PROMPT);
      await waitForLayout();
      (await waitForSendButton()).click();

      await vi.waitFor(() => expect(turnStartCount()).toBe(1), { timeout: 8_000, interval: 16 });
      if (order === "rejected-first") {
        await vi.waitFor(() => expect(deletedAfterRejection).toBe(true), {
          timeout: 8_000,
          interval: 16,
        });
      }

      await vi.waitFor(
        () => {
          const session = useComposerDraftStore.getState().getDraftThreadByRef(DRAFT_THREAD_REF);
          expect(session).not.toBeNull();
          expect(session?.promotedTo ?? null).toBeNull();
          expect(useComposerDraftStore.getState().draftsByThreadKey[DRAFT_ID]?.prompt).toBe(PROMPT);
          expect(draftRow()).not.toBeNull();
          expect(mounted.router.state.location.pathname).toBe(`/draft/${DRAFT_ID}`);
          // The send's error, reported on the draft (a thread-error toast).
          expect(errorToast()?.textContent).toContain(FAILURE);
        },
        { timeout: 8_000, interval: 16 },
      );
      await waitForLayout();
      // Still the draft, a moment later: nothing removes it once settled.
      expect(useComposerDraftStore.getState().getDraftThreadByRef(DRAFT_THREAD_REF)).not.toBeNull();
      expect(mounted.router.state.location.pathname).toBe(`/draft/${DRAFT_ID}`);
    } finally {
      await mounted.cleanup();
    }
  });
});
