import "../../index.css";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@ryco/contracts";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import {
  __resetClientSettingsPersistenceForTests,
  replaceClientSettingsSnapshot,
  setClientSettingsHydrated,
} from "../../hooks/clientSettingsStore";
import { setSharingMode, useSharingModeStore } from "../../sharingMode";
import { useStore, type EnvironmentState } from "../../store";
import { PaneThreadAvailability } from "./ChatPanes";

const ENV_ID = EnvironmentId.make("sharing-test");
const PROJECT = ProjectId.make("project");
const PRIVATE = ThreadId.make("private");
const NOW_ISO = "2026-12-01T10:00:00.000Z";
const ref = { environmentId: ENV_ID, threadId: PRIVATE };

function environmentState(tags: ReadonlyArray<string>): EnvironmentState {
  return {
    projectIds: [],
    projectById: {},
    worktreeIds: [],
    worktreeIdsByProjectId: {},
    worktreeById: {},
    threadIds: [PRIVATE],
    threadIdsByProjectId: { [PROJECT]: [PRIVATE] },
    threadShellById: {
      [PRIVATE]: {
        id: PRIVATE,
        environmentId: ENV_ID,
        codexThreadId: null,
        projectId: PROJECT,
        title: "Salary talk",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        error: null,
        createdAt: NOW_ISO,
        archivedAt: null,
        branch: null,
        worktreePath: null,
      },
    },
    threadSessionById: { [PRIVATE]: null },
    threadTurnStateById: {},
    messageIdsByThreadId: {},
    messageByThreadId: {},
    pendingMessagesByThreadId: {},
    activityIdsByThreadId: {},
    activityByThreadId: {},
    proposedPlanIdsByThreadId: {},
    proposedPlanByThreadId: {},
    turnDiffIdsByThreadId: {},
    turnDiffSummaryByThreadId: {},
    threadHistoryByThreadId: {},
    threadHistoryLoadByThreadId: {},
    sidebarThreadSummaryById: {
      [PRIVATE]: {
        id: PRIVATE,
        environmentId: ENV_ID,
        projectId: PROJECT,
        title: "Salary talk",
        interactionMode: "default",
        session: null,
        createdAt: NOW_ISO,
        archivedAt: null,
        latestTurn: null,
        branch: null,
        worktreePath: null,
        latestUserMessageAt: NOW_ISO,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        tags,
      },
    },
    bootstrapComplete: true,
  };
}

function seed(tags: ReadonlyArray<string>) {
  useStore.setState({
    activeEnvironmentId: ENV_ID,
    environmentStateById: { [ENV_ID]: environmentState(tags) },
  });
}

async function mount() {
  await render(
    <PaneThreadAvailability threadRef={ref}>
      <div data-testid="conversation">Salary talk conversation</div>
    </PaneThreadAvailability>,
  );
}

beforeEach(() => {
  // Settings another file saved in this origin's storage must not replace the ones set here.
  setClientSettingsHydrated(true);
  replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, privateThreadTags: ["personal"] });
});

afterEach(async () => {
  await cleanup();
  setSharingMode(false);
  __resetClientSettingsPersistenceForTests();
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
});

it("covers a private thread while sharing until it is shown anyway", async () => {
  seed(["Personal"]);
  setSharingMode(true);
  await mount();
  await expect
    .element(page.getByText("This thread has a tag you hide while sharing your screen."))
    .toBeVisible();
  expect(document.querySelector('[data-testid="conversation"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Salary talk");

  await page.getByRole("button", { name: "Show anyway" }).click();
  await expect.element(page.getByTestId("conversation")).toBeVisible();

  // A reveal lasts one sharing session: the next one covers the thread again.
  setSharingMode(false);
  expect(useSharingModeStore.getState().revealedThreadKeys.size).toBe(0);
  setSharingMode(true);
  await expect
    .element(page.getByText("This thread has a tag you hide while sharing your screen."))
    .toBeVisible();

  await page.getByRole("button", { name: "Turn off sharing mode" }).click();
  await expect.element(page.getByTestId("conversation")).toBeVisible();
  expect(useSharingModeStore.getState().manual).toBe(false);
});

it("shows a thread without a private tag while sharing", async () => {
  seed(["Work"]);
  setSharingMode(true);
  await mount();
  await expect.element(page.getByTestId("conversation")).toBeVisible();
});

it("shows a private thread when sharing mode is off", async () => {
  seed(["personal"]);
  await mount();
  await expect.element(page.getByTestId("conversation")).toBeVisible();
});
