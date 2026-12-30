import "../../index.css";

import type { ForkOriginTimelineEntry } from "@ryco/client-runtime/state/session";
import { interThreadMessageOf } from "@ryco/client-runtime/state/threads/interThreadMessage";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@ryco/contracts";
import { agentSentMessageId } from "@ryco/shared/interThreadMessage";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import { revealThreadWhileSharing, setSharingMode } from "../../sharingMode";
import { syncServerShellSnapshot, useStore } from "../../store";
import { paneKey } from "../../chatPanes.logic";
import { PaneStatusTitle } from "./ChatPaneChrome";
import { ForkOriginMarkerRow } from "./ForkOriginMarkerRow";
import { InterThreadMessageRow } from "./InterThreadMessageRow";
import { ThreadMentionChip } from "./ThreadMentionChip";

// Where an ordinary chat names another one: what each place says of a temporary chat while the
// screen is shared (docs/sharing-mode.md).

const ENV = EnvironmentId.make("sharing-names");
const PROJECT = ProjectId.make("project");
const OPEN = ThreadId.make("open");
const SECRET = ThreadId.make("secret");
const NOW = "2026-10-01T00:00:00.000Z";

const shell = (
  id: ThreadId,
  title: string,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell => ({
  id,
  projectId: PROJECT,
  title,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  goal: null,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  session: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  ...overrides,
});

beforeEach(() => {
  const temporary = { rule: { afterMinutes: 60, onClose: false, onSettle: false }, since: NOW };
  useStore.setState(
    syncServerShellSnapshot(
      { activeEnvironmentId: ENV, environmentStateById: {} },
      {
        snapshotSequence: 1,
        projects: [],
        threads: [shell(OPEN, "Release prep"), shell(SECRET, "Gift ideas", { temporary })],
        updatedAt: NOW,
      },
      ENV,
    ),
  );
});
afterEach(async () => {
  await cleanup();
  setSharingMode(false);
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
});

const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
const show = (children: ReactNode) =>
  render(<RouterContextProvider router={router}>{children}</RouterContextProvider>);
const html = () => document.body.innerHTML;

it("replaces the name in a mention", async () => {
  await show(<ThreadMentionChip environmentId={ENV} threadId={SECRET} linked />);
  await expect.element(page.getByRole("link", { name: "Open thread Gift ideas" })).toBeVisible();
  setSharingMode(true);
  await expect
    .element(page.getByRole("link", { name: "Open thread Private thread" }))
    .toBeVisible();
  expect(html()).not.toContain("Gift ideas");
});

it("replaces the sender's name on another chat's message", async () => {
  const id = agentSentMessageId({ operationSlug: "op", senderThreadId: SECRET });
  const message = { id, text: "Done.", createdAt: NOW };
  await show(
    <InterThreadMessageRow
      message={message}
      inter={interThreadMessageOf({ ...message, role: "user" })!}
      environmentId={ENV}
      threadId={OPEN}
    />,
  );
  await expect.element(page.getByRole("link", { name: "Open Gift ideas" })).toBeVisible();
  setSharingMode(true);
  await expect.element(page.getByRole("link", { name: "Open Private thread" })).toBeVisible();
  expect(html()).not.toContain("Gift ideas");
});

it("neither names nor links a fork's source", async () => {
  const marker: ForkOriginTimelineEntry = {
    id: "fork",
    activityId: "fork",
    createdAt: NOW,
    sourceThreadId: SECRET,
    sourceMessageId: MessageId.make("reply"),
    sourceTurnId: TurnId.make("turn"),
    sourceTitle: "Gift ideas, as it was called",
    inheritedMessageCount: 2,
    providerContext: "native",
    checkout: { kind: "current-checkout", worktreePath: null, branch: null },
    notices: [],
  };
  await show(<ForkOriginMarkerRow marker={marker} environmentId={ENV} />);
  await expect.element(page.getByRole("button", { name: /^Open “Gift ideas/ })).toBeVisible();
  setSharingMode(true);
  await expect
    .element(page.getByRole("group", { name: "Forked from a private chat" }))
    .toBeVisible();
  expect(document.querySelector("[data-fork-origin-source-link]")).toBeNull();
  expect(html()).not.toContain("Gift ideas");
});

it("covers a split pane's title until the person shows the chat anyway", async () => {
  const ref = { environmentId: ENV, threadId: SECRET };
  await show(<PaneStatusTitle threadRef={ref} focused />);
  await expect.element(page.getByText("Gift ideas")).toBeVisible();
  setSharingMode(true);
  await expect.element(page.getByText("Private thread")).toBeVisible();
  expect(html()).not.toContain("Gift ideas");
  revealThreadWhileSharing(paneKey(ref));
  await expect.element(page.getByText("Gift ideas")).toBeVisible();
});
