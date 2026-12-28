import "../../index.css";

import {
  DEFAULT_CLIENT_SETTINGS,
  type EnvironmentApi,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@ryco/contracts";
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import type { EnvironmentState, SidebarThreadSummary } from "@ryco/client-runtime/state/threads";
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
  replaceClientSettingsSnapshot,
  setClientSettingsHydrated,
} from "../../hooks/clientSettingsStore";
import { useStore } from "../../store";
import { TemporaryRuleFields } from "./TemporaryRulePanel";
import { TemporaryChatBadge, TemporaryChatBar } from "./temporaryChatSurfaces";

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
        threadIds: [threadId],
        sidebarThreadSummaryById: { [threadId]: summary },
        threadShellById: {},
      } as unknown as EnvironmentState,
    },
  });
}

beforeEach(() => {
  setClientSettingsHydrated(true);
  replaceClientSettingsSnapshot(DEFAULT_CLIENT_SETTINGS);
  dispatch.mockClear();
  __setEnvironmentApiOverrideForTests(environmentId, {
    orchestration: { dispatchCommand: dispatch },
  } as unknown as EnvironmentApi);
});

afterEach(async () => {
  await cleanup();
  __resetClientSettingsPersistenceForTests();
  __resetEnvironmentApiOverridesForTests();
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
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
  await expect.element(page.getByRole("status")).toHaveTextContent("Nothing deletes it by itself");
  await page.getByRole("switch", { name: /When I close it/ }).click();
  expect(onChange).toHaveBeenLastCalledWith({ afterMinutes: null, onClose: true, onSettle: false });
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
});

it("shows when an open chat goes, and keeps it", async () => {
  seed();
  await render(<TemporaryChatBar threadRef={ref} />);
  await expect
    .element(page.getByRole("group", { name: "Temporary chat" }))
    .toHaveTextContent("Deleted in 60 minutes");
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
