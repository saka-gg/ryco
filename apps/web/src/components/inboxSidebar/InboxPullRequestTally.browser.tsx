import "../../index.css";
import { EnvironmentId, ProjectId, ThreadId, WorktreeId } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { buildPullRequestLocation } from "../../pullRequestsRoute";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { InboxSidebar, type InboxSidebarProps } from "./InboxSidebar";

const harness = vi.hoisted(() => ({
  openExternal: vi.fn((_url: string, _failureTitle: string) => undefined),
  navigate: vi.fn((_options: unknown) => Promise.resolve()),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => harness.navigate,
}));
vi.mock("../../lib/openExternalLink", () => ({
  openExternalLink: (url: string, failureTitle: string) => harness.openExternal(url, failureTitle),
}));

const environmentId = EnvironmentId.make("tally-machine");
const projectId = ProjectId.make("tally-project");
const worktreeId = WorktreeId.make("tally-worktree");
const LINKED_AT = "2026-09-01T00:00:00.000Z";
const link = (number: number, state: "open" | "merged") => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/ryco/pull/${number}`,
  state,
  isDraft: false,
  terminalAt: state === "open" ? null : LINKED_AT,
  headRefName: null,
  baseRefName: null,
  source: "manual" as const,
  linkedAt: LINKED_AT,
  dismissedAt: null,
});
type Link = ReturnType<typeof link>;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  harness.openExternal.mockClear();
  harness.navigate.mockClear();
});

async function mount(pullRequests: Link[]) {
  await page.viewport(1280, 800);
  const onOpenThread = vi.fn();
  const props: InboxSidebarProps = {
    projects: [
      {
        id: projectId,
        environmentId,
        name: "Repo",
        cwd: "/repo/root",
        defaultModelSelection: null,
        scripts: [],
      },
    ],
    worktrees: [
      {
        id: worktreeId,
        environmentId,
        projectId,
        branch: "feature",
        worktreePath: "/repo/worktrees/feature",
        origin: "branch",
        prNumber: pullRequests[0]!.number,
        prState: pullRequests[0]!.state,
        prIsDraft: false,
        pullRequests,
        issueNumber: null,
        prTitle: null,
        issueTitle: null,
        issueState: null,
        workItemProvider: null,
        workItemKey: null,
        workItemTitle: null,
        workItemState: null,
        workItemStateName: null,
        workItemUrl: null,
        createdAt: LINKED_AT,
        updatedAt: LINKED_AT,
        manualPosition: 0,
        archivedAt: null,
      },
    ],
    threads: [
      {
        id: ThreadId.make("tally-thread"),
        environmentId,
        projectId,
        worktreeId,
        title: "Many PRs",
        interactionMode: "default",
        session: null,
        createdAt: LINKED_AT,
        archivedAt: null,
        latestTurn: null,
        branch: "feature",
        worktreePath: "/repo/worktrees/feature",
        // After the merges: a thread whose work all merged settles by itself.
        latestUserMessageAt: "2026-09-02T00:00:00.000Z",
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
      },
    ],
    environments: [
      {
        environmentId,
        label: "Machine",
        connectionState: "connected",
        stale: false,
        role: "viewer",
        trust: "verified",
        deliveryUnknown: false,
        threadSettlementSupported: true,
        mutationReady: false,
        shellCurrent: true,
      },
    ],
    deliveryUnknownThreadKeys: new Set(),
    localQueuedThreadKeys: new Set(),
    activeThreadKey: null,
    autoSettleAfterDays: null,
    pinnedThreadKeys: new Set(),
    onOpenThread,
  };
  const host = document.createElement("div");
  host.style.width = "284px";
  document.body.append(host);
  const mounted = await render(
    <AppAtomRegistryProvider>
      <InboxSidebar {...props} />
    </AppAtomRegistryProvider>,
    { container: host },
  );
  cleanup = async () => {
    await mounted.unmount();
    host.remove();
    await page.elementLocator(document.body).hover({ position: { x: 1200, y: 700 } });
  };
  return { host, onOpenThread };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const list = () => document.querySelector<HTMLElement>('[data-testid="inbox-pr-list"]');
const card = () => document.querySelector('[data-testid="inbox-preview"]');
const MIXED = [
  link(5, "open"),
  link(4, "open"),
  link(3, "merged"),
  link(2, "merged"),
  link(1, "merged"),
];

it("keeps the number of a single pull request", async () => {
  await mount([link(5, "merged")]);
  await expect.element(page.getByLabelText("PR #5 · Merged", { exact: true })).toBeVisible();
  expect(document.querySelector('[data-testid="inbox-pr-tally"]')).toBeNull();
});

it("shows one count when all are merged", async () => {
  await mount([link(3, "merged"), link(2, "merged")]);
  const tally = page.getByLabelText("2 PRs: 2 merged", { exact: true });
  await expect.element(tally).toBeVisible();
  expect(tally.element().textContent).toBe("2");
  expect(tally.element().innerHTML).toContain("text-violet-");
});

it("counts each status and lists them on hover, the hovered one standing out", async () => {
  const { host, onOpenThread } = await mount(MIXED);
  const tally = page.getByLabelText("5 PRs: 2 open, 3 merged", { exact: true });
  await expect.element(tally).toBeVisible();
  const row = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row"]')!;
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  await userEvent.hover(tally.element().children[1]!);
  await vi.waitFor(() => expect(list()?.querySelectorAll("a")).toHaveLength(5));
  expect(card()).toBeNull();
  expect([...list()!.querySelectorAll("a")].map((a) => a.textContent)).toEqual(
    [5, 4, 3, 2, 1].map((n) => `#${n}Change ${n}`),
  );
  expect([...list()!.querySelectorAll("a")].map((a) => a.classList.contains("opacity-40"))).toEqual(
    [true, true, false, false, false],
  );
  // The pointer reaches the list, which then shows every status alike.
  await userEvent.hover(list()!.querySelectorAll("a")[2]!);
  await pause(500);
  expect(list()?.querySelector(".opacity-40")).toBeNull();
  await userEvent.click(list()!.querySelectorAll("a")[2]!);
  expect(harness.navigate).toHaveBeenCalledWith(
    buildPullRequestLocation({ environmentId, projectId, number: 3 }),
  );
  await vi.waitFor(() => expect(list()).toBeNull());
  expect(onOpenThread).not.toHaveBeenCalled();
});

it("trades the open row card for the list only when the pointer rests on the counts", async () => {
  await mount(MIXED);
  const tally = page.getByTestId("inbox-pr-tally");
  await page.getByTestId("inbox-thread-row").hover({ position: { x: 60, y: 12 } });
  await vi.waitFor(() => expect(card()).not.toBeNull());
  // Crossing keeps the card.
  await tally.hover();
  await page.getByTestId("inbox-thread-row").hover({ position: { x: 60, y: 12 } });
  await pause(450);
  expect(card()).not.toBeNull();
  expect(list()).toBeNull();
  // Resting opens the list, and it stays usable.
  await tally.hover();
  await vi.waitFor(() => expect(list()).not.toBeNull());
  await vi.waitFor(() => expect(card()).toBeNull());
  await userEvent.hover(list()!.querySelectorAll("a")[0]!);
  await pause(500);
  expect(list()).not.toBeNull();
  // Leaving it closes it.
  await page.elementLocator(document.body).hover({ position: { x: 1200, y: 700 } });
  await vi.waitFor(() => expect(list()).toBeNull());
});

it("opens the list on click instead of the thread; ⌘-click opens the host", async () => {
  const { onOpenThread } = await mount(MIXED);
  await page.getByTestId("inbox-pr-tally").click();
  await vi.waitFor(() => expect(list()).not.toBeNull());
  expect(onOpenThread).not.toHaveBeenCalled();
  await page
    .getByLabelText("PR #5 · Open · Change 5", { exact: true })
    .click({ modifiers: ["Meta"] });
  expect(harness.openExternal).toHaveBeenCalledWith(
    "https://github.com/acme/ryco/pull/5",
    "Unable to open pull request link",
  );
  expect(harness.navigate).not.toHaveBeenCalled();
});
