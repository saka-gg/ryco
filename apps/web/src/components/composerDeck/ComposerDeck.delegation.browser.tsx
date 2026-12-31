import "../../index.css";

// The chats a thread handed work to, where it was handed over from itself, and its Agent Control
// requests, on the deck.

import { useAgentControlStore } from "@ryco/client-runtime/state/agentControl";
import {
  AgentControlProposal,
  type AgentControlProposalView,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationShellSnapshot,
  type OrchestrationThreadShell,
  type ThreadLineage,
} from "@ryco/contracts";
import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { syncServerShellSnapshot, useStore } from "../../store";
import {
  AgentControlClientExecutorContext,
  type AgentControlClientExecutionPreviewState,
  type AgentControlClientExecutor,
} from "../agent-control/agentControlClientExecutor";
import { TestDeck } from "./composerDeckTestFixtures";
import { askSettles, deckChip } from "./deckTestQueries";

const fixture = vi.hoisted(() => ({
  acceptProposal: vi.fn().mockResolvedValue(undefined),
  rejectProposal: vi.fn().mockResolvedValue(undefined),
  dispatchCommand: vi.fn().mockResolvedValue(undefined),
}));
const ENV = EnvironmentId.make("deck-delegation-env");
const PROJECT_ID = ProjectId.make("deck-delegation-project");
const COORDINATOR = ThreadId.make("coordinator");
const REVIEWER = ThreadId.make("reviewer");

const delegatedFrom = (parent: ThreadId, root: ThreadId = parent): ThreadLineage => ({
  parentThreadId: parent,
  rootThreadId: root,
  relationship: "delegated",
});

function shell(
  id: string,
  title: string,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell {
  return {
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    goal: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  };
}

function seed(threads: ReadonlyArray<OrchestrationThreadShell>) {
  const snapshot: OrchestrationShellSnapshot = {
    snapshotSequence: 1,
    projects: [
      {
        id: PROJECT_ID,
        title: "Project",
        workspaceRoot: "/repo",
        projectMetadataDir: ".ryco",
        defaultModelSelection: null,
        customAvatarContentHash: null,
        preferredRemoteName: null,
        scripts: [],
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    ],
    threads,
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  useStore.setState(
    syncServerShellSnapshot({ activeEnvironmentId: ENV, environmentStateById: {} }, snapshot, ENV),
  );
}

function proposal(id: string, overrides: Record<string, unknown> = {}): AgentControlProposal {
  return Schema.decodeUnknownSync(AgentControlProposal)({
    proposalId: id,
    requestId: `request-${id}`,
    principal: { kind: "provider-session", threadId: COORDINATOR, providerInstanceId: "codex" },
    planVersion: 1,
    plan: {
      kind: "sendMessage",
      threadId: "first-worker",
      text: "Hidden message prompt",
      delivery: "queue",
    },
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: "Send a message",
    status: "completed",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:05.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    decidedAt: "2026-10-01T00:00:01.000Z",
    result: null,
    ...overrides,
  });
}

const completionReturn = (child: string, status: string) => ({
  revision: 1,
  childThreadId: child,
  initialMessageId: `initial-${child}`,
  parentThreadId: COORDINATOR,
  parentTurnId: "origin-turn",
  childTurnId: null,
  status,
  detail: `${status} detail`,
  updatedAt: "2026-10-01T00:00:05.000Z",
});

function seedQueue(active: ReadonlyArray<AgentControlProposalView>) {
  useAgentControlStore.getState().applyStreamEvent(ENV, {
    version: 1,
    type: "snapshot",
    queue: { revision: 0, active: [...active], recent: [] },
  });
}

const workers = [
  shell("coordinator", "Coordinator"),
  shell("later-worker", "Later worker", {
    createdAt: "2026-10-01T00:00:05.000Z",
    lineage: delegatedFrom(COORDINATOR),
    hasPendingUserInput: true,
  }),
  shell("first-worker", "First worker", {
    createdAt: "2026-10-01T00:00:01.000Z",
    lineage: delegatedFrom(COORDINATOR),
    latestTurn: {
      turnId: TurnId.make("running"),
      state: "running",
      requestedAt: "2026-10-01T00:00:02.000Z",
      startedAt: "2026-10-01T00:00:02.000Z",
      completedAt: null,
      assistantMessageId: MessageId.make("first-reply"),
    },
  }),
  shell("grandchild", "Grandchild worker", {
    lineage: delegatedFrom(ThreadId.make("first-worker"), COORDINATOR),
  }),
];

/** A client executor that can reach only the "Mac mini" node. */
const macMiniExecutor: AgentControlClientExecutor = {
  canExecute: (target) => target.environmentId === "env-mac-mini",
  approve: vi.fn().mockResolvedValue(undefined),
};

const rowTitles = () =>
  [...document.querySelectorAll('ul[aria-label="Other chats"] .deck-hit .nm')].map(
    (node) => node.textContent,
  );

/** The deck of one of these chats. */
const Deck = ({ threadId = COORDINATOR }: { readonly threadId?: ThreadId }) => (
  <TestDeck model={{ environmentId: ENV, threadId }} />
);

const button = (name: string | RegExp) =>
  page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });

describe("delegation on the deck", () => {
  beforeEach(() => {
    __setEnvironmentApiOverrideForTests(ENV, {
      agentControl: {
        acceptProposal: fixture.acceptProposal,
        rejectProposal: fixture.rejectProposal,
      },
      orchestration: { dispatchCommand: fixture.dispatchCommand },
    } as never);
  });
  afterEach(() => {
    __resetEnvironmentApiOverridesForTests();
    useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
    useAgentControlStore.getState().clearEnvironment(ENV);
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("has nothing to show for a chat without either", async () => {
    seed([shell("coordinator", "Coordinator")]);
    const mounted = await render(<Deck />);
    try {
      expect(document.querySelector(".deck-chip")).toBeNull();
      expect(document.querySelector("[data-composer-deck]")).toHaveAttribute("data-on", "false");
    } finally {
      await mounted.unmount();
    }
  });

  it("is one chip until opened, then lists the chats it started in the order they came", async () => {
    seed(workers);
    seedQueue([
      proposal("create", {
        completionReturns: [
          completionReturn("first-worker", "waiting"),
          completionReturn("later-worker", "delivered"),
        ],
      }),
    ]);
    const mounted = await render(<Deck />);
    try {
      const chip = button(/^2 chats/);
      await expect.element(chip).toHaveAttribute("aria-expanded", "false");
      await expect.element(chip).toHaveAccessibleName("2 chats, 1 needs you · 1 working");
      expect(rowTitles()).toEqual([]);

      await chip.click();
      await expect.element(chip).toHaveAttribute("aria-expanded", "true");
      // Direct children only: the grandchild belongs to its own parent.
      expect(rowTitles()).toEqual(["First worker", "Later worker"]);
      await expect.element(page.getByText("This chat gets each result as it comes.")).toBeVisible();
      await expect.element(page.getByText("Needs you", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Agent Control activity · 1")).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("scrolls a long list above the line, so it can always be closed", async () => {
    seed([
      shell("coordinator", "Coordinator"),
      ...Array.from({ length: 40 }, (_, index) =>
        shell(`worker-${index}`, `Worker ${index}`, {
          createdAt: `2026-10-01T00:00:${String(index + 1).padStart(2, "0")}.000Z`,
          lineage: delegatedFrom(COORDINATOR),
          backgroundLiveness: "working",
        }),
      ),
    ]);
    // Where the composer has it: at the bottom, growing upward.
    const mounted = await render(
      <div style={{ position: "fixed", inset: "auto 0 0 0", width: 640 }}>
        <Deck />
      </div>,
    );
    try {
      const chip = button(/^40 chats/);
      await chip.click();
      const panel = page.getByTestId("composer-deck-panel-threads").element();
      expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight);
      expect(panel.clientHeight).toBeLessThanOrEqual(300);
      await chip.click();
      await expect.element(chip).toHaveAttribute("aria-expanded", "false");
    } finally {
      await mounted.unmount();
    }
  });

  it("asks before a request runs, with everything about it behind Details", async () => {
    seed([shell("coordinator", "Coordinator")]);
    const pending = proposal("remove", {
      status: "pending-user-approval",
      decidedAt: null,
      plan: {
        kind: "removeProject",
        projectId: "project-1",
        expected: {
          title: "Project one",
          workspaceRoot: "/workspace/project-one",
          repositoryIdentityKey: null,
          updatedAt: "2026-10-01T00:00:00.000Z",
        },
        expectedThreadIds: [],
        force: false,
      },
      riskTags: ["removes-project"],
      promptSummary: "Unlink the old project",
    });
    seedQueue([pending]);
    const mounted = await render(<Deck />);
    try {
      await askSettles();
      const ask = page.getByRole("region", { name: /^Unlink project/ });
      await expect.element(ask).toMatchTextContent(/Unlink project\?\s*Destructive/);
      const card = page.getByTestId("agent-control-proposal-card");
      await expect.element(card).not.toBeInTheDocument();
      await button("Details").click();
      await expect.element(card).toBeVisible();
      await expect.element(page.getByText("Destructive · Ryco records only")).toBeVisible();
      // One set of decisions: the card's own buttons stay hidden here.
      expect(button("Approve").elements()).toHaveLength(1);
      await button("Approve").click();
      expect(fixture.acceptProposal).toHaveBeenCalledWith({ proposalId: "remove" });

      seedQueue([{ ...pending, status: "approved", decidedAt: "2026-10-01T00:00:06.000Z" }]);
      await expect.element(ask).not.toBeInTheDocument();
      // Told among what Agent Control did.
      await button(/^Agent Control/).click();
      await expect
        .element(page.getByRole("list", { name: "Agent Control activity" }))
        .toMatchTextContent(/Unlink project/);
    } finally {
      await mounted.unmount();
    }
  });

  it("offers only Reject for requests this client cannot approve, and runs copies it can", async () => {
    seed([shell("coordinator", "Coordinator")]);
    const pendingFields = { status: "pending-user-approval", decidedAt: null, promptSummary: null };
    const unsupported: AgentControlProposalView = {
      ...proposal("future", { ...pendingFields, createdAt: "2026-10-01T00:00:00.000Z" }),
      plan: { kind: "unsupported", originalKind: "mirrorRepository" },
    };
    const copy = proposal("copy", {
      ...pendingFields,
      createdAt: "2026-10-01T00:00:01.000Z",
      plan: {
        kind: "copyProjectToNode",
        source: { kind: "repository", remoteUrl: "https://github.com/example/ryco", title: "ryco" },
        target: { environmentId: "env-mac-mini", label: "Mac mini" },
        destination: { kind: "default" },
        bringCommits: false,
        bringChanges: false,
        copySettings: false,
        setup: null,
        followUpThread: null,
      },
    });
    seedQueue([unsupported, copy]);
    const mounted = await render(<Deck />);
    try {
      await askSettles();
      // One at a time: the other waits behind the pager.
      await expect.element(page.getByText("1 of 2")).toBeVisible();
      await expect
        .element(page.getByRole("region", { name: /^Unsupported request/ }))
        .toMatchTextContent(/mirrorRepository/);
      await expect.element(page.getByText("Update Ryco to review this request.")).toBeVisible();
      expect(button("Approve").elements()).toHaveLength(0);
      await expect.element(button("Update Ryco")).toBeVisible();
      await button("Reject").click();
      expect(fixture.rejectProposal).toHaveBeenCalledWith({ proposalId: "future" });

      await button("Next").click();
      await expect
        .element(page.getByText("Approve in Ryco on a computer connected to Mac mini"))
        .toBeVisible();
      await expect.element(button("Update Ryco")).not.toBeInTheDocument();
      expect(button("Approve").elements()).toHaveLength(0);
    } finally {
      await mounted.unmount();
    }

    // A client that can run the copy against its target approves it through its executor.
    const withExecutor = await render(
      <AgentControlClientExecutorContext.Provider value={macMiniExecutor}>
        <Deck />
      </AgentControlClientExecutorContext.Provider>,
    );
    try {
      await askSettles();
      expect(button("Approve").elements()).toHaveLength(0);
      await button("Next").click();
      await askSettles();
      await button("Approve").click();
      await expect
        .poll(() => macMiniExecutor.approve)
        .toHaveBeenCalledWith({ environmentId: ENV, proposal: copy });
      expect(fixture.acceptProposal).not.toHaveBeenCalled();
    } finally {
      await withExecutor.unmount();
    }
  });

  it("shows where a copy lands on its target before Approve, in full behind Details", async () => {
    seed([shell("coordinator", "Coordinator")]);
    const copy = proposal("copy", {
      status: "pending-user-approval",
      decidedAt: null,
      promptSummary: null,
      riskTags: ["creates-project", "cross-node", "runs-commands"],
      plan: {
        kind: "copyProjectToNode",
        source: {
          kind: "project",
          projectId: "project-1",
          title: "ryco",
          expectedUpdatedAt: "2026-10-01T00:00:00.000Z",
        },
        target: { environmentId: "env-mac-mini", label: "Mac mini" },
        destination: { kind: "default" },
        bringCommits: false,
        bringChanges: false,
        copySettings: true,
        setup: { command: "bun install", saveAsScript: false },
        followUpThread: {
          title: "Finish setting up ryco",
          prompt: "Install the toolchain and run the tests.",
          runtimeMode: "approval-required",
          envMode: "local",
          modelSelection: null,
        },
      },
    });
    seedQueue([copy]);
    let state: AgentControlClientExecutionPreviewState | null = null;
    const listeners = new Set<() => void>();
    const show = (next: AgentControlClientExecutionPreviewState) => {
      state = next;
      for (const listener of listeners) listener();
    };
    const load = vi.fn(() => show({ status: "loading" }));
    const executor: AgentControlClientExecutor = {
      canExecute: () => true,
      approve: vi.fn().mockResolvedValue(undefined),
      previews: {
        load,
        read: () => state,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    };
    const mounted = await render(
      <AgentControlClientExecutorContext.Provider value={executor}>
        <Deck />
      </AgentControlClientExecutorContext.Provider>,
    );
    try {
      await askSettles();
      await expect.element(page.getByText("Checking Mac mini…")).toBeVisible();
      expect(load).toHaveBeenCalledWith({ environmentId: ENV, proposal: copy });

      show({
        status: "ready",
        preview: {
          targetLabel: "Mac mini",
          destination: {
            path: "/Users/me/Code/ryco",
            tag: "new folder",
            note: "Mac mini's code directory.",
          },
          followUpModel: "Opus 5.5 · Claude",
          problem: null,
        },
      });
      const line = page.getByTestId("agent-control-execution-preview");
      await expect
        .element(line)
        .toMatchTextContent(/To\s*\/Users\/me\/Code\/ryco\s*on Mac mini · new folder/);
      await expect.element(line).toMatchTextContent(/Setup thread: Opus 5\.5 · Claude/);
      // The command it runs, verbatim, beside it.
      await expect
        .element(page.getByTestId("agent-control-plan-facts"))
        .toMatchTextContent(/Runs on Mac mini\s*bun install/);

      // Details shows the whole preview in the card, in place of the line: the folder, what it
      // brings and the command, without expanding the plan.
      await button("Details").click();
      const block = page.getByTestId("agent-control-execution-preview");
      await expect.element(block).toMatchTextContent(/On Mac mini/);
      await expect.element(block).toMatchTextContent(/Mac mini's code directory\./);
      await expect.element(block).toMatchTextContent(/Brings\s*Project settings/);
      await expect.element(block).toMatchTextContent(/Runs on Mac mini\s*bun install/);
      await expect.element(block).toMatchTextContent(/Then starts\s*Finish setting up ryco/);
      expect(block.elements()).toHaveLength(1);
      // The card's summary says it too, not the server's titles-only text.
      await expect
        .element(page.getByText(/^Copy ryco to a folder named after the source/))
        .toMatchTextContent(/runs `bun install`/);
      expect(load).toHaveBeenCalledTimes(1);

      await button("Approve").click();
      await expect
        .poll(() => executor.approve)
        .toHaveBeenCalledWith({ environmentId: ENV, proposal: copy });
    } finally {
      await mounted.unmount();
    }
  });

  it("tells a delegated thread who created and who manages it", async () => {
    const child = ThreadId.make("child");
    seed([
      shell("coordinator", "Coordinator"),
      shell("reviewer", "Reviewer"),
      shell("child", "Clarify size metrics", { lineage: delegatedFrom(COORDINATOR) }),
      shell("sibling", "Count lines", { lineage: delegatedFrom(COORDINATOR) }),
    ]);
    seedQueue([
      proposal("create", { completionReturns: [completionReturn("child", "waiting")] }),
      proposal("interrupt", {
        principal: { kind: "provider-session", threadId: REVIEWER, providerInstanceId: "codex" },
        plan: { kind: "interruptThread", threadId: "child" },
        decidedAt: "2026-10-01T00:00:09.000Z",
      }),
      // A message directs nothing: a newer one from another chat names no manager.
      proposal("steer", {
        principal: { kind: "provider-session", threadId: "sibling", providerInstanceId: "codex" },
        plan: { kind: "sendMessage", threadId: "child", text: "Hidden", delivery: "steer" },
        decidedAt: "2026-10-01T00:00:10.000Z",
      }),
    ]);
    const mounted = await render(<Deck threadId={child} />);
    try {
      await button("From Coordinator").click();
      const panel = page.getByTestId("composer-deck-panel-origin");
      await expect.element(panel).toMatchTextContent(/Given by Coordinator\s*Managed by Reviewer/);
      await expect
        .element(panel)
        .toMatchTextContent(
          /The result goes back when this chat finishes\s*1 other chat from there/,
        );
      await expect
        .element(page.getByRole("link", { name: "Coordinator" }))
        .toHaveAttribute("href", "/deck-delegation-env/coordinator");
    } finally {
      await mounted.unmount();
    }
  });

  it("never shows a delegated task that reported back as its parent's manager", async () => {
    seed(workers);
    seedQueue([
      proposal("create", { completionReturns: [completionReturn("first-worker", "waiting")] }),
      proposal("report-back", {
        principal: {
          kind: "provider-session",
          threadId: "first-worker",
          providerInstanceId: "codex",
        },
        plan: {
          kind: "sendMessage",
          threadId: "coordinator",
          text: "PR is green",
          delivery: "queue",
        },
        decidedAt: "2026-10-01T00:00:09.000Z",
      }),
    ]);
    const mounted = await render(<Deck />);
    try {
      await expect.element(button(/^2 chats/)).toBeVisible();
      expect(deckChip("origin")).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it("previews a child's reply and answers its question for the child's own thread", async () => {
    seed(workers);
    useStore.setState((state) => {
      const environmentState = state.environmentStateById[ENV]!;
      return {
        environmentStateById: {
          ...state.environmentStateById,
          [ENV]: {
            ...environmentState,
            messageIdsByThreadId: {
              ...environmentState.messageIdsByThreadId,
              [ThreadId.make("first-worker")]: [MessageId.make("first-reply")],
            },
            messageByThreadId: {
              ...environmentState.messageByThreadId,
              [ThreadId.make("first-worker")]: {
                [MessageId.make("first-reply")]: {
                  id: MessageId.make("first-reply"),
                  role: "assistant",
                  text: "Walking 214 import edges across apps/ and packages/.",
                  createdAt: "2026-10-01T00:00:03.000Z",
                  streaming: true,
                },
              } as never,
            },
            activityIdsByThreadId: {
              ...environmentState.activityIdsByThreadId,
              [ThreadId.make("later-worker")]: ["question"],
            },
            activityByThreadId: {
              ...environmentState.activityByThreadId,
              [ThreadId.make("later-worker")]: {
                question: {
                  id: EventId.make("question"),
                  tone: "info",
                  kind: "user-input.requested",
                  summary: "Question",
                  payload: {
                    requestId: "size-question",
                    questions: [
                      {
                        id: "scope",
                        header: "Scope",
                        question: "Should size include generated files?",
                        options: [
                          { label: "Source only", description: "Skip generated files" },
                          { label: "Everything", description: "Count all files" },
                        ],
                      },
                    ],
                  },
                  turnId: null,
                  createdAt: "2026-10-01T00:00:06.000Z",
                },
              },
            },
          },
        },
      };
    });
    // The deck lives inside the composer's form: answering must never submit it.
    const composerSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const mounted = await render(
      <form onSubmit={composerSubmit}>
        <Deck />
      </form>,
    );
    try {
      expect(document.querySelectorAll("form form")).toHaveLength(0);
      await button(/^2 chats/).click();
      const rows = page.getByRole("list", { name: "Other chats" });
      await rows.getByRole("button", { name: /^First worker/ }).click();
      await expect
        .element(page.getByText("Walking 214 import edges across apps/ and packages/."))
        .toBeVisible();

      // What the other one asks is answered right here, as the chat that asks it.
      const ask = page.getByRole("region", { name: "Scope" });
      await expect.element(ask).toMatchTextContent(/Later worker\s*is waiting/);
      await expect.element(ask.getByText("Should size include generated files?")).toBeVisible();
      await askSettles();
      await button("Source only").click();
      await vi.waitFor(() => expect(fixture.dispatchCommand).toHaveBeenCalled());
      expect(composerSubmit).not.toHaveBeenCalled();
      expect(fixture.dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
        type: "thread.user-input.respond",
        threadId: "later-worker",
        requestId: "size-question",
        answers: { scope: "Source only" },
      });
    } finally {
      await mounted.unmount();
    }
  });
});
