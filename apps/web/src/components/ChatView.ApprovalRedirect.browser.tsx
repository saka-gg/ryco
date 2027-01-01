import {
  ORCHESTRATION_WS_METHODS,
  ProviderInstanceId,
  RuntimeSessionId,
  type EnvironmentApi,
  type EventId,
  MessageId,
  type OrchestrationReadModel,
  type OrchestrationThreadActivity,
  type TurnId,
} from "@ryco/contracts";
import {
  APPROVAL_REDIRECT_MIN_VISIBLE_MS,
  composeOutgoingPrompt,
  createFileReference,
} from "@ryco/client-runtime/state/composer";
import { createQuoteCitation, serializeQuoteCitation } from "@ryco/shared/quoteCitations";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { composerContextIntake } from "../composerContextIntake";
import { useComposerDraftStore } from "../composerDraftStore";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
  readEnvironmentApi,
} from "../environmentApi";
import { isMacPlatform } from "../lib/utils";
import { useMessageQueueStore } from "../messageQueueStore";
import {
  DEFAULT_VIEWPORT,
  LOCAL_ENVIRONMENT_ID,
  NOW_ISO,
  THREAD_ID,
  THREAD_KEY,
  THREAD_REF,
  createSnapshotForTargetUser,
  mountChatView,
  rpcHarness,
  setupChatViewBrowserSuite,
  toThreadWindowSnapshot,
  waitForComposerEditor,
  waitForComposerText,
  waitForLayout,
} from "./ChatView.browser.helpers";
import { askSettles } from "./composerDeck/deckTestQueries";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

type RecordedCommand = { readonly type: string } & Record<string, unknown>;

const RUNTIME = "runtime-redirect";
const TURN = "redirect-turn" as TurnId;
const REQUEST_ID = "req-redirect";
const IDENTITY = { requestEventId: `activity-${REQUEST_ID}`, runtimeSessionId: RUNTIME };

function approvalRequestedActivity(requestId: string, sequence: number) {
  const activity: OrchestrationThreadActivity = {
    id: `activity-${requestId}` as EventId,
    tone: "approval",
    kind: "approval.requested",
    summary: "Command approval requested",
    payload: {
      requestId,
      requestKind: "command",
      detail: "Bash: rm -rf build",
      runtimeSessionId: RUNTIME,
      approvalIdentity: { requestEventId: `activity-${requestId}`, runtimeSessionId: RUNTIME },
    },
    turnId: TURN,
    sequence,
    createdAt: NOW_ISO,
  };
  return activity;
}

function approvalResolvedActivity(requestId: string, sequence: number) {
  const activity: OrchestrationThreadActivity = {
    id: `approval-settled:${requestId}` as EventId,
    tone: "info",
    kind: "approval.resolved",
    summary: "Approval response delivered",
    payload: {
      requestId,
      runtimeSessionId: RUNTIME,
      approvalIdentity: { requestEventId: `activity-${requestId}`, runtimeSessionId: RUNTIME },
      decision: "decline",
    },
    turnId: null,
    sequence,
    createdAt: NOW_ISO,
  };
  return activity;
}

const approvalRequested = approvalRequestedActivity(REQUEST_ID, 1);

/** A send declines only an approval that has been on screen long enough to have been read. */
const waitUntilApprovalReadable = () =>
  new Promise((resolve) => setTimeout(resolve, APPROVAL_REDIRECT_MIN_VISIBLE_MS + 50));

async function mountThreadWaitingOnApproval(options: {
  readonly failDecline?: boolean;
  /** The session's runtime; another one than the approval's ended it. */
  readonly sessionRuntime?: string;
}) {
  const base = createSnapshotForTargetUser({
    targetMessageId: "msg-redirect-existing" as MessageId,
    targetText: "Existing turn",
    sessionStatus: "running",
  });
  const snapshot: OrchestrationReadModel = {
    ...base,
    threads: base.threads.map((thread) =>
      Object.assign({}, thread, {
        activities: [approvalRequested],
        session: {
          ...thread.session!,
          providerInstanceId: ProviderInstanceId.make("codex"),
          runtimeSessionId: RuntimeSessionId.make(options.sessionRuntime ?? RUNTIME),
          activeTurnId: TURN,
        },
      }),
    ),
  };
  const thread = snapshot.threads.find((candidate) => candidate.id === THREAD_ID)!;
  const mounted = await mountChatView({
    viewport: DEFAULT_VIEWPORT,
    snapshot,
    configureFixture: (value) => {
      value.serverConfig = {
        ...value.serverConfig,
        providers: value.serverConfig.providers.map((provider) => ({
          ...provider,
          supportsTurnSteering: true,
        })),
      };
    },
  });
  await waitForComposerEditor();
  const commands: RecordedCommand[] = [];
  const api = readEnvironmentApi(LOCAL_ENVIRONMENT_ID)!;
  const dispatchCommand: EnvironmentApi["orchestration"]["dispatchCommand"] = async (command) => {
    commands.push(command as unknown as RecordedCommand);
    if (options.failDecline && command.type === "thread.approval.respond") {
      throw new Error("Approval is no longer pending.");
    }
    return { sequence: snapshot.snapshotSequence + 1 };
  };
  __setEnvironmentApiOverrideForTests(LOCAL_ENVIRONMENT_ID, {
    ...api,
    orchestration: { ...api.orchestration, dispatchCommand },
  });
  return {
    declines: () => commands.filter((command) => command.type === "thread.approval.respond"),
    steers: () => commands.filter((command) => command.type === "thread.turn.steer"),
    /** The provider asks about something else too. */
    openApproval: (requestId: string) =>
      rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeThreadWindow, {
        kind: "snapshot",
        snapshot: toThreadWindowSnapshot(snapshot.snapshotSequence + 5, {
          ...thread,
          activities: [approvalRequested, approvalRequestedActivity(requestId, 2)],
        }),
      }),
    /**
     * The node projects the provider taking the decline: the approval leaves the list. The
     * activities after it are what the provider did next.
     */
    settleApproval: (next: ReadonlyArray<OrchestrationThreadActivity> = []) =>
      rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeThreadWindow, {
        kind: "snapshot",
        snapshot: toThreadWindowSnapshot(snapshot.snapshotSequence + 10 + next.length, {
          ...thread,
          activities: [approvalRequested, approvalResolvedActivity(REQUEST_ID, 2), ...next],
        }),
      }),
    cleanup: async () => {
      useMessageQueueStore.getState().clear(THREAD_KEY);
      __resetEnvironmentApiOverridesForTests();
      await mounted.cleanup();
    },
  };
}

/** Aims what is typed next at the approval: until then a message stays a message. */
async function chooseSomethingElse() {
  const button = page.getByRole("button", { name: "Do something else" });
  await expect.element(button).toBeEnabled();
  await askSettles();
  await button.click();
  await vi.waitFor(async () =>
    expect(placeholderOf(await waitForComposerEditor())).toContain("What to do instead"),
  );
}

const placeholderOf = (editor: HTMLElement) =>
  editor.getAttribute("aria-placeholder") ??
  editor.parentElement?.querySelector("[data-composer-placeholder]")?.textContent ??
  "";

async function sendFromComposer(text: string, options: { readonly invert?: boolean } = {}) {
  useComposerDraftStore.getState().setPrompt(THREAD_REF, text);
  await waitForComposerText(text);
  const editor = await waitForComposerEditor();
  editor.focus();
  const mac = isMacPlatform(navigator.platform);
  editor.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: options.invert === true && mac,
      ctrlKey: options.invert === true && !mac,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const queued = () => useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY] ?? [];
const draftPrompt = () => useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt;
const draftFileReferences = () =>
  useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.fileReferences ?? [];

const reference = createFileReference({
  path: "src/build.ts",
  lineStart: 3,
  lineEnd: 3,
  lines: ["rmSync(out);"],
  comment: "Keep the cache",
});
if (!reference) throw new Error("Expected a file reference.");
/** Lines a Review or Files panel hands to the thread's composer. */
const addFileReference = () =>
  composerContextIntake.deliver(THREAD_REF, { kind: "file-reference", reference });

describe("ChatView sending while an approval waits (full app)", () => {
  setupChatViewBrowserSuite();

  it("keeps the composer usable and redirects: declines first, steers once that settled", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      const editor = await waitForComposerEditor();
      expect(editor.getAttribute("contenteditable")).toBe("true");
      await chooseSomethingElse();
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Use the cache instead");
      await expect
        .element(page.getByRole("button", { name: "Decline and redirect" }))
        .toBeEnabled();

      await waitUntilApprovalReadable();
      await sendFromComposer("Use the cache instead");
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.declines()[0]).toMatchObject({
        requestId: REQUEST_ID,
        decision: "decline",
        approvalIdentity: IDENTITY,
      });
      // Nothing is steered before the provider took the decline.
      await waitForLayout();
      expect(harness.steers()).toEqual([]);
      expect(queued()).toEqual([]);

      harness.settleApproval();
      await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.steers()[0]).toMatchObject({
        expectedTurnId: TURN,
        message: { text: "Use the cache instead" },
      });
      await waitForComposerText("");
    } finally {
      await harness.cleanup();
    }
  });

  it("declines the next approval the redirected turn opens, then steers", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("Stop running tools");
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      // The provider takes the decline and asks about the next tool of the same batch.
      harness.settleApproval([approvalRequestedActivity("req-next-tool", 3)]);
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(2), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.declines()[1]).toMatchObject({
        requestId: "req-next-tool",
        decision: "decline",
      });
      await waitForLayout();
      expect(harness.steers()).toEqual([]);

      harness.settleApproval([
        approvalRequestedActivity("req-next-tool", 3),
        approvalResolvedActivity("req-next-tool", 4),
      ]);
      await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.steers()[0]).toMatchObject({ message: { text: "Stop running tools" } });
    } finally {
      await harness.cleanup();
    }
  });

  it("keeps the draft when another approval appeared just before the send", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Meant for the first");
      await waitForComposerText("Meant for the first");
      harness.openApproval("req-just-now");
      await expect.element(page.getByText("1 of 2")).toBeVisible();
      await sendFromComposer("Meant for the first");
      await expect.element(page.getByText("An approval just arrived")).toBeVisible();
      expect(harness.declines()).toEqual([]);
      expect(queued()).toEqual([]);
      expect(draftPrompt()).toBe("Meant for the first");
    } finally {
      await harness.cleanup();
    }
  });

  it("sends nothing and keeps the draft when the decline is refused", async () => {
    const harness = await mountThreadWaitingOnApproval({ failDecline: true });
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("Try another way");
      await expect.element(page.getByText("Couldn't decline the approval")).toBeVisible();
      expect(harness.steers()).toEqual([]);
      expect(queued()).toEqual([]);
      expect(draftPrompt()).toBe("Try another way");
    } finally {
      await harness.cleanup();
    }
  });

  it("does not send a draft changed while the decline settled, and steers it once resent", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("First thought");
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Second thought");
      await waitForComposerText("Second thought");
      harness.settleApproval();
      await expect.element(page.getByText("Approval declined, message not sent")).toBeVisible();
      expect(harness.steers()).toEqual([]);
      expect(queued()).toEqual([]);
      expect(draftPrompt()).toBe("Second thought");

      // The approval is gone, but the redirect still owns this turn: the resend steers instead
      // of following the queue setting.
      await sendFromComposer("Second thought");
      await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.steers()[0]).toMatchObject({ message: { text: "Second thought" } });
      expect(harness.declines()).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("steers the file references in with the redirect", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await vi.waitFor(() => expect(addFileReference()).toBe("added"));
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("Use the cache instead");
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      harness.settleApproval();
      await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(harness.steers()[0]).toMatchObject({
        message: {
          text: composeOutgoingPrompt({
            prompt: "Use the cache instead",
            fileReferences: [reference],
          }),
        },
      });
      await vi.waitFor(() => expect(draftFileReferences()).toEqual([]));
    } finally {
      await harness.cleanup();
    }
  });

  it("steers a quote chip in with the redirect, expanded once", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    const prompt = `Use this instead ${serializeQuoteCitation(
      createQuoteCitation({
        source: THREAD_REF,
        messageId: MessageId.make("msg-assistant-quoted"),
        selector: { exact: "Cache the build.", prefix: "", suffix: "", start: 0, end: 16 },
        comment: "Is this safe?",
      }),
    )}`;
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer(prompt);
      // The chip stays a chip in the draft the approval holds.
      await expect
        .element(
          page.getByRole("button", { name: "Show quoted text in conversation: Cache the build." }),
        )
        .toBeVisible();
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      harness.settleApproval();
      await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      const sent = composeOutgoingPrompt({ prompt });
      expect(sent).toContain("<assistant_quotes>");
      expect(harness.steers()[0]).toMatchObject({ message: { text: sent } });
    } finally {
      await harness.cleanup();
    }
  });

  it("does not send a draft that took a file reference while the decline settled", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("First thought");
      await vi.waitFor(() => expect(harness.declines()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(addFileReference()).toBe("added");
      harness.settleApproval();
      await expect.element(page.getByText("Approval declined, message not sent")).toBeVisible();
      expect(harness.steers()).toEqual([]);
      expect(queued()).toEqual([]);
      expect(draftPrompt()).toBe("First thought");
      expect(draftFileReferences()).toEqual([
        expect.objectContaining({ path: "src/build.ts", comment: "Keep the cache" }),
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("does not offer a redirect for an approval of an ended runtime", async () => {
    const harness = await mountThreadWaitingOnApproval({ sessionRuntime: "runtime-restarted" });
    try {
      const editor = await waitForComposerEditor();
      await vi.waitFor(() => expect(placeholderOf(editor)).toContain("Add something for later"));
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Carry on");
      await waitForComposerText("Carry on");
      await expect.element(page.getByRole("button", { name: "Allow once" })).toBeVisible();
      expect(page.getByRole("button", { name: "Do something else" }).elements()).toEqual([]);

      await waitUntilApprovalReadable();
      await sendFromComposer("Carry on");
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 8_000, interval: 16 });
      await waitForLayout();
      expect(harness.declines()).toEqual([]);
      expect(harness.steers()).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("keeps a message a message while an approval waits, and leaves the approval alone", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await sendFromComposer("After you're done");
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 8_000, interval: 16 });
      await waitForLayout();
      expect(harness.declines()).toEqual([]);
      expect(harness.steers()).toEqual([]);
      await expect.element(page.getByRole("button", { name: "Allow once" })).toBeEnabled();
    } finally {
      await harness.cleanup();
    }
  });

  it("queues with the alternate shortcut even when the approval was aimed at", async () => {
    const harness = await mountThreadWaitingOnApproval({});
    try {
      await waitUntilApprovalReadable();
      await chooseSomethingElse();
      await sendFromComposer("After you're done", { invert: true });
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 8_000, interval: 16 });
      await waitForLayout();
      expect(harness.declines()).toEqual([]);
      expect(harness.steers()).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });
});
