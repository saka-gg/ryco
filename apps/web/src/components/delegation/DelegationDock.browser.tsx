import "../../index.css";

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
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { setSharingMode } from "../../sharingMode";
import { syncServerShellSnapshot, useStore } from "../../store";
import {
  AgentControlClientExecutorContext,
  type AgentControlClientExecutionPreviewState,
  type AgentControlClientExecutor,
} from "../agent-control/agentControlClientExecutor";
import { DelegationDock } from "./DelegationDock";

const fixture = vi.hoisted(() => ({
  acceptProposal: vi.fn().mockResolvedValue(undefined),
  rejectProposal: vi.fn().mockResolvedValue(undefined),
  dispatchCommand: vi.fn().mockResolvedValue(undefined),
}));
const ENV = EnvironmentId.make("delegation-dock-env");
const PROJECT_ID = ProjectId.make("delegation-dock-project");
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
  [...document.querySelectorAll('[data-testid="delegation-dock"] button[aria-expanded] .truncate')]
    .map((node) => node.textContent)
    .filter(
      (text) => text === "First worker" || text === "Later worker" || text === "Grandchild worker",
    );

describe("DelegationDock", () => {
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

  it("renders nothing for a thread without delegation or Agent Control", async () => {
    seed([shell("coordinator", "Coordinator")]);
    const onPresenceChange = vi.fn();
    const mounted = await render(
      <DelegationDock
        environmentId={ENV}
        threadId={COORDINATOR}
        onPresenceChange={onPresenceChange}
      />,
    );
    try {
      expect(document.querySelector('[data-testid="delegation-dock"]')).toBeNull();
      expect(onPresenceChange).toHaveBeenLastCalledWith(false);
    } finally {
      await mounted.unmount();
    }
  });

  it("is one line until opened, then lists direct children in creation order", async () => {
    seed(workers);
    seedQueue([
      proposal("create", {
        completionReturns: [
          completionReturn("first-worker", "waiting"),
          completionReturn("later-worker", "delivered"),
        ],
      }),
    ]);
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={COORDINATOR} />);
    try {
      const header = page.getByRole("button", { name: /2 delegated/ });
      await expect.element(header).toHaveAttribute("aria-expanded", "false");
      await expect
        .element(header)
        .toMatchTextContent(/2 delegated\s*1 working · 1 needs you · 1 of 2 returned/);
      expect(rowTitles()).toEqual([]);

      await header.click();
      await expect.element(header).toHaveAttribute("aria-expanded", "true");
      // Direct children only (spec D8): the grandchild belongs to its own parent's dock.
      expect(rowTitles()).toEqual(["First worker", "Later worker"]);
      await expect.element(page.getByText("Result pending")).toBeVisible();
      await expect.element(page.getByText("Returned", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Needs your answer").first()).toBeVisible();
      await expect.element(page.getByText(/Agent Control activity · 1/)).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("scrolls a long opened list under its header, so the dock can always be closed", async () => {
    await page.viewport(900, 600);
    seed([
      shell("coordinator", "Coordinator"),
      ...Array.from({ length: 40 }, (_, index) =>
        shell(`worker-${index}`, `Worker ${index}`, {
          createdAt: `2026-10-01T00:00:${String(index + 1).padStart(2, "0")}.000Z`,
          lineage: delegatedFrom(COORDINATOR),
        }),
      ),
    ]);
    // Composer-like placement: the dock sits at the bottom and grows upward.
    const mounted = await render(
      <div style={{ position: "fixed", inset: "auto 0 0 0", width: 640 }}>
        <DelegationDock environmentId={ENV} threadId={COORDINATOR} />
      </div>,
    );
    try {
      const header = page.getByRole("button", { name: /40 delegated/ });
      await header.click();
      await expect.element(header).toHaveAttribute("aria-expanded", "true");
      const body = document.querySelector<HTMLElement>('[data-testid="delegation-dock-body"]');
      expect(body).not.toBeNull();
      expect(body!.scrollHeight).toBeGreaterThan(body!.clientHeight);
      const dock = document.querySelector<HTMLElement>('[data-testid="delegation-dock"]')!;
      expect(dock.getBoundingClientRect().height).toBeLessThan(window.innerHeight * 0.6);
      expect(header.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(0);

      await header.click();
      await expect.element(header).toHaveAttribute("aria-expanded", "false");
    } finally {
      await mounted.unmount();
    }
  });

  it("keeps a pending approval actionable on one line with its full card behind Details", async () => {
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
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={COORDINATOR} />);
    try {
      const row = page.getByTestId("delegation-dock-approval");
      await expect.element(row).toMatchTextContent(/Unlink project.*Destructive/);
      await expect.element(page.getByTestId("agent-control-proposal-card")).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Details" }).click();
      await expect.element(page.getByTestId("agent-control-proposal-card")).toBeVisible();
      await expect.element(page.getByText("Destructive · Ryco records only")).toBeVisible();
      // One decision set: the card's own buttons stay hidden in the dock.
      expect(page.getByRole("button", { name: "Approve", exact: true }).elements()).toHaveLength(1);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      expect(fixture.acceptProposal).toHaveBeenCalledWith({ proposalId: "remove" });

      seedQueue([{ ...pending, status: "approved", decidedAt: "2026-10-01T00:00:06.000Z" }]);
      await expect.element(page.getByText(/You approved Unlink project/)).toBeVisible();
      await expect.element(page.getByTestId("delegation-dock-approval")).not.toBeInTheDocument();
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
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={COORDINATOR} />);
    try {
      const unsupportedRow = page
        .getByTestId("delegation-dock-approval")
        .filter({ hasText: "Unsupported request" });
      await expect.element(unsupportedRow).toMatchTextContent(/mirrorRepository/);
      await expect.element(page.getByText("Update Ryco to review this request.")).toBeVisible();
      await expect
        .element(page.getByText("Approve in Ryco on a computer connected to Mac mini"))
        .toBeVisible();
      expect(page.getByRole("button", { name: "Approve", exact: true }).elements()).toHaveLength(0);
      expect(page.getByRole("button", { name: "Update Ryco" }).elements()).toHaveLength(1);
      await unsupportedRow.getByRole("button", { name: "Reject", exact: true }).click();
      expect(fixture.rejectProposal).toHaveBeenCalledWith({ proposalId: "future" });
    } finally {
      await mounted.unmount();
    }

    // A client that can run the copy against its target approves it through its executor.
    const withExecutor = await render(
      <AgentControlClientExecutorContext.Provider value={macMiniExecutor}>
        <DelegationDock environmentId={ENV} threadId={COORDINATOR} />
      </AgentControlClientExecutorContext.Provider>,
    );
    try {
      expect(page.getByRole("button", { name: "Approve", exact: true }).elements()).toHaveLength(1);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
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
        <DelegationDock environmentId={ENV} threadId={COORDINATOR} />
      </AgentControlClientExecutorContext.Provider>,
    );
    try {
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
      // The command it runs, verbatim, on the row too.
      await expect
        .element(page.getByTestId("agent-control-plan-facts"))
        .toMatchTextContent(/Runs on Mac mini\s*bun install/);

      // Details shows the whole preview in the card, in place of the line: the folder, what it
      // brings and the command, without expanding the plan.
      await page.getByRole("button", { name: "Details" }).click();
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

      await page.getByRole("button", { name: "Approve", exact: true }).click();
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
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={child} />);
    try {
      const origin = page.getByRole("button", { name: /Delegated from/ });
      await expect
        .element(origin)
        .toMatchTextContent(
          /Delegated from\s*Coordinator\s*·\s*Managed by\s*Reviewer\s*· result returns when you finish/,
        );
      await origin.click();
      await expect
        .element(page.getByRole("link", { name: "Open Coordinator ↗" }))
        .toHaveAttribute("href", "/delegation-dock-env/coordinator");
      await expect.element(page.getByText(/1 sibling thread/)).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("names no temporary chat while sharing: not the parent, a sibling, nor a child", async () => {
    const child = ThreadId.make("child");
    const temporary = {
      rule: { afterMinutes: 60, onClose: false, onSettle: false },
      since: "2026-10-01T00:00:00.000Z",
    };
    const lineage = delegatedFrom(COORDINATOR);
    seed([
      shell("coordinator", "Gift ideas", { temporary }),
      shell("child", "Clarify size metrics", { lineage }),
      shell("sibling", "Count lines", { lineage }),
      shell("secret-sibling", "Secret sibling", { lineage, temporary }),
      shell("secret-child", "Secret child", { lineage: delegatedFrom(child), temporary }),
    ]);
    seedQueue([proposal("create", { completionReturns: [completionReturn("child", "waiting")] })]);
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={child} />);
    try {
      await expect.element(page.getByText("1 delegated")).toBeVisible();
      await page.getByRole("button", { name: /Delegated from/ }).click();
      await expect.element(page.getByRole("link", { name: "Open Gift ideas ↗" })).toBeVisible();
      await expect.element(page.getByText(/2 sibling threads/)).toBeVisible();

      setSharingMode(true);
      await expect.element(page.getByRole("link", { name: "Open Private thread ↗" })).toBeVisible();
      await expect.element(page.getByText(/1 sibling thread/)).toBeVisible();
      expect(document.body.textContent).not.toMatch(/Gift ideas|Secret|1 delegated/);
    } finally {
      setSharingMode(false);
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
    const mounted = await render(<DelegationDock environmentId={ENV} threadId={COORDINATOR} />);
    try {
      await expect.element(page.getByRole("button", { name: /2 delegated/ })).toBeVisible();
      expect(document.body.textContent).not.toMatch(/Managed by|Delegated from/);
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
    // The dock lives inside the composer's form: answering must never submit it.
    const composerSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const mounted = await render(
      <form onSubmit={composerSubmit}>
        <DelegationDock environmentId={ENV} threadId={COORDINATOR} />
      </form>,
    );
    try {
      expect(document.querySelectorAll("form form")).toHaveLength(0);
      await page.getByRole("button", { name: /2 delegated/ }).click();
      const firstRow = page.getByRole("button", { name: /First worker/ });
      await firstRow.click();
      await expect
        .element(page.getByText("Walking 214 import edges across apps/ and packages/."))
        .toBeVisible();
      await firstRow.click();
      await expect.element(page.getByTestId("delegation-dock-peek")).not.toBeInTheDocument();

      await page.getByRole("button", { name: /Later worker/ }).click();
      await expect.element(page.getByText("Should size include generated files?")).toBeVisible();
      await page.getByRole("button", { name: "Source only" }).click();
      expect(document.querySelectorAll("form form")).toHaveLength(0);
      await page.getByRole("textbox", { name: /^Answer:/ }).click();
      await userEvent.keyboard("{Enter}");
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
