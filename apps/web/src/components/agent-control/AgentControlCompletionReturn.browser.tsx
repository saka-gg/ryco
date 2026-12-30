import "../../index.css";
import { AgentControlProposal, EnvironmentId, OrchestrationShellSnapshot } from "@ryco/contracts";
import {
  applyAgentControlStreamEvent,
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  buildAgentControlProposalCardModel,
} from "@ryco/client-runtime/state/agentControl";
import { Schema } from "effect";
import { expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { setSharingMode } from "../../sharingMode";
import { removeEnvironmentState, syncServerShellSnapshot, useStore } from "../../store";
import { AgentControlProposalCard } from "./AgentControlProposalCard";

const access = vi.hoisted(() => ({ connected: true, allowed: true }));
vi.mock("../../rpc/wsConnectionState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../rpc/wsConnectionState")>()),
  useWsConnectionStatusForEnvironment: (id: EnvironmentId) => ({
    phase: id === "node-b" && access.connected ? "connected" : "disconnected",
  }),
}));
vi.mock("../../hostedHub/capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hostedHub/capabilities")>()),
  useHostedRpcCapability: (
    _method: string,
    id: EnvironmentId,
    options?: { requireSnapshot?: boolean },
  ) => ({
    allowed: id === "node-b" && options?.requireSnapshot === true && access.allowed,
  }),
}));

function makeProposal(remote?: EnvironmentId) {
  return Schema.decodeUnknownSync(AgentControlProposal)({
    proposalId: "proposal",
    requestId: "request",
    principal: { kind: "provider-session", threadId: "parent", providerInstanceId: "codex" },
    planVersion: 1,
    plan: {
      kind: "createThreads",
      ...(remote
        ? {
            node: {
              environmentId: remote,
              label: "Node B",
              linkId: "test-link-12345678",
              agentWrites: "ask",
            },
          }
        : {}),
      entries: [
        {
          projectId: "project",
          title: "Fixture task",
          prompt: "Fixture prompt",
          runtimeMode: "approval-required",
          envMode: "local",
          modelSelection: { instanceId: "codex", model: "fixture" },
          returnToOrigin: true,
        },
      ],
    },
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: "Create a delegated task",
    status: "completed",
    createdAt: "2026-09-27T00:00:00.000Z",
    updatedAt: "2026-09-27T00:00:00.000Z",
    expiresAt: "2026-09-28T00:00:00.000Z",
    decidedAt: null,
    result: remote
      ? {
          outcome: "completed",
          completedAt: "2026-09-27T00:00:00.000Z",
          execution: {
            operationId: "operation-123456789",
            commands: [],
            affectedThreadIds: ["child"],
            worktreeIds: [],
          },
        }
      : null,
    completionReturns: [
      {
        childThreadId: "child",
        initialMessageId: "initial",
        parentThreadId: "parent",
        parentTurnId: "origin-turn",
        childTurnId: "child-turn",
        revision: 2,
        status: "uncertain",
        detail: "Check the parent before sending manually; automatic retry could duplicate it.",
        updatedAt: "2026-09-27T00:00:00.000Z",
      },
    ],
  });
}

it("shows separate completion return status and actionable child/origin links without approval actions", async () => {
  const proposal = makeProposal();
  let state = applyAgentControlStreamEvent(EMPTY_AGENT_CONTROL_QUEUE_STATE, {
    version: 1,
    type: "snapshot",
    queue: {
      revision: 0,
      active: [
        {
          ...proposal,
          completionReturns: [
            {
              ...proposal.completionReturns![0]!,
              revision: 1,
              status: "waiting",
              detail: "Waiting for the initial run.",
            },
          ],
        },
      ],
      recent: [],
    },
  });
  const card = () => (
    <AgentControlProposalCard
      model={buildAgentControlProposalCardModel(state.proposalsById[proposal.proposalId]!)}
      environmentId={EnvironmentId.make("fixture-env")}
      isSubmitting={false}
      decisionError={null}
      disabledReason={null}
      onAccept={() => {
        throw new Error("must not approve");
      }}
      onReject={() => {}}
    />
  );
  const screen = await render(card());
  await expect.element(screen.getByText("Completion return · waiting")).toBeVisible();
  state = applyAgentControlStreamEvent(state, {
    version: 1,
    type: "proposal",
    revision: 1,
    proposal,
  });
  await screen.rerender(card());
  await expect.element(screen.getByText("Completion return · uncertain")).toBeVisible();
  await expect.element(screen.getByText(/Check the parent before sending manually/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open child task" }))
    .toHaveAttribute("href", "/fixture-env/child");
  await expect
    .element(screen.getByRole("link", { name: "Open originating chat" }))
    .toHaveAttribute("href", "/fixture-env/parent");
  await expect.element(screen.getByRole("button", { name: "Approve" })).not.toBeInTheDocument();
});

function seedChild(environmentId: EnvironmentId, title: string, extra: object = {}) {
  const at = "2026-09-27T00:00:00.000Z";
  const snapshot = Schema.decodeUnknownSync(OrchestrationShellSnapshot)({
    snapshotSequence: 1,
    projects: [],
    threads: [
      {
        id: "child",
        projectId: "project",
        title,
        modelSelection: { instanceId: "codex", model: "fixture" },
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        latestTurn: null,
        createdAt: at,
        updatedAt: at,
        session: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        ...extra,
      },
    ],
    updatedAt: at,
  });
  useStore.setState((state) => syncServerShellSnapshot(state, snapshot, environmentId));
}

it("resolves a returned child only on its linked node, even when the origin has an identical thread ID", async () => {
  const origin = EnvironmentId.make("node-a");
  const remote = EnvironmentId.make("node-b");
  const previous = useStore.getState();
  const proposal = makeProposal(remote);
  seedChild(origin, "Local namesake");
  const card = () => (
    <AgentControlProposalCard
      model={buildAgentControlProposalCardModel(proposal)}
      environmentId={origin}
      getThreadTitle={(id) => (id === "child" ? "Local namesake" : undefined)}
      isSubmitting={false}
      decisionError={null}
      disabledReason={null}
      onAccept={() => {
        throw new Error("must not approve");
      }}
      onReject={() => {}}
    />
  );
  const screen = await render(card());
  const checkNoLocalFallback = () => {
    expect(document.querySelector('a[href="/node-a/child"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Local namesake");
  };
  const originLink = screen.getByRole("link", { name: "Open originating chat" });
  try {
    await expect.element(screen.getByText("Completion return · uncertain")).toBeVisible();
    await expect.element(originLink).toHaveAttribute("href", "/node-a/parent");
    expect(document.querySelector('a[href="/node-b/child"]')).toBeNull();
    checkNoLocalFallback();

    access.connected = false;
    seedChild(remote, "Remote worker");
    await screen.rerender(card());
    expect(document.querySelector('a[href="/node-b/child"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Remote worker");
    checkNoLocalFallback();

    access.connected = true;
    access.allowed = false;
    await screen.rerender(card());
    expect(document.querySelector('a[href="/node-b/child"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Remote worker");

    access.allowed = true;
    await screen.rerender(card());
    await expect
      .poll(() => document.querySelectorAll('a[href="/node-b/child"]').length)
      .toBeGreaterThan(0);
    expect(document.body.textContent).toContain("Remote worker");
    checkNoLocalFallback();

    // A temporary child is not named while the screen is shared.
    seedChild(remote, "Remote worker", {
      temporary: {
        rule: { afterMinutes: 60, onClose: false, onSettle: false },
        since: "2026-09-27T00:00:00.000Z",
      },
    });
    setSharingMode(true);
    await expect.element(screen.getByText("Open Private thread on Node B").first()).toBeVisible();
    expect(document.body.textContent).not.toContain("Remote worker");
    setSharingMode(false);
    await expect.element(screen.getByText("Open Remote worker on Node B").first()).toBeVisible();
    await expect.element(originLink).toHaveAttribute("href", "/node-a/parent");

    useStore.setState((state) => removeEnvironmentState(state, remote));
    await expect.poll(() => document.querySelectorAll('a[href="/node-b/child"]').length).toBe(0);
    expect(document.body.textContent).not.toContain("Remote worker");
    checkNoLocalFallback();
    await expect.element(originLink).toHaveAttribute("href", "/node-a/parent");
    await expect.element(screen.getByText("Completion return · uncertain")).toBeVisible();
  } finally {
    setSharingMode(false);
    access.connected = true;
    access.allowed = true;
    await screen.unmount();
    useStore.setState(previous, true);
  }
});
