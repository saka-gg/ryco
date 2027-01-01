import "../../index.css";

import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ServerConfig,
  ThreadId,
} from "@ryco/contracts";
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import type { SidebarThreadSummary } from "@ryco/client-runtime/state/threads";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import {
  __resetClientSettingsPersistenceForTests,
  getClientSettingsSnapshot,
  replaceClientSettingsSnapshot,
  setClientSettingsHydrated,
} from "../../hooks/clientSettingsStore";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { selectEnvironmentState, useStore } from "../../store";
import { fakeEnvironmentApi } from "../../../test/fakeEnvironmentApi";
import { NewThreadContextBar } from "../chat/NewThreadContextBar";
import { TemporaryRuleFields } from "./TemporaryRulePanel";
import { TemporaryChatBadge, TemporaryChatBar, TemporaryDraftPill } from "./temporaryChatSurfaces";

const environmentId = EnvironmentId.make("environment-temporary");
const threadId = ThreadId.make("thread-temporary");
const ref = { environmentId, threadId };
const dispatch = vi.fn(async (_command: unknown) => ({ sequence: 1 }));
const HOUR: TemporaryThreadRule = { afterMinutes: 60, onClose: false, onSettle: false };

function seed(temporary = true) {
  const summary: SidebarThreadSummary = {
    id: threadId,
    environmentId,
    projectId: ProjectId.make("project"),
    title: "Gift ideas",
    interactionMode: "default",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    session: null,
    createdAt: new Date().toISOString(),
    archivedAt: null,
    latestTurn: null,
    branch: null,
    worktreePath: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...(temporary ? { temporary: { rule: HOUR, since: new Date().toISOString() } } : {}),
  };
  useStore.setState({
    activeEnvironmentId: environmentId,
    environmentStateById: {
      [environmentId]: {
        ...selectEnvironmentState(useStore.getState(), null),
        threadIds: [threadId],
        sidebarThreadSummaryById: { [threadId]: summary },
      },
    },
  });
}

beforeEach(() => {
  setClientSettingsHydrated(true);
  replaceClientSettingsSnapshot(DEFAULT_CLIENT_SETTINGS);
  dispatch.mockClear();
  __setEnvironmentApiOverrideForTests(
    environmentId,
    fakeEnvironmentApi({ orchestration: { dispatchCommand: dispatch } }),
  );
});

afterEach(async () => {
  await cleanup();
  __resetClientSettingsPersistenceForTests();
  __resetEnvironmentApiOverridesForTests();
  useSavedEnvironmentRuntimeStore.getState().clear(environmentId);
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
});

function Fields(props: { readonly onChange: (rule: TemporaryThreadRule) => void }) {
  const [rule, setRule] = useState(HOUR);
  return (
    <TemporaryRuleFields
      rule={rule}
      onChange={(next) => {
        setRule(next);
        props.onChange(next);
      }}
    />
  );
}

function draft() {
  const draftId = DraftId.make("draft-temporary");
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId(
      "project",
      { environmentId, projectId: ProjectId.make("project") },
      draftId,
      { envMode: "local" },
    );
  return draftId;
}
const ruleOf = (draftId: DraftId) =>
  useComposerDraftStore.getState().getDraftSession(draftId)?.temporary;

it("writes a custom time once it is typed, never a digit of it", async () => {
  const onChange = vi.fn();
  await render(<Fields onChange={onChange} />);
  await page.getByRole("combobox", { name: "Without activity for" }).click();
  await page.getByRole("option", { name: "Custom…" }).click();
  const amount = page.getByRole("spinbutton", { name: "Amount" });
  await amount.fill("15");
  expect(onChange).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ ...HOUR, afterMinutes: 900 }));
  await page.getByRole("combobox", { name: "Unit" }).click();
  await page.getByRole("option", { name: "Minutes" }).click();
  await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ ...HOUR, afterMinutes: 15 }));
  // No time at all: the one that holds comes back.
  await amount.fill("");
  await userEvent.keyboard("{Enter}");
  await expect.element(amount).toHaveValue(15);
  expect(onChange).toHaveBeenCalledTimes(2);
});

it("says so when nothing deletes the chat by itself", async () => {
  const onChange = vi.fn();
  await render(<Fields onChange={onChange} />);
  await page.getByRole("combobox", { name: "Without activity for" }).click();
  await page.getByRole("option", { name: "Never for that" }).click();
  await expect.element(page.getByText(/^Nothing deletes it by itself/)).toBeVisible();
  await page.getByRole("switch", { name: /When I close it/ }).click();
  expect(onChange).toHaveBeenLastCalledWith({ afterMinutes: null, onClose: true, onSettle: false });
  await expect.element(page.getByText(/^Nothing deletes it by itself/)).not.toBeInTheDocument();
});

it("shows when an open chat goes, and keeps it", async () => {
  seed();
  await render(<TemporaryChatBar threadRef={ref} />);
  await expect.element(page.getByText(/Deleted in 60 minutes/).last()).toBeVisible();
  await page.getByRole("button", { name: "Keep this chat" }).click();
  await vi.waitFor(() =>
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "thread.temporary.set", threadId, rule: null }),
    ),
  );
});

it("changes the rule of an open chat, and shows nothing on an ordinary one", async () => {
  seed();
  const screen = await render(<TemporaryChatBadge threadRef={ref} />);
  await page.getByRole("button", { name: /Temporary chat/ }).click();
  await page.getByRole("switch", { name: /When I settle it/ }).click();
  await vi.waitFor(() =>
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.temporary.set",
        threadId,
        rule: { ...HOUR, onSettle: true },
      }),
    ),
  );
  seed(false);
  await vi.waitFor(() => expect(screen.container.textContent).toBe(""));
});

it("turns a new chat temporary and back with one press each", async () => {
  const draftId = draft();
  const onClosed = vi.fn();
  useSavedEnvironmentRuntimeStore.getState().patch(environmentId, {
    serverConfig: {
      environment: { environmentId, capabilities: { temporaryThreads: true } },
      providers: [] as ServerConfig["providers"],
    } as ServerConfig,
  });
  await render(
    <NewThreadContextBar
      draftId={draftId}
      worktreeAvailable
      envLocked={false}
      executionTargets={[]}
      executionEnvironmentId={environmentId}
      executionTargetLocked={false}
      onExecutionTargetChange={undefined}
      onComposerFocusRequest={onClosed}
    />,
  );
  const worktree = page.getByRole("button", { name: "New worktree" });
  await worktree.click();
  await expect.element(worktree).toHaveAttribute("aria-pressed", "true");
  const pill = page.getByRole("button", { name: "Temporary chat" });
  await expect.element(pill).toHaveAttribute("aria-pressed", "false");
  await pill.click();
  await expect.element(pill).toHaveAttribute("aria-pressed", "true");
  await expect.element(worktree).not.toBeInTheDocument();
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.envMode).toBe("local");
  expect(ruleOf(draftId)).toEqual(HOUR);
  // Nothing opens: the press is the whole of it.
  expect(page.getByRole("combobox").query()).toBeNull();
  await pill.click();
  await expect.element(pill).toHaveAttribute("aria-pressed", "false");
  await expect.element(worktree).toHaveAttribute("aria-pressed", "false");
  expect(ruleOf(draftId)).toBeUndefined();
  expect(onClosed).toHaveBeenCalledTimes(3);
});

it("opens when new ones are deleted on a right-click, for this chat and the next", async () => {
  const draftId = draft();
  await render(
    <TemporaryDraftPill draftId={draftId} environmentId={environmentId} disabled={false} />,
  );
  const pill = page.getByRole("button", { name: "Temporary chat" });
  await pill.click({ button: "right" });
  const onClose = page.getByRole("switch", { name: /When I close it/ });
  await onClose.click();
  // Choosing when does not turn it on.
  await expect.element(pill).toHaveAttribute("aria-pressed", "false");
  expect(getClientSettingsSnapshot().temporaryChatRule).toEqual({ ...HOUR, onClose: true });
  await userEvent.keyboard("{Escape}");
  await expect.element(onClose).not.toBeInTheDocument();

  await pill.click();
  expect(ruleOf(draftId)).toEqual({ ...HOUR, onClose: true });
  await pill.click({ button: "right" });
  await page.getByRole("switch", { name: /When I settle it/ }).click();
  await vi.waitFor(() =>
    expect(ruleOf(draftId)).toEqual({ ...HOUR, onClose: true, onSettle: true }),
  );
});
