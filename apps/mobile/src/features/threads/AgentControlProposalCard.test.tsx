import type { ReactElement } from "react";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import {
  AgentControlActionPlan,
  AgentControlCompletionReturn,
  AgentControlProposalId,
  AgentControlRequestId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type AgentControlProposalView,
} from "@ryco/contracts";
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (value: unknown) => [value, vi.fn()],
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View" }));
const receiptState = vi.hoisted(() => ({
  navigate: vi.fn(),
  apis: new Set<string>(),
  rows: {} as Record<
    string,
    {
      bootstrapComplete: boolean;
      hydratedFromCacheAt: string | null;
      sidebarThreadSummaryById: Record<string, { title: string }>;
    }
  >,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: receiptState.navigate }),
}));
vi.mock("zustand/react/shallow", () => ({ useShallow: (selector: unknown) => selector }));
vi.mock("../../connection/useEnvironmentApi", () => ({
  useEnvironmentApi: (node: string | null) =>
    node && receiptState.apis.has(node) ? {} : undefined,
}));
vi.mock("../../state/threadsRuntime", async () => {
  const { selectEnvironmentShellLive, selectSidebarThreadSummaryByRef } =
    await import("@ryco/client-runtime/state/threads");
  return {
    selectEnvironmentShellLive,
    selectSidebarThreadSummaryByRef,
    useStore: (select: (state: unknown) => unknown) =>
      select({ environmentStateById: receiptState.rows }),
  };
});
vi.mock("../../components/AppText", () => ({ AppText: "Text" }));
vi.mock("../../connection/environmentApi", () => ({ ensureEnvironmentApi: vi.fn(() => ({})) }));
vi.mock("@ryco/mobile-core/features/thread/model/agentControlActions", () => ({
  acceptAgentControlProposal: vi.fn(async () => {}),
  rejectAgentControlProposal: vi.fn(async () => {}),
}));
const copyExecution = vi.hoisted(() => ({
  canExecute: false,
  approve: vi.fn(async () => {}),
}));
vi.mock("../projectCopy/AgentControlCopyApproval", async () => {
  const { agentControlCardDecisions } = await import("@ryco/client-runtime/state/agentControl");
  return {
    AgentControlCopyPreview: "AgentControlCopyPreview",
    useAgentControlCopyApproval: (input: {
      readonly model: Parameters<typeof agentControlCardDecisions>[0] & {
        readonly requiresClientExecutor: boolean;
      };
    }) => ({
      decisions: agentControlCardDecisions(input.model, () => copyExecution.canExecute),
      approve: input.model.requiresClientExecutor ? copyExecution.approve : null,
      executor: {},
    }),
  };
});
import { AgentControlProposalCard } from "./AgentControlProposalCard";
import { acceptAgentControlProposal } from "@ryco/mobile-core/features/thread/model/agentControlActions";

function elements(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  const children = element.props.children;
  return [element, ...(Array.isArray(children) ? children : [children]).flatMap(elements)];
}
const texts = (tree: ReactElement<Record<string, unknown>>[]) =>
  tree.flatMap((entry) => {
    const children = entry.props.children;
    return typeof children === "string" ? [children] : [];
  });

function proposal(plan: AgentControlProposalView["plan"]): AgentControlProposalView {
  return {
    proposalId: AgentControlProposalId.make("proposal-1"),
    requestId: AgentControlRequestId.make("request-1"),
    principal: {
      kind: "provider-session",
      threadId: ThreadId.make("thread-1"),
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    planVersion: 1,
    plan,
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: null,
    status: "pending-user-approval",
    createdAt: "2026-10-22T00:00:00.000Z",
    updatedAt: "2026-10-22T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    decidedAt: null,
    result: null,
  };
}
const render = (plan: AgentControlProposalView["plan"]) =>
  elements(
    AgentControlProposalCard({
      environmentId: EnvironmentId.make("env"),
      proposal: proposal(plan),
    }),
  );

it("native cards offer only Reject for a request this build cannot read", () => {
  const tree = render({ kind: "unsupported", originalKind: "mirrorRepository" });
  const labels = texts(tree);
  expect(labels).toContain("Update Ryco to review this request.");
  expect(labels).toContain("Reject");
  expect(labels).not.toContain("Approve");
});

const COPY_PLAN = {
  kind: "copyProjectToNode",
  source: { kind: "repository", remoteUrl: "https://github.com/example/ryco", title: "ryco" },
  target: { environmentId: "env-mac-mini", label: "Mac mini" },
  destination: { kind: "default" },
  bringCommits: false,
  bringChanges: false,
  copySettings: false,
  setup: null,
  followUpThread: null,
};

it("native cards say where to approve a copy whose target this phone can't reach", () => {
  copyExecution.canExecute = false;
  const tree = render(Schema.decodeUnknownSync(AgentControlActionPlan)(COPY_PLAN));
  const labels = texts(tree);
  expect(labels).toContain("Approve in Ryco on a computer connected to Mac mini");
  expect(labels).toContain("Reject");
  expect(labels).not.toContain("Approve");
  expect(acceptAgentControlProposal).not.toHaveBeenCalled();
});

it("native cards approve a copy here when this phone reaches its target", async () => {
  copyExecution.canExecute = true;
  const tree = render(Schema.decodeUnknownSync(AgentControlActionPlan)(COPY_PLAN));
  const labels = texts(tree);
  expect(labels).toContain("Approve");
  expect(tree.some((entry) => entry.type === "AgentControlCopyPreview")).toBe(true);
  const approve = tree.find(
    (entry) =>
      entry.type === "Pressable" &&
      elements(entry.props.children).some((child) => child.props.children === "Approve"),
  );
  await (approve?.props.onPress as () => Promise<void>)();
  await vi.waitFor(() => expect(copyExecution.approve).toHaveBeenCalledTimes(1));
  expect(acceptAgentControlProposal).not.toHaveBeenCalled();
});

it("native cards keep Approve for plans this app can decide", () => {
  const labels = texts(render({ kind: "interruptThread", threadId: ThreadId.make("thread-2") }));
  expect(labels).toContain("Approve");
  expect(labels).toContain("Reject");
});

const RECEIPT = Schema.decodeUnknownSync(AgentControlCompletionReturn)({
  childThreadId: "child",
  initialMessageId: "first",
  parentThreadId: "parent",
  parentTurnId: "start",
  childTurnId: "work",
  status: "delivered",
  detail: "Fixture result",
  updatedAt: "2026-10-22T00:00:00.000Z",
});
const delegated = (remote: boolean) =>
  Schema.decodeUnknownSync(AgentControlActionPlan)({
    kind: "createThreads",
    ...(remote
      ? {
          node: {
            environmentId: "remote",
            label: "Laptop",
            linkId: "fixture-link-123456",
            agentWrites: "ask",
          },
        }
      : {}),
    entries: [
      {
        returnToOrigin: true,
        projectId: "project",
        title: "Test",
        prompt: "Fixture",
        modelSelection: { instanceId: "codex", model: "fixture" },
        runtimeMode: "approval-required",
        envMode: "local",
      },
    ],
  });
function receiptLinks(
  plan: AgentControlProposalView["plan"],
  onOpenThread?: NonNullable<Parameters<typeof AgentControlProposalCard>[0]["onOpenThread"]>,
) {
  const tree = elements(
    AgentControlProposalCard({
      environmentId: EnvironmentId.make("origin"),
      proposal: { ...proposal(plan), status: "completed", completionReturns: [RECEIPT] },
      ...(onOpenThread ? { onOpenThread } : {}),
    }),
  );
  expect(texts(tree)).toContain("Fixture result");
  return tree
    .filter((el) => el.type === "Pressable" && el.props.accessibilityRole === "link")
    .map((el) => ({
      label: texts(elements(el.props.children)).join(""),
      press: el.props.onPress as () => void,
    }));
}
const row = (title: string) => ({
  bootstrapComplete: true,
  hydratedFromCacheAt: null,
  sidebarThreadSummaryById: { child: { title } },
});

it("opens a local child and parent on the originating node", () => {
  const links = receiptLinks(delegated(false));
  expect(links.map((link) => link.label)).toEqual(["Open child task", "Open originating chat"]);
  for (const link of links) link.press();
  expect(receiptState.navigate.mock.calls.slice(-2)).toEqual([
    ["Thread", { environmentId: "origin", threadId: "child" }],
    ["Thread", { environmentId: "origin", threadId: "parent" }],
  ]);
});

it("opens the child on the linked machine even if a local chat shares its id; parent stays local", () => {
  receiptState.apis.add("remote");
  receiptState.rows = { origin: row("Local collision"), remote: row("Actual child") };
  const open = vi.fn();
  const links = receiptLinks(delegated(true), open);
  expect(links.map((link) => link.label)).toEqual([
    "Open child task on Laptop",
    "Open originating chat",
  ]);
  for (const link of links) link.press();
  expect(open.mock.calls).toEqual([
    [{ environmentId: "remote", threadId: "child" }],
    [{ environmentId: "origin", threadId: "parent" }],
  ]);
});

it("keeps the receipt and parent but not a remote link for a missing child, cached shell or disconnected node", () => {
  receiptState.apis.add("remote");
  receiptState.rows = {
    origin: row("Not the child"),
    remote: { ...row(""), sidebarThreadSummaryById: {} },
  };
  const check = () =>
    expect(receiptLinks(delegated(true)).map((link) => link.label)).toEqual([
      "Open originating chat",
    ]);
  check();
  receiptState.rows.remote = {
    ...row("Cached child"),
    hydratedFromCacheAt: "2026-10-22T01:00:00.000Z",
  };
  check();
  receiptState.apis.delete("remote");
  receiptState.rows.remote = row("Previous client");
  check();
});

it("does not make up a child link for a receipt from an unsupported plan", () => {
  expect(
    receiptLinks({ kind: "unsupported", originalKind: "future" }).map((link) => link.label),
  ).toEqual(["Open originating chat"]);
});
