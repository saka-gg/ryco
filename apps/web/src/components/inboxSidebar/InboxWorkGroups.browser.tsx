import "../../index.css";

import {
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
} from "@ryco/contracts";
import { selectSidebarThreadsAcrossEnvironments } from "@ryco/client-runtime/state/threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import { parkPointer } from "../../../test/browserPointer";
import { fakeEnvironmentApi } from "../../../test/fakeEnvironmentApi";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { selectProjectsAcrossEnvironments, syncServerShellSnapshot, useStore } from "../../store";
import { useUiStateStore } from "../../uiStateStore";
import { WorkGroupRenameDialog } from "../WorkGroupRenameDialog";
import { InboxSidebar } from "./InboxSidebar";
import type { InboxSidebarEnvironment } from "./inboxSidebarModel";

const LAPTOP = EnvironmentId.make("group-laptop");
const STUDIO = EnvironmentId.make("group-studio");
const PROJECT_ID = ProjectId.make("group-project");
const root = ThreadId.make("root");
const dispatchCommand = vi.fn().mockResolvedValue({ sequence: 1 });

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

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
    branch: "main",
    worktreePath: null,
    latestTurn: null,
    goal: null,
    createdAt: minutesAgo(50),
    updatedAt: minutesAgo(5),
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

function seed(environmentId: EnvironmentId, threads: ReadonlyArray<OrchestrationThreadShell>) {
  useStore.setState((state) =>
    syncServerShellSnapshot(
      state,
      {
        snapshotSequence: 1,
        projects: [
          {
            id: PROJECT_ID,
            title: environmentId === LAPTOP ? "ryco" : "website",
            workspaceRoot: "/repo",
            projectMetadataDir: ".ryco",
            defaultModelSelection: null,
            customAvatarContentHash: null,
            preferredRemoteName: null,
            scripts: [],
            createdAt: minutesAgo(90),
            updatedAt: minutesAgo(90),
          },
        ],
        threads,
        updatedAt: minutesAgo(1),
      },
      environmentId,
    ),
  );
}

/** Gives the thread's loaded detail a pending request. */
function ask(environmentId: EnvironmentId, threadId: ThreadId, activity: "command" | "question") {
  const id = EventId.make(`${threadId}-${activity}`);
  const entry: OrchestrationThreadActivity = {
    id,
    tone: activity === "command" ? "approval" : "info",
    kind: activity === "command" ? "approval.requested" : "user-input.requested",
    summary: "Request",
    payload:
      activity === "command"
        ? { requestId: id, requestKind: "command", detail: "bun run db:migrate --env staging" }
        : {
            requestId: id,
            questions: [
              {
                id: "scope",
                header: "Scope",
                question: "Which region should the relay start in?",
                options: [
                  { label: "Frankfurt", description: "Closest" },
                  { label: "Virginia", description: "Cheapest" },
                ],
              },
            ],
          },
    turnId: null,
    createdAt: minutesAgo(1),
  };
  useStore.setState((state) => {
    const environment = state.environmentStateById[environmentId]!;
    return {
      environmentStateById: {
        ...state.environmentStateById,
        [environmentId]: {
          ...environment,
          activityIdsByThreadId: { ...environment.activityIdsByThreadId, [threadId]: [id] },
          activityByThreadId: {
            ...environment.activityByThreadId,
            [threadId]: { [id]: entry },
          },
        },
      },
    };
  });
}

const environment = (environmentId: EnvironmentId, label: string): InboxSidebarEnvironment => ({
  environmentId,
  label,
  connectionState: "connected",
  stale: false,
  role: "owner",
  trust: "not-required",
  deliveryUnknown: false,
  threadSettlementSupported: true,
  mutationReady: true,
  shellCurrent: true,
});
const ENVIRONMENTS = [environment(LAPTOP, "Laptop"), environment(STUDIO, "Studio")];
const NONE: ReadonlySet<string> = new Set();

function Inbox(props: { readonly onOpenThread: () => void }) {
  const threads = useStore(selectSidebarThreadsAcrossEnvironments);
  const projects = useStore(selectProjectsAcrossEnvironments);
  return (
    <div className="h-[760px] w-[300px] bg-sidebar text-sidebar-foreground">
      <InboxSidebar
        projects={projects}
        worktrees={[]}
        threads={threads}
        environments={ENVIRONMENTS}
        deliveryUnknownThreadKeys={NONE}
        localQueuedThreadKeys={NONE}
        activeThreadKey={null}
        autoSettleAfterDays={null}
        pinnedThreadKeys={NONE}
        primaryEnvironmentId={LAPTOP}
        onOpenThread={props.onOpenThread}
      />
    </div>
  );
}

const startedByRoot = {
  startedBy: { environmentId: LAPTOP, threadId: root, nodeLabel: "Laptop" },
};
const delegated = {
  lineage: { parentThreadId: root, rootThreadId: root, relationship: "delegated" },
};
const working = { backgroundLiveness: "working" as const };
const ended = {
  latestTurn: {
    turnId: TurnId.make("turn-1"),
    state: "completed" as const,
    requestedAt: minutesAgo(40),
    startedAt: minutesAgo(40),
    completedAt: minutesAgo(12),
    assistantMessageId: null,
  },
};

describe("Inbox work groups across machines", () => {
  let onOpenThread = vi.fn();
  beforeEach(async () => {
    await page.viewport(900, 800);
    onOpenThread = vi.fn();
    dispatchCommand.mockClear();
    useStore.setState({ activeEnvironmentId: LAPTOP, environmentStateById: {} });
    for (const environmentId of [LAPTOP, STUDIO]) {
      __setEnvironmentApiOverrideForTests(
        environmentId,
        fakeEnvironmentApi({ orchestration: { dispatchCommand } }),
      );
    }
    seed(LAPTOP, [
      shell("root", "Coordinate the relay rollout", {
        ...working,
        workGroup: { title: "Roll out the new relay" },
      }),
      shell("schema", "Add the relay table", { ...delegated, ...ended, createdAt: minutesAgo(48) }),
      shell("notes", "Write the release notes", ended),
      shell("typo", "Fix a typo in the docs", { ...working, createdAt: minutesAgo(3) }),
    ]);
    seed(STUDIO, [
      shell("migrate", "Migrate staging", {
        workGroup: startedByRoot,
        hasPendingApprovals: true,
        createdAt: minutesAgo(30),
      }),
      shell("deploy", "Deploy the relay", {
        workGroup: { ...startedByRoot, peers: [{ threadId: ThreadId.make("migrate") }] },
        hasPendingUserInput: true,
        createdAt: minutesAgo(20),
      }),
    ]);
    ask(STUDIO, ThreadId.make("migrate"), "command");
    ask(STUDIO, ThreadId.make("deploy"), "question");
  });
  afterEach(async () => {
    await parkPointer(890, 790);
    __resetEnvironmentApiOverridesForTests();
    useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
    useUiStateStore.setState({ threadLastVisitedAtById: {} });
    document.body.innerHTML = "";
  });

  const rowTitles = (scope: ParentNode) =>
    [...scope.querySelectorAll('[data-testid="inbox-thread-row"] .inbox-row-title')].map((row) =>
      row.textContent?.trim(),
    );
  const card = (title: string) =>
    page.getByTestId("inbox-needs-you-card").filter({ hasText: title });

  it("lists threads of both machines under one generated title", async () => {
    const mounted = await render(<Inbox onOpenThread={onOpenThread} />);
    try {
      const header = page.getByTestId("inbox-work-group-header");
      await expect
        .element(header)
        .toHaveAccessibleName("Roll out the new relay, Needs input, 1 of 4 finished");
      await expect.element(header).toMatchTextContent(/1 \/ 4/);
      await expect.element(header).toMatchTextContent(/2 projects · 2 machines/);
      expect(rowTitles(page.getByTestId("inbox-work-group").element())).toEqual([
        "Coordinate the relay rollout",
        "Add the relay table",
        "Migrate staging",
        "Deploy the relay",
      ]);
      expect(page.getByLabelText("Exchanges messages").all()).toHaveLength(2);

      await page.getByText("Deploy the relay", { exact: true }).last().hover();
      const origin = page.getByTestId("inbox-preview-origin");
      await expect
        .element(origin)
        .toMatchTextContent(/Started by\s*Coordinate the relay rollout on Laptop/);
      await expect.element(origin).toMatchTextContent(/Messages\s*Migrate staging/);

      await header.hover();
      const preview = page.getByTestId("inbox-group-preview");
      await expect.element(preview).toMatchTextContent(/1 needs approval · 1 needs your answer/);
      await expect.element(preview).toMatchTextContent(/Studio\s*2 threads/);
    } finally {
      await mounted.unmount();
    }
  });

  it("allows a command on the other machine from the sidebar", async () => {
    const mounted = await render(<Inbox onOpenThread={onOpenThread} />);
    try {
      await expect
        .element(card("Migrate staging"))
        .toMatchTextContent(/bun run db:migrate --env staging/);
      await card("Migrate staging").getByRole("button", { name: "Allow" }).click();
      await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledOnce());
      expect(dispatchCommand.mock.calls[0]![0]).toMatchObject({
        type: "thread.approval.respond",
        threadId: "migrate",
        requestId: "migrate-command",
        decision: "accept",
      });
      expect(onOpenThread).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it("clears every title of the user's when a group returns to its generated one", async () => {
    const onClose = vi.fn();
    const other = { environmentId: STUDIO, threadId: ThreadId.make("other") };
    const screen = await render(
      <WorkGroupRenameDialog
        group={{
          target: { environmentId: LAPTOP, threadId: root },
          titled: [{ environmentId: LAPTOP, threadId: root }, other],
          currentTitle: "Mine",
        }}
        onClose={onClose}
      />,
    );
    try {
      await page.getByRole("button", { name: "Use generated title" }).click();
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      expect(dispatchCommand.mock.calls.map(([command]) => command)).toMatchObject([
        { type: "thread.work-group.rename", threadId: root, title: null },
        { type: "thread.work-group.rename", threadId: other.threadId, title: null },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it("drops the second click of a double click", async () => {
    const mounted = await render(<Inbox onOpenThread={onOpenThread} />);
    try {
      await card("Migrate staging").getByRole("button", { name: "Decline" }).dblClick();
      await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalled());
      expect(dispatchCommand).toHaveBeenCalledOnce();
      expect(dispatchCommand.mock.calls[0]![0]).toMatchObject({ decision: "decline" });
    } finally {
      await mounted.unmount();
    }
  });

  it("opens the thread for a question that needs an answer", async () => {
    const mounted = await render(<Inbox onOpenThread={onOpenThread} />);
    try {
      await expect
        .element(card("Deploy the relay"))
        .toMatchTextContent(/Which region should the relay start in\?/);
      await card("Deploy the relay")
        .getByRole("button", { name: /^Answer/ })
        .click();
      expect(onOpenThread).toHaveBeenCalledExactlyOnceWith({
        environmentId: STUDIO,
        threadId: "deploy",
      });
    } finally {
      await mounted.unmount();
    }
  });

  it("shows three questions and folds the rest", async () => {
    seed(LAPTOP, [
      ...["a", "b", "c"].map((id) =>
        shell(id, `Plan ${id}`, {
          interactionMode: "plan",
          hasActionableProposedPlan: true,
          ...ended,
        }),
      ),
    ]);
    const mounted = await render(<Inbox onOpenThread={onOpenThread} />);
    try {
      const cards = page.getByTestId("inbox-needs-you-card");
      await expect.element(cards.first()).toBeVisible();
      expect(cards.all()).toHaveLength(3);
      await page.getByRole("button", { name: "2 more" }).click();
      expect(cards.all()).toHaveLength(5);
    } finally {
      await mounted.unmount();
    }
  });
});
