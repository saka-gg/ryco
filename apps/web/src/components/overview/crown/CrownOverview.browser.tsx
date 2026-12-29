import "../../../index.css";
// The feature stylesheet loads with its page or dialog chunk in the app.
import "../overview.css";

import {
  EnvironmentId,
  ProjectId,
  WorktreeId,
  type EnvironmentApi,
  type ServerConfig,
} from "@ryco/contracts";
import {
  appAtomRegistry,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
  serverConfigAtom,
} from "@ryco/client-runtime/rpc";
import { useNotesStore } from "@ryco/client-runtime/state/notes";
import { useRef, useState } from "react";
import { WorkspaceMiniPlayerFrame } from "../../../deviceWorkspace/WorkspaceMiniPlayerFrame";
import type { WorkspaceMiniPlayerPosition } from "../../../deviceWorkspace/workspaceMiniPlayerStore";
import { createPortal } from "react-dom";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { PaneFocusContext } from "../../chat/PaneFocus";
import {
  resetPrimaryEnvironmentDescriptorForTests,
  writePrimaryEnvironmentDescriptor,
} from "../../../environments/primary";
import { AppAtomRegistryProvider } from "../../../rpc/atomRegistry";
import { artworkIcon, type ArtworkSample } from "../../projectArtworkTestFixtures";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../../environmentApi";
import { useWorktreeNotes, type WorktreeNotesTarget } from "../notes/useWorktreeNotes";

import {
  resetAppearancePreference,
  setAppearancePreference,
} from "../../../themes/appearancePreferences";
import type { OverviewPullRequestCheckRun, OverviewPullRequestState } from "../overviewTypes";
import { CROWN_FLYOUT_CLOSE_DELAY_MS } from "./crownLayout";
import {
  auditWorkflowAgents,
  createFakeNotesNode,
  crownDirectAgents,
  crownLayoutFixture,
  crownPullRequestFixture,
  makeChanges,
  makeAgentPanelModel,
  makeCheckStatus,
} from "./crownTestFixtures";
import { makeRuntimeAgent } from "../../agents/agentRosterTestFixtures";
import type { CrownChatBinding, CrownOverviewProps, CrownProject } from "./crownTypes";
import { CrownOverview } from "./CrownOverview";
import { clearAllProjectIconCaches } from "@ryco/client-runtime/connection";

const RUNNING_RUNS: ReadonlyArray<OverviewPullRequestCheckRun> = [
  { id: "fmt", name: "Format", statusLabel: "Succeeded", statusKind: "passed", tone: "success" },
  {
    id: "types",
    name: "Typecheck",
    statusLabel: "Running",
    statusKind: "running",
    tone: "running",
  },
  {
    id: "test",
    name: "Unit tests",
    statusLabel: "Pending",
    statusKind: "pending",
    tone: "pending",
  },
];

const FAILING_RUNS: ReadonlyArray<OverviewPullRequestCheckRun> = [
  RUNNING_RUNS[0]!,
  { id: "types", name: "Typecheck", statusLabel: "Failed", statusKind: "failed", tone: "failure" },
  RUNNING_RUNS[2]!,
];

function runningPullRequest(
  overrides: Partial<OverviewPullRequestState> = {},
): OverviewPullRequestState {
  return {
    ...crownPullRequestFixture,
    latestRuns: RUNNING_RUNS,
    checkStatus: makeCheckStatus("running", { headSha: "sha-1" }),
    ...overrides,
  };
}

const failingPullRequest = () =>
  runningPullRequest({
    latestRuns: FAILING_RUNS,
    checkStatus: makeCheckStatus("failed", { headSha: "sha-1", failed: ["Typecheck"] }),
  });

/** A portaled popup opened from inside the card (like a branch picker menu). */
function PortalProbe() {
  return createPortal(
    <button type="button" data-testid="portal-probe">
      Portaled item
    </button>,
    document.body,
  );
}

function crownProps(overrides: Partial<CrownOverviewProps> = {}): CrownOverviewProps {
  return {
    ...crownLayoutFixture({
      pullRequest: runningPullRequest(),
      branchControl: <PortalProbe />,
    }),
    threadTitle: "Overview rail",
    readiness: { remoteStatus: true, pullRequestLookup: true },
    isGitRepo: true,
    latestTurn: null,
    turnSettled: true,
    agentRunning: true,
    scopeKey: "thread-1|/repo",
    userGitActionActive: false,
    ...overrides,
  };
}

const NOTES_ENV = EnvironmentId.make("env-crown-notes");
const NOTES_PROJECT = ProjectId.make("project-crown-notes");
const NOTES_WORKTREE = WorktreeId.make("wt-crown");
const notesNode = createFakeNotesNode(NOTES_PROJECT);
const NOTES_TARGET: WorktreeNotesTarget = {
  environmentId: NOTES_ENV,
  projectId: NOTES_PROJECT,
  checkout: { worktreeId: NOTES_WORKTREE, origin: "branch" },
  available: true,
};

/** The crown bound to the fake node's notes through the real hook, as ChatOverviewPanel binds it. */
function CrownWithNotes(props: CrownOverviewProps & { readonly target: WorktreeNotesTarget }) {
  const { target, ...rest } = props;
  const notes = useWorktreeNotes(target);
  return <CrownOverview {...rest} notes={notes} />;
}

const mounts: Array<{ unmount: () => Promise<void> | void; host: HTMLElement }> = [];

async function mountCrown(
  initial: CrownOverviewProps = crownProps(),
  options: {
    headerClearancePx?: number;
    paneFocused?: boolean;
    notesTarget?: WorktreeNotesTarget;
  } = {},
) {
  const host = document.createElement("div");
  host.style.position = "relative";
  host.style.width = "1200px";
  host.style.height = "800px";
  host.style.setProperty("--chat-header-clearance", `${options.headerClearancePx ?? 0}px`);
  const outside = document.createElement("button");
  outside.type = "button";
  outside.textContent = "Outside";
  outside.style.position = "absolute";
  outside.style.left = "20px";
  outside.style.top = "400px";
  document.body.append(host, outside);
  let props = initial;
  const paneFocused = options.paneFocused ?? true;
  const notesTarget = options.notesTarget;
  const view = (next: CrownOverviewProps) => (
    <AppAtomRegistryProvider>
      <PaneFocusContext value={paneFocused}>
        {notesTarget ? (
          <CrownWithNotes {...next} target={notesTarget} />
        ) : (
          <CrownOverview {...next} />
        )}
      </PaneFocusContext>
    </AppAtomRegistryProvider>
  );
  const screen = await render(view(props), { container: host });
  mounts.push({ unmount: () => screen.unmount(), host });
  mounts.push({ unmount: () => {}, host: outside });
  const root = () => host.querySelector<HTMLElement>('[data-slot="crown-overview"]')!;
  return {
    host,
    outside,
    root,
    island: () => host.querySelector<HTMLElement>('[data-slot="crown-island"]')!,
    rail: () => host.querySelector<HTMLElement>('[data-slot="crown-rail"]')!,
    flyout: () => host.querySelector<HTMLElement>('[data-slot="crown-flyout"]')!,
    railButton: (key: string) =>
      host.querySelector<HTMLElement>(`[data-slot="crown-rail"] [data-nav-key="${key}"]`)!,
    update: async (next: Partial<CrownOverviewProps>) => {
      props = { ...props, ...next };
      await screen.rerender(view(props));
    },
  };
}

const CROWN_PROJECT: CrownProject = {
  id: ProjectId.make("project-ryco-hub"),
  environmentId: EnvironmentId.make("env-crown-face"),
  name: "Ryco Hub",
  cwd: "/repo/ryco-hub",
  customAvatarContentHash: null,
};

/**
 * Serves `sample` as CROWN_PROJECT's icon over a connected node's
 * `projects.readIcon`, the path ProjectFavicon takes with projectIcons support.
 * Returns a setter for what later reads serve ("broken": bytes that fail to decode).
 */
function serveProjectIcon(sample: ArtworkSample) {
  let served: ArtworkSample | "broken" = sample;
  const environmentId = CROWN_PROJECT.environmentId;
  const environment = {
    environmentId,
    label: "Laptop",
    platform: { os: "darwin" as const, arch: "arm64" as const },
    serverVersion: "1",
    capabilities: {
      repositoryIdentity: true,
      threadSettlement: true,
      projectIcons: true,
    },
  };
  writePrimaryEnvironmentDescriptor(environment);
  appAtomRegistry.set(serverConfigAtom, { environment } as ServerConfig);
  __setEnvironmentApiOverrideForTests(environmentId, {
    projects: {
      readIcon: async ({ projectId }: { projectId: ProjectId }) => {
        if (projectId !== CROWN_PROJECT.id) return null;
        return served === "broken"
          ? { mimeType: "image/png", dataBase64: "AAAA" }
          : artworkIcon(served);
      },
    },
  } as unknown as EnvironmentApi);
  recordWsConnectionOpened({ environmentId });
  return (next: ArtworkSample | "broken") => {
    served = next;
  };
}

const faceStatus = (host: HTMLElement) =>
  host.querySelector<HTMLElement>('[data-slot="crown-face-status"]')!;

/** Script-driven animations only: CSS transitions and keyframe animations are excluded. */
const scriptAnimations = (element: Element) =>
  element
    .getAnimations()
    .filter(
      (animation) => !(animation instanceof CSSTransition || animation instanceof CSSAnimation),
    );

const railKeys = (rail: HTMLElement) =>
  [...rail.querySelectorAll<HTMLElement>("[data-nav-key]")].map((button) => button.dataset.navKey);

const currentFlyoutLayer = (flyout: HTMLElement) =>
  flyout.querySelector<HTMLElement>('[data-slot="crown-flyout-layer"]:not([data-phase="leave"])');

function ChatWithPreview({ repo }: { repo: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<WorkspaceMiniPlayerPosition | null>(null);
  return (
    <AppAtomRegistryProvider>
      <div className="flex" style={{ width: 900, height: 750 }}>
        <div ref={host} className="relative flex-1">
          <WorkspaceMiniPlayerFrame
            label="Computer preview"
            containerRef={host}
            width={280}
            aspect={1.6}
            position={position}
            onPlace={(frame) => setPosition(frame.position)}
            actions={(button) => <div className="absolute top-2 right-2">{button}</div>}
          >
            <div className="size-full bg-muted" />
          </WorkspaceMiniPlayerFrame>
        </div>
        <div data-slot="crown-rail-slot" className="relative w-[72px]">
          <CrownOverview {...crownProps({ isGitRepo: repo })} />
        </div>
      </div>
    </AppAtomRegistryProvider>
  );
}

describe("CrownOverview", () => {
  beforeEach(async () => {
    notesNode.reset();
    __setEnvironmentApiOverrideForTests(NOTES_ENV, {
      notes: notesNode.api,
    } as unknown as EnvironmentApi);
    localStorage.clear();
    document.documentElement.classList.remove("dark");
    await page.viewport(1200, 800);
  });

  afterEach(async () => {
    vi.useRealTimers();
    resetAppearancePreference("motion");
    for (const mount of mounts.splice(0).toReversed()) {
      await mount.unmount();
      mount.host.remove();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    useNotesStore.setState({ byKey: {} });
    __resetEnvironmentApiOverridesForTests();
  });

  it("aligns a floating preview with the bottom and right edges of the live rail", async () => {
    const view = await render(<ChatWithPreview repo />);
    const preview = () =>
      page.getByRole("region", { name: "Computer preview" }).element().getBoundingClientRect();
    const rail = () =>
      page
        .getByRole("navigation", { name: "Overview", exact: true })
        .element()
        .getBoundingClientRect();
    await page.getByRole("button", { name: "Place below sidebar" }).click();
    await expect.poll(() => Math.abs(preview().right - rail().right)).toBeLessThan(1);
    expect(preview().top).toBeCloseTo(rail().bottom + 12, 0);
    const priorTop = preview().top;
    await view.rerender(<ChatWithPreview repo={false} />);
    await expect.poll(() => preview().top).toBeLessThan(priorTop);
    expect(preview().top).toBeCloseTo(rail().bottom + 12, 0);
    await page.getByRole("button", { name: "Return to chat" }).click();
    await expect.poll(() => preview().right).toBeLessThan(rail().left);
  });

  it("renders the rail icons in order and hides the git group outside a repository", async () => {
    const crown = await mountCrown();
    expect(railKeys(crown.rail())).toEqual(["changes", "checks", "plan", "agents", "pr", "ship"]);
    expect(crown.rail().querySelectorAll(".crown-rail-sep")).toHaveLength(1);
    await expect
      .element(page.getByRole("navigation", { name: "Overview", exact: true }))
      .toBeVisible();

    await crown.update({ isGitRepo: false });
    expect(railKeys(crown.rail())).toEqual(["plan", "agents"]);
    expect(crown.rail().querySelectorAll(".crown-rail-sep")).toHaveLength(0);
  });

  it("hides Plan until the thread has one and keeps Pull request without one", async () => {
    const crown = await mountCrown();
    await crown.update({ activePlan: null, activeProposedPlan: null, pullRequest: null });
    expect(railKeys(crown.rail())).toEqual(["changes", "checks", "agents", "pr", "ship"]);

    // Outside a repository the plan-less fallback headline opens the first shown section.
    await crown.update({ isGitRepo: false });
    expect(railKeys(crown.rail())).toEqual(["agents"]);
    crown.host.querySelector<HTMLElement>('[data-slot="crown-face"]')!.click();
    await expect.element(page.getByRole("region", { name: "Subagents" })).toBeVisible();
  });

  it("glides one flyout between hovered icons and closes it after the pointer leaves", async () => {
    const crown = await mountCrown();
    await page.getByRole("button", { name: "Checks", exact: true }).hover();

    await expect.poll(() => crown.flyout().dataset.open).toBe("true");
    expect(document.querySelectorAll('[data-slot="crown-flyout"]')).toHaveLength(1);
    expect(
      currentFlyoutLayer(crown.flyout())?.querySelector('[data-section="checks"]'),
    ).not.toBeNull();
    const checksTop = crown.flyout().style.top;

    await page.getByRole("button", { name: "Plan", exact: true }).hover();
    await expect
      .poll(() => currentFlyoutLayer(crown.flyout())?.querySelector('[data-section="plan"]'))
      .not.toBeNull();
    expect(document.querySelectorAll('[data-slot="crown-flyout"]')).toHaveLength(1);
    expect(crown.flyout().dataset.open).toBe("true");
    await expect.poll(() => crown.flyout().style.top).not.toBe(checksTop);
    expect(crown.railButton("plan").dataset.active).toBe("true");

    const leftAt = performance.now();
    await page.getByRole("button", { name: "Outside" }).hover();
    await expect.poll(() => crown.flyout().dataset.open).toBeUndefined();
    expect(performance.now() - leftAt).toBeGreaterThanOrEqual(CROWN_FLYOUT_CLOSE_DELAY_MS - 40);
  });

  it("labels the flyout as a preview and shows the branch read-only without a Ship binding", async () => {
    const crown = await mountCrown();
    await page.getByRole("button", { name: "Ship", exact: true }).hover();
    await expect.poll(() => crown.flyout().dataset.open).toBe("true");

    expect(crown.flyout().hasAttribute("aria-hidden")).toBe(false);
    expect(crown.flyout().inert).toBe(false);
    await expect.element(page.getByRole("group", { name: "Branch preview" })).toBeVisible();
    // The stateful picker (here the portal probe) only mounts in the card.
    expect(document.querySelector('[data-testid="portal-probe"]')).toBeNull();
    expect(crown.flyout().textContent).toContain("Click to open the branch");

    await page.getByRole("button", { name: "Outside" }).hover();
    await expect.poll(() => crown.flyout().dataset.open).toBeUndefined();
    expect(crown.flyout().inert).toBe(true);
  });

  it("keeps a tall flyout below the chat header's clearance", async () => {
    const files = Array.from({ length: 60 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      insertions: 1,
      deletions: 0,
    }));
    const crown = await mountCrown(
      crownProps({ changes: { ...crownLayoutFixture().changes!, files } }),
      { headerClearancePx: 52 },
    );
    await page.getByRole("button", { name: "Ship", exact: true }).hover();
    await page.getByRole("button", { name: "Changes", exact: true }).hover();
    await expect.poll(() => crown.flyout().dataset.open).toBe("true");
    await expect
      .poll(() => crown.flyout().getBoundingClientRect().top)
      .toBeGreaterThanOrEqual(crown.root().getBoundingClientRect().top - 0.5);
    expect(crown.flyout().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      crown.host.getBoundingClientRect().top + 52,
    );
  });

  it("returns focus to the rail icon when a mouse-opened card collapses on Escape", async () => {
    const crown = await mountCrown();
    await page.getByRole("button", { name: "Checks", exact: true }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("card");

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
    await expect.poll(() => document.activeElement).toBe(crown.railButton("checks"));
  });

  it("leaves Escape to a popup opened from the card before it takes focus", async () => {
    // Base UI focuses a popup's input one frame after it opens; an Escape in
    // that frame still lands in the card and must close only the popup.
    const branchPicker = (expanded: boolean) => (
      <button type="button" aria-haspopup="dialog" aria-expanded={expanded}>
        Branch picker
      </button>
    );
    const crown = await mountCrown(crownProps({ branchControl: branchPicker(true) }));
    await page.getByRole("button", { name: "Ship", exact: true }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("card");

    for (const name of ["Branch picker", "Collapse overview"]) {
      page.getByRole("button", { name }).element().focus();
      await userEvent.keyboard("{Escape}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(crown.island().dataset.mode).toBe("card");
    }

    await crown.update({ branchControl: branchPicker(false) });
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
  });

  it("ignores Escape in a split pane that does not have focus", async () => {
    const crown = await mountCrown(crownProps(), { paneFocused: false });
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("card");

    await userEvent.keyboard("{Escape}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(crown.island().dataset.mode).toBe("card");
  });

  it("describes each rail icon's state to assistive tech", async () => {
    const crown = await mountCrown();
    expect(crown.railButton("checks").getAttribute("aria-description")).toBe(
      "Running, 1 of 3 passed",
    );
    expect(crown.railButton("changes").getAttribute("aria-description")).toBe("4 files changed");
    // Without a Ship binding the button only opens the branch card.
    expect(crown.railButton("ship").getAttribute("aria-description")).toBe("Nothing to ship");
    // Four workflow members and two direct agents; the coordinator is not one of them.
    expect(crown.railButton("agents").getAttribute("aria-description")).toBe(
      "6 subagents, 2 active",
    );
    expect(crown.railButton("agents").querySelector(".crown-badge")?.textContent).toBe("6");
  });

  it("opens the card from a rail icon and switches sections on the spine", async () => {
    const crown = await mountCrown();
    await page.getByRole("button", { name: "Changes", exact: true }).click();

    await expect.poll(() => crown.island().dataset.mode).toBe("card");
    await expect.element(page.getByRole("region", { name: "Changes" })).toBeVisible();
    expect(crown.rail().hasAttribute("inert")).toBe(true);
    expect(crown.flyout().dataset.open).toBeUndefined();
    const spine = page.getByRole("navigation", { name: "Overview sections" });
    await expect
      .element(spine.getByRole("button", { name: "Changes", exact: true }))
      .toHaveAttribute("aria-current", "true");

    await spine.getByRole("button", { name: "Plan", exact: true }).click();
    await expect.element(page.getByRole("region", { name: "Plan" })).toBeVisible();
    await expect
      .element(spine.getByRole("button", { name: "Plan", exact: true }))
      .toHaveAttribute("aria-current", "true");
    expect(
      crown.host.querySelector('[data-slot="crown-card-detail"] [data-section="plan"]'),
    ).not.toBeNull();
  });

  it("folds the card into a live git alert and shows the result with its follow-up", async () => {
    const crown = await mountCrown();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("card");

    const running = {
      id: "push-1",
      kind: "push",
      status: "running",
      title: "Pushing...",
      description: "2s",
    } as const;
    await crown.update({ userGitActionActive: true, gitNotice: running });
    await expect.poll(() => crown.island().dataset.mode).toBe("alert");
    const alert = () => crown.host.querySelector<HTMLElement>('[data-slot="crown-alert"]')!;
    expect(alert().textContent).toContain("Pushing...");
    expect(alert().textContent).toContain("2s");
    expect(alert().textContent).not.toContain("just now");
    expect(alert().querySelector(".animate-spin")).not.toBeNull();

    const createPr = vi.fn();
    await crown.update({
      userGitActionActive: false,
      gitNotice: {
        ...running,
        status: "success",
        title: "Pushed abc123",
        description: "to origin/feature/crown",
        action: { label: "Create PR", onClick: createPr },
      },
    });
    await expect.poll(() => alert().textContent).toContain("Pushed abc123");
    expect(alert().querySelector(".animate-spin")).toBeNull();
    await page.getByRole("button", { name: "Create PR" }).click();
    expect(createPr).toHaveBeenCalledTimes(1);
    // The follow-up runs in place of opening the card.
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
  });

  it("stops a running git action in place, keeping its live alert until the result", async () => {
    const crown = await mountCrown();
    const stop = vi.fn();
    const running = {
      id: "push-2",
      kind: "push",
      status: "running",
      title: "Pushing...",
      description: "Running for 4s",
      action: { label: "Stop", onClick: stop },
    } as const;
    await crown.update({ userGitActionActive: true, gitNotice: running });
    await expect.poll(() => crown.island().dataset.mode).toBe("alert");
    const alert = () => crown.host.querySelector<HTMLElement>('[data-slot="crown-alert"]')!;

    await page.getByRole("button", { name: "Stop", exact: true }).click();
    expect(stop).toHaveBeenCalledTimes(1);
    await crown.update({
      userGitActionActive: true,
      gitNotice: { ...running, description: "Stopping...", action: undefined },
    });
    await expect.poll(() => alert().textContent).toContain("Stopping...");
    expect(crown.island().dataset.mode).toBe("alert");
    expect(alert().querySelector(".animate-spin")).not.toBeNull();

    await crown.update({
      userGitActionActive: false,
      gitNotice: {
        ...running,
        status: "cancelled",
        title: "Stopped",
        description: "Steps that already finished stay done.",
        action: undefined,
      },
    });
    await expect.poll(() => alert().textContent).toContain("Stopped");
  });

  it("collapses the card on Escape, the close button and an outside press", async () => {
    const crown = await mountCrown();
    const openOn = async (name: string) => {
      await page.getByRole("button", { name, exact: true }).click();
      await expect.poll(() => crown.island().dataset.mode).toBe("card");
    };

    await openOn("Changes");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
    expect(crown.rail().hasAttribute("inert")).toBe(false);

    await openOn("Plan");
    await page.getByRole("button", { name: "Collapse overview" }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");

    // A press inside a popup portaled out of the card still counts as inside.
    await openOn("Ship");
    await page.getByTestId("portal-probe").click();
    expect(crown.island().dataset.mode).toBe("card");

    await page.getByRole("button", { name: "Outside" }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
  });

  it("moves focus into a keyboard-opened card and back to its icon on collapse", async () => {
    const crown = await mountCrown();
    crown.railButton("checks").focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => crown.island().dataset.mode).toBe("card");
    await expect.element(page.getByRole("button", { name: "Collapse overview" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(crown.railButton("checks"));
  });

  it("morphs into a queued alert on a check failure and opens its section from View", async () => {
    const crown = await mountCrown();
    await crown.update({ pullRequest: failingPullRequest() });

    await expect.poll(() => crown.island().dataset.mode).toBe("alert");
    const alert = crown.host.querySelector<HTMLElement>('[data-slot="crown-alert"]')!;
    expect(alert.dataset.visible).toBe("true");
    expect(alert.textContent).toContain("1 check failing");
    expect(alert.textContent).toContain("Typecheck · just now");
    // Screen readers hear the alert through the live region.
    await expect.element(page.getByRole("status")).toMatchTextContent("1 check failing");
    expect(crown.island().style.width).not.toBe("48px");

    // Two direct agents start: two more alerts queue behind the shown one.
    await crown.update({
      agentPanelModel: makeAgentPanelModel([
        ...auditWorkflowAgents(),
        ...crownDirectAgents(),
        makeRuntimeAgent("agent-fixer", { title: "Fixer" }),
        makeRuntimeAgent("agent-reviewer", { title: "Reviewer" }),
      ]),
    });
    await expect
      .poll(() => crown.host.querySelector('[data-slot="crown-queue"]')?.textContent)
      .toBe("+2");

    await page.getByRole("button", { name: "View 1 check failing" }).click();
    await expect.poll(() => crown.island().dataset.mode).toBe("card");
    await expect.element(page.getByRole("region", { name: "Checks" })).toBeVisible();
    // Opening the card drops the queue.
    expect(crown.host.querySelector('[data-slot="crown-queue"]')).toBeNull();
  });

  it("holds an alert while its View button has focus, then hands focus to the face", async () => {
    const crown = await mountCrown();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await crown.update({ pullRequest: failingPullRequest() });
    await expect.poll(() => crown.island().dataset.mode).toBe("alert");

    const view = crown.host.querySelector<HTMLElement>(".crown-alert-view")!;
    view.focus();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(crown.island().dataset.mode).toBe("alert");
    vi.useRealTimers();

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
    await expect
      .poll(() => document.activeElement)
      .toBe(crown.host.querySelector('[data-slot="crown-face"]'));
  });

  it("folds an alert back into the face when its dwell expires", async () => {
    const crown = await mountCrown();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await crown.update({ pullRequest: failingPullRequest() });
    await expect.poll(() => crown.island().dataset.mode).toBe("alert");

    await vi.advanceTimersByTimeAsync(2_800);
    expect(crown.island().dataset.mode).toBe("alert");
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    await expect.poll(() => crown.island().dataset.mode).toBe("dot");
  });

  it("pops badges out while keeping their last value and colours the PR icon by state", async () => {
    const crown = await mountCrown();
    const badge = () => crown.railButton("changes").querySelector<HTMLElement>(".crown-badge")!;
    expect(badge().dataset.empty).toBeUndefined();
    expect(badge().textContent).toBe("4");

    await crown.update({ changes: { ...crownLayoutFixture().changes!, files: [] } });
    expect(badge().dataset.empty).toBe("true");
    expect(badge().textContent).toBe("4");

    expect(crown.railButton("pr").dataset.state).toBe("open");
    await crown.update({ pullRequest: runningPullRequest({ isDraft: true }) });
    expect(crown.railButton("pr").dataset.state).toBe("draft");
    await crown.update({ pullRequest: runningPullRequest({ state: "merged" }) });
    expect(crown.railButton("pr").dataset.state).toBe("merged");
    await crown.update({ pullRequest: runningPullRequest({ hasMergeConflicts: true }) });
    expect(crown.railButton("pr").dataset.state).toBe("conflict");
  });

  it("stays island-dark in the light theme", async () => {
    const crown = await mountCrown();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(getComputedStyle(crown.island()).backgroundColor).toBe("rgb(13, 13, 14)");
    expect(getComputedStyle(crown.rail()).backgroundColor).toBe("rgb(13, 13, 14)");

    // Colour utilities inside the island resolve against the pinned dark tokens.
    const probe = (parent: HTMLElement) => {
      const span = document.createElement("span");
      span.className = "text-muted-foreground";
      parent.append(span);
      const color = getComputedStyle(span).color;
      span.remove();
      return color;
    };
    expect(probe(crown.root())).not.toBe(probe(document.body));
  });

  it("drops every animation under the in-app reduced motion preference", async () => {
    setAppearancePreference("motion", "reduce");
    const crown = await mountCrown();
    expect(crown.root().dataset.motion).toBe("reduced");

    const status = faceStatus(crown.host);
    expect(status.dataset.tone).toBe("warning");
    await crown.update({ pullRequest: failingPullRequest() });
    await expect.poll(() => status.dataset.tone).toBe("danger");
    await expect.poll(() => crown.island().dataset.mode).toBe("alert");

    const running = crown
      .root()
      .getAnimations({ subtree: true })
      .filter((animation) => animation.playState === "running");
    expect(running).toEqual([]);
  });

  describe("chat", () => {
    /** A "No project" chat: no checkout, so no git data; the client can promote it. */
    const chatProps = (chat: CrownChatBinding, overrides: Partial<CrownOverviewProps> = {}) =>
      crownProps({
        ...crownLayoutFixture({ changes: undefined, pullRequest: null }),
        isGitRepo: false,
        chat,
        ...overrides,
      });

    it("offers Turn into project in place of the git sections and opens it from the card", async () => {
      const chat = { turnIntoProject: vi.fn(), preload: vi.fn() };
      const crown = await mountCrown(chatProps(chat));
      expect(railKeys(crown.rail())).toEqual(["plan", "agents", "project"]);
      expect(crown.rail().querySelectorAll(".crown-rail-sep")).toHaveLength(1);

      const icon = page.getByRole("button", { name: "Turn into project", exact: true });
      await icon.hover();
      await expect
        .poll(() => currentFlyoutLayer(crown.flyout())?.querySelector('[data-section="project"]'))
        .not.toBeNull();
      // The preview only explains; the button lives in the card.
      expect(currentFlyoutLayer(crown.flyout())?.querySelector("button")).toBeNull();

      await icon.click();
      await expect.poll(() => crown.island().dataset.mode).toBe("card");
      await expect.element(page.getByRole("region", { name: "Turn into project" })).toBeVisible();
      const action = page.getByRole("button", { name: "Turn into project…" });
      await action.click();
      expect(chat.preload).toHaveBeenCalled();
      expect(chat.turnIntoProject).toHaveBeenCalledWith(action.element());

      // The dialog it opens is not portaled from the card: pressing in it keeps the card.
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const field = document.createElement("button");
      field.type = "button";
      field.textContent = "Dialog field";
      dialog.append(field);
      document.body.append(dialog);
      mounts.push({ unmount: () => {}, host: dialog });
      await page.getByRole("button", { name: "Dialog field" }).click();
      expect(crown.island().dataset.mode).toBe("card");

      // Once the chat is a project, the open card falls back to the headline's section.
      await crown.update({ chat: undefined, isGitRepo: true, ...crownLayoutFixture() });
      expect(railKeys(crown.rail())).not.toContain("project");
      expect(crown.island().dataset.mode).toBe("card");
      await expect
        .poll(() =>
          crown.host
            .querySelector('[data-slot="crown-card-detail"] [data-section]')
            ?.getAttribute("data-section"),
        )
        .toBe("checks");
    });

    it("opens a Turn finished alert on the headline section when Changes is hidden", async () => {
      const chat = { turnIntoProject: vi.fn(), preload: vi.fn() };
      const turn = (running: boolean) => ({
        turnId: "turn-chat",
        state: running ? ("running" as const) : ("completed" as const),
        startedAt: "2026-10-07T10:00:00.000Z",
        completedAt: running ? null : "2026-10-07T10:02:00.000Z",
      });
      const crown = await mountCrown(
        chatProps(chat, { latestTurn: turn(true), turnSettled: false, agentRunning: true }),
      );
      await crown.update({ latestTurn: turn(false), turnSettled: true, agentRunning: false });

      await expect.poll(() => crown.island().dataset.mode).toBe("alert");
      await page.getByRole("button", { name: "View Turn finished" }).click();
      await expect.poll(() => crown.island().dataset.mode).toBe("card");
      await expect.element(page.getByRole("region", { name: "Plan" })).toBeVisible();
      expect(crown.host.textContent).not.toContain("Not a git repository");
    });
  });

  describe("face", () => {
    it("shows the project's monogram when it has no artwork", async () => {
      const crown = await mountCrown(crownProps({ project: CROWN_PROJECT }));
      const logo = crown.host.querySelector<HTMLElement>('[data-slot="crown-face-logo"]')!;
      await expect.poll(() => logo.querySelector("svg text")?.textContent).toBe("RH");
      expect(logo.getBoundingClientRect().width).toBe(38);
      expect(logo.getAttribute("aria-hidden")).toBe("true");
      expect(logo.querySelector(".crown-face-folder")).toBeNull();
    });

    it("shows a chat's glyph, not its folder's favicon or its title's monogram", async () => {
      // A chat's project is a Ryco-managed folder named after the chat.
      const chatProject: CrownProject = {
        ...CROWN_PROJECT,
        id: ProjectId.make("project-chat"),
        kind: "chat",
        name: "Recipe ideas",
        cwd: "/chats/recipe-ideas",
      };
      const crown = await mountCrown(
        crownProps({ isGitRepo: false, project: chatProject, isChat: true }),
      );
      const logo = crown.host.querySelector<HTMLElement>('[data-slot="crown-face-logo"]')!;
      expect(logo.dataset.logo).toBe("chat");
      const glyph = logo.querySelector<SVGElement>(".crown-face-chat")!;
      expect(glyph).not.toBeNull();
      expect(glyph.getBoundingClientRect().width).toBe(16);
      expect(logo.querySelector("img")).toBeNull();
      expect(logo.querySelector("svg text")).toBeNull();

      // An unsent chat has no project yet: still the chat, not the unknown-project folder.
      await crown.update({ project: null });
      expect(logo.dataset.logo).toBe("chat");
      expect(logo.querySelector(".crown-face-chat")).not.toBeNull();
      expect(logo.querySelector(".crown-face-folder")).toBeNull();

      // Turned into a project, the face shows the project's logo.
      await crown.update({ project: CROWN_PROJECT, isChat: false, isGitRepo: true });
      await expect.poll(() => logo.querySelector("svg text")?.textContent).toBe("RH");
      expect(logo.dataset.logo).toBe("project");
      expect(logo.querySelector(".crown-face-chat")).toBeNull();
    });

    it("falls back to a folder without a project", async () => {
      const crown = await mountCrown(crownProps({ project: null }));
      const logo = crown.host.querySelector<HTMLElement>('[data-slot="crown-face-logo"]')!;
      expect(logo.querySelector(".crown-face-folder")).not.toBeNull();
      expect(logo.querySelector("svg text")).toBeNull();
    });

    describe("artwork", () => {
      afterEach(() => {
        appAtomRegistry.set(serverConfigAtom, null);
        resetWsConnectionStateForTests();
        resetPrimaryEnvironmentDescriptorForTests();
        // Icons are cached per environment and project, so every sample starts uncached.
        clearAllProjectIconCaches();
      });

      async function mountWithArtwork(sample: ArtworkSample) {
        const serve = serveProjectIcon(sample);
        const crown = await mountCrown(crownProps({ project: CROWN_PROJECT }));
        const logo = crown.host.querySelector<HTMLElement>('[data-slot="crown-face-logo"]')!;
        await expect.poll(() => logo.dataset.fit).toBeDefined();
        const image = logo.querySelector<HTMLImageElement>('img[data-state="loaded"]')!;
        return { crown, logo, image, serve };
      }

      it("zooms an icon with its own background past its margin to fill the disc", async () => {
        const { crown, logo, image } = await mountWithArtwork("tile");
        expect(logo.dataset.fit).toBe("tile");
        expect(logo.dataset.plate).toBe("none");
        // No plate or ring: the art itself reaches the disc's edge.
        await expect.poll(() => getComputedStyle(logo).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(getComputedStyle(logo).boxShadow).toBe("none");
        const disc = logo.getBoundingClientRect();
        const art = image.getBoundingClientRect();
        // The 48px tile inside a 64px icon is scaled to the 38px disc; the margin falls outside.
        expect(art.width).toBeCloseTo((64 * 38) / 48, 0);
        expect(art.left).toBeLessThan(disc.left - 4);
        expect(art.top).toBeLessThan(disc.top - 4);
        expect(getComputedStyle(image).objectFit).toBe("fill");
        expect(getComputedStyle(logo).overflow).toBe("clip");
        expect(logo.dataset.ring).toBeUndefined();
        expect(getComputedStyle(logo, "::after").content).toBe("none");

        // Another project starts unframed until its own artwork loads.
        await crown.update({
          project: { ...CROWN_PROJECT, id: ProjectId.make("project-other"), name: "Other" },
        });
        await expect.poll(() => logo.querySelector("svg text")?.textContent).toBe("O");
        expect(logo.dataset.fit).toBeUndefined();
        expect(logo.dataset.plate).toBeUndefined();
      });

      it("rings a dark tile above its art so the disc keeps its edge on the island", async () => {
        const { logo } = await mountWithArtwork("inkDisc");
        expect(logo.dataset.fit).toBe("tile");
        expect(logo.dataset.ring).toBe("true");
        const ring = getComputedStyle(logo, "::after");
        expect(ring.position).toBe("absolute");
        expect(ring.boxShadow).toBe("rgba(255, 255, 255, 0.12) 0px 0px 0px 1px inset");
      });

      it("insets a dark glyph on a light plate in the light colour scheme", async () => {
        const { logo } = await mountWithArtwork("darkGlyph");
        expect(logo.dataset.fit).toBe("mark");
        expect(logo.dataset.plate).toBe("light");
        // Scheme-aware SVG favicons must pick their light-background variant.
        expect(getComputedStyle(logo).colorScheme).toBe("light");
        await expect.poll(() => getComputedStyle(logo).backgroundColor).toBe("rgb(236, 236, 237)");
      });

      it("insets a white glyph on a dark plate so it stays visible", async () => {
        const { logo } = await mountWithArtwork("whiteGlyph");
        expect(logo.dataset.fit).toBe("mark");
        expect(logo.dataset.plate).toBe("dark");
        expect(getComputedStyle(logo).colorScheme).toBe("dark");
        await expect.poll(() => getComputedStyle(logo).backgroundColor).toBe("rgb(35, 35, 38)");
      });

      it("drops the plate measured for replaced artwork while the new one fails", async () => {
        const { crown, logo, serve } = await mountWithArtwork("darkGlyph");
        await expect.poll(() => getComputedStyle(logo).backgroundColor).toBe("rgb(236, 236, 237)");

        // A new avatar for the same project that never decodes: its monogram
        // shows on the plain disc, not on the old artwork's light plate.
        serve("broken");
        await crown.update({ project: { ...CROWN_PROJECT, customAvatarContentHash: "v2" } });
        await expect.poll(() => logo.querySelector("svg text")?.textContent).toBe("RH");
        await expect.poll(() => logo.querySelector("img")).toBeNull();
        await expect
          .poll(() => getComputedStyle(logo).backgroundColor)
          .toBe("rgba(255, 255, 255, 0.06)");
        expect(getComputedStyle(logo).colorScheme).toBe("dark");
      });
    });

    it("tints the status dot in the headline's tone and pulses it while checks run", async () => {
      const crown = await mountCrown(crownProps({ project: CROWN_PROJECT }));
      const status = faceStatus(crown.host);
      expect(status.dataset.tone).toBe("warning");
      expect(status.dataset.pulse).toBe("true");
      const pulse = status.getAnimations().find((a) => a instanceof CSSAnimation);
      expect(pulse).toBeDefined();
      // The fill breathes; the dot and its cut-out ring never go translucent.
      const pulseFrames = (pulse!.effect as KeyframeEffect).getKeyframes();
      expect(pulseFrames.some((frame) => "opacity" in frame)).toBe(false);
      expect(getComputedStyle(status).opacity).toBe("1");
      await expect
        .element(page.getByRole("button", { name: "Overview: Checks 1/3" }))
        .toBeInTheDocument();

      await crown.update({ pullRequest: failingPullRequest() });
      await expect.poll(() => status.dataset.tone).toBe("danger");
      expect(status.dataset.pulse).toBeUndefined();

      // Nothing urgent: the dot hides.
      await crown.update({ pullRequest: null, activePlan: null, changes: makeChanges() });
      await expect.poll(() => status.dataset.tone).toBe("neutral");
      await expect.poll(() => getComputedStyle(status).opacity).toBe("0");
    });

    it("pops the status dot when the tone changes, but not into neutral", async () => {
      const crown = await mountCrown(crownProps({ project: CROWN_PROJECT }));
      const status = faceStatus(crown.host);
      expect(scriptAnimations(status)).toEqual([]);

      await crown.update({ pullRequest: failingPullRequest() });
      await expect.poll(() => scriptAnimations(status).length).toBe(1);
      const [pop] = scriptAnimations(status);
      expect((pop!.effect as KeyframeEffect).getKeyframes().map((k) => k.transform)).toEqual([
        "scale(0.4)",
        "scale(1.25)",
        "none",
      ]);
      await pop!.finished;

      await crown.update({ pullRequest: null, activePlan: null, changes: makeChanges() });
      await expect.poll(() => status.dataset.tone).toBe("neutral");
      expect(scriptAnimations(status)).toEqual([]);
    });
  });

  describe("notes", () => {
    const editor = (name: string) => page.getByRole("textbox", { name });

    it("shows the Notes icon with a note dot only while notes are available and filled", async () => {
      const crown = await mountCrown(crownProps(), { notesTarget: NOTES_TARGET });
      await expect.poll(() => railKeys(crown.rail())).toContain("notes");
      expect(railKeys(crown.rail()).slice(-2)).toEqual(["notes", "ship"]);
      const badge = () => crown.railButton("notes").querySelector<HTMLElement>(".crown-badge")!;
      expect(badge().dataset.empty).toBe("true");

      notesNode.seed("project", "Shared notes");
      window.dispatchEvent(new Event("focus"));
      await expect.poll(() => badge().dataset.empty).toBeUndefined();
      expect(badge().textContent).toBe("•");
      expect(badge().dataset.variant).toBe("note");

      const unavailable = await mountCrown(crownProps(), {
        notesTarget: { ...NOTES_TARGET, available: false },
      });
      expect(railKeys(unavailable.rail())).not.toContain("notes");
    });

    it("opens the Notes section, re-reads the notes and saves the editor's text", async () => {
      notesNode.seed("worktree", "Existing notes", NOTES_WORKTREE);
      const crown = await mountCrown(crownProps(), { notesTarget: NOTES_TARGET });
      await expect.poll(() => railKeys(crown.rail())).toContain("notes");
      const readsBefore = notesNode.node.reads;

      await page.getByRole("button", { name: "Notes", exact: true }).click();
      await expect.poll(() => crown.island().dataset.mode).toBe("card");
      await expect.element(page.getByRole("region", { name: "Notes" })).toBeVisible();
      await expect.poll(() => notesNode.node.reads).toBeGreaterThan(readsBefore);
      const worktreeEditor = editor("Worktree notes");
      await expect.element(worktreeEditor).toHaveFocus();
      await expect.element(worktreeEditor).toHaveValue("Existing notes");
      expect(crown.host.querySelectorAll('[data-slot="crown-card-detail"] textarea')).toHaveLength(
        1,
      );

      await worktreeEditor.fill("Existing notes\nWire the crown");
      await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
      await expect.poll(() => notesNode.node.commands.length).toBe(1);
      expect(notesNode.node.commands[0]).toMatchObject({
        kind: "save",
        worktreeId: NOTES_WORKTREE,
        scope: "worktree",
        body: "Existing notes\nWire the crown",
        expectedRevision: 1,
      });
      // Escape in the editor only blurs; the card stays open.
      await worktreeEditor.click();
      await userEvent.keyboard("{Escape}");
      expect(crown.island().dataset.mode).toBe("card");
      expect(document.activeElement).not.toBe(worktreeEditor.element());
    });

    it("announces notes edited elsewhere and opens that document from View", async () => {
      notesNode.seed("project", "Before");
      const crown = await mountCrown(crownProps(), { notesTarget: NOTES_TARGET });
      await expect.poll(() => notesNode.node.reads).toBe(1);
      await expect.poll(() => railKeys(crown.rail())).toContain("notes");

      notesNode.seed("project", "Hosted service worker must never cache notes");
      window.dispatchEvent(new Event("focus"));

      await expect.poll(() => crown.island().dataset.mode).toBe("alert");
      const alert = crown.host.querySelector<HTMLElement>('[data-slot="crown-alert"]')!;
      expect(alert.textContent).toContain("Project notes edited");

      // The island must never scroll while it morphs into the card (only the detail may).
      const islandScrollTops: number[] = [];
      let frame = 0;
      const sample = () => {
        islandScrollTops.push(crown.island().scrollTop);
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      await page.getByRole("button", { name: "View Project notes edited" }).click();
      await expect.poll(() => crown.island().dataset.mode).toBe("card");
      await expect
        .element(editor("Project notes"))
        .toHaveValue("Hosted service worker must never cache notes");
      await new Promise((resolve) => setTimeout(resolve, 900));
      cancelAnimationFrame(frame);
      expect(islandScrollTops.length).toBeGreaterThan(10);
      expect(Math.max(...islandScrollTops, crown.island().scrollTop)).toBe(0);
    });

    it("does not announce this client's own save", async () => {
      const crown = await mountCrown(crownProps(), { notesTarget: NOTES_TARGET });
      await expect.poll(() => notesNode.node.reads).toBe(1);
      await expect.poll(() => railKeys(crown.rail())).toContain("notes");

      await page.getByRole("button", { name: "Notes", exact: true }).hover();
      await expect.poll(() => crown.flyout().dataset.open).toBe("true");
      // The first open refits beside the icon once the notes lay out; clicking the
      // editor mid-glide can land outside the settled panel and let it close.
      const notesIcon = crown.railButton("notes").getBoundingClientRect();
      const notesIconCentre = notesIcon.top + notesIcon.height / 2;
      await expect
        .poll(() => {
          const panel = crown.flyout().getBoundingClientRect();
          return (
            panel.top <= notesIconCentre &&
            panel.bottom >= notesIconCentre &&
            crown.flyout().getAnimations().length === 0
          );
        })
        .toBe(true);
      const textarea = crown.flyout().querySelector<HTMLTextAreaElement>("textarea")!;
      // The preview keeps the pane's own header.
      expect(crown.flyout().querySelector(".notes-compact")).toBeNull();
      await userEvent.click(textarea);
      await userEvent.type(textarea, "Mine");
      // Leaving the flyout while editing keeps it open.
      await page.getByRole("button", { name: "Outside" }).hover();
      await new Promise((resolve) => setTimeout(resolve, CROWN_FLYOUT_CLOSE_DELAY_MS + 120));
      expect(crown.flyout().dataset.open).toBe("true");
      expect(textarea.value).toBe("Mine");

      await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
      await expect.poll(() => notesNode.node.documents.length).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(crown.island().dataset.mode).toBe("dot");

      // Focus leaving the editor lets the preview close.
      await page.getByRole("button", { name: "Outside" }).click();
      await expect.poll(() => crown.flyout().dataset.open).toBeUndefined();
    });
  });
});
