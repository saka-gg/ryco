import "../../index.css";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ComputerBetaState,
  type ComputerBetaUpdate,
  type DesktopBridge,
  type EnvironmentApi,
} from "@ryco/contracts";
import type { ServerSettingsPatch } from "@ryco/contracts/settings";
import { DEFAULT_COMPUTER_INSTRUCTIONS } from "@ryco/shared/computerInstructions";

const LOCAL = EnvironmentId.make("local-mac");
vi.mock("../../computerUse/localComputer", () => ({
  useLocalComputerEnvironmentId: () => LOCAL,
}));

import { __setEnvironmentApiOverrideForTests } from "../../environmentApi";
import { useSharingModeStore } from "../../sharingMode";
import { selectEnvironmentState, useStore } from "../../store";
import { ComputerBetaSettings } from "./ComputerBetaSettings";

const previous = window.desktopBridge;
afterEach(() => {
  if (previous) window.desktopBridge = previous;
  else delete window.desktopBridge;
});

type Permission = "granted" | "denied" | "not-determined";
function fixture(options: {
  accessibility?: Permission;
  screenRecording?: Permission;
  inputMonitoring?: Permission;
  defaultEnabled?: boolean;
  agentControl?: boolean;
  staleGrant?: boolean;
  movedToHelper?: boolean;
  appDisplayName?: string;
  approvedApps?: ComputerBetaState["approvedApps"];
  approvedCuaThreadIds?: readonly string[];
}) {
  const permissions = {
    accessibility: options.accessibility ?? "granted",
    screenRecording: options.screenRecording ?? "granted",
    inputMonitoring: options.inputMonitoring ?? "granted",
  };
  const build = (defaultEnabled: boolean): ComputerBetaState => ({
    supported: true,
    preferences: { defaultEnabled, autoPreview: true, previewSize: "compact", cursorColor: null },
    permissions: {
      platform: "macos",
      supported: true,
      enabled: false,
      status: "ready",
      shortcut: null,
      accessibilityPermission: permissions.accessibility,
      inputMonitoringPermission: permissions.inputMonitoring,
      screenRecordingPermission: permissions.screenRecording,
      message: null,
      appDisplayName: options.appDisplayName ?? "Ryco",
    },
    inputMonitorReady: true,
    setup: {
      missing: (["accessibility", "screenRecording"] as const).filter(
        (key) => permissions[key] !== "granted",
      ),
      escapeStop: permissions.inputMonitoring === "granted",
      staleGrant: options.staleGrant ?? false,
      ...(options.movedToHelper ? { movedToHelper: true } : {}),
    },
    approvedApps: options.approvedApps ?? [],
    approvedCuaThreadIds: options.approvedCuaThreadIds ?? [],
    error: null,
  });
  let state = build(options.defaultEnabled ?? false);
  const listeners = new Set<(event: ComputerBetaUpdate) => void>();
  const turnOn = vi.fn(async () => {
    state = build(true);
    return state;
  });
  const setPreferences = vi.fn(async (preferences: ComputerBetaState["preferences"]) => {
    state = { ...state, preferences };
    return state;
  });
  const setupPermission = vi.fn(async () => state);
  const revokeApp = vi.fn(async (key: string) => {
    state = { ...state, approvedApps: state.approvedApps.filter((app) => app.key !== key) };
    return state;
  });
  const revokeCuaThread = vi.fn(async (threadId: string) => {
    state = {
      ...state,
      approvedCuaThreadIds: state.approvedCuaThreadIds?.filter((id) => id !== threadId) ?? [],
    };
    return state;
  });
  const prepare = vi.fn(async () => null);
  const getHistory = vi.fn(async () => ({
    entries: [],
    nextCursor: null,
    truncated: false,
    status: "available" as const,
  }));
  const openPrivacyPane = vi.fn(async () => {});
  const exportPrivacyProfile = vi.fn(async () => "com.example.Editor");
  const restartApp = vi.fn(async () => {});
  const setup = vi.fn(async () => state);
  const checkPermissions = vi.fn(async () => state);
  window.desktopBridge = {
    restartApp,
    computerBeta: {
      openPrivacyPane,
      exportPrivacyProfile,
      getState: async () => state,
      checkPermissions,
      setPreferences,
      setup,
      turnOn,
      setupPermission,
      revokeApp,
      revokeCuaThread,
      prepare,
      setPreview: async () => {},
      stopTask: async () => {},
      getHistory,
      onUpdate: (listener: (event: ComputerBetaUpdate) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  } as unknown as DesktopBridge;
  let agentControl = options.agentControl ?? true;
  let computerInstructions = { enabled: true, cua: "", guarded: "" };
  const settings = () => ({ agentControl: { enabled: agentControl }, computerInstructions });
  const updateSettings = vi.fn(async (patch: ServerSettingsPatch) => {
    if (patch.agentControl?.enabled !== undefined) agentControl = patch.agentControl.enabled;
    computerInstructions = { ...computerInstructions, ...patch.computerInstructions };
    return settings();
  });
  __setEnvironmentApiOverrideForTests(LOCAL, {
    server: {
      getSettings: async () => settings(),
      updateSettings,
    },
  } as unknown as EnvironmentApi);
  return {
    openPrivacyPane,
    exportPrivacyProfile,
    turnOn,
    checkPermissions,
    setup,
    setPreferences,
    setupPermission,
    revokeApp,
    revokeCuaThread,
    prepare,
    getHistory,
    restartApp,
    updateSettings,
  };
}

it("turns on with one button, including Agent Control, and never sends a task", async () => {
  const f = fixture({
    accessibility: "denied",
    screenRecording: "not-determined",
    inputMonitoring: "denied",
    agentControl: false,
  });
  const view = await render(<ComputerBetaSettings />);
  await expect.element(view.getByText(/turns on Agent Control/)).toBeVisible();
  await view.getByRole("button", { name: "Turn on Computer Use" }).click();
  await vi.waitFor(() => expect(f.turnOn).toHaveBeenCalledOnce());
  expect(f.updateSettings).toHaveBeenCalledWith({ agentControl: { enabled: true } });
  expect(f.prepare).not.toHaveBeenCalled();
  // Setup is still waiting on macOS: the button now continues it.
  await expect.element(view.getByRole("button", { name: "Continue setup" })).toBeVisible();
  await expect.element(view.getByRole("button", { name: "Fix Accessibility" })).toBeVisible();
  await view.getByRole("button", { name: "Fix Screen Recording" }).click();
  expect(f.setupPermission).toHaveBeenCalledWith("screenRecording");
  await view.getByRole("button", { name: "Turn on Input Monitoring" }).click();
  expect(f.setupPermission).toHaveBeenLastCalledWith("inputMonitoring");
  await expect
    .element(view.getByText(/Without Input Monitoring, agents stay in the background/))
    .toBeVisible();
});

it("shows Computer Use on with live permission badges and a per-app list to revoke", async () => {
  const f = fixture({
    defaultEnabled: true,
    approvedApps: [
      { key: "safari", name: "Safari", allowedAt: "2026-11-06T00:00:00.000Z" },
      { key: "notes", name: "Notes", allowedAt: "2026-11-06T00:00:00.000Z" },
    ],
  });
  const view = await render(<ComputerBetaSettings />);
  await expect
    .element(view.getByRole("switch", { name: "Use Computer Use in every chat" }))
    .toBeChecked();
  expect(document.querySelectorAll('[data-permission-status="granted"]')).toHaveLength(3);
  await expect
    .element(view.getByRole("button", { name: "Fix Accessibility" }))
    .not.toBeInTheDocument();
  await view.getByRole("button", { name: "Remove Safari" }).click();
  expect(f.revokeApp).toHaveBeenCalledWith("safari");
  await expect.element(view.getByRole("button", { name: "Remove Safari" })).not.toBeInTheDocument();
  await expect.element(view.getByRole("button", { name: "Remove Notes" })).toBeVisible();
  const background = view.getByRole("switch", { name: "Background only" });
  await expect.element(background).not.toBeChecked();
  await background.click();
  expect(f.setPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({ defaultEnabled: true, backgroundOnly: true }),
  );
  await expect.element(background).toBeChecked();
  // Turning it off leaves Agent Control alone.
  await view.getByRole("switch", { name: "Use Computer Use in every chat" }).click();
  expect(f.setPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({ defaultEnabled: false }),
  );
  expect(f.updateSettings).not.toHaveBeenCalled();
  await expect
    .element(view.getByRole("switch", { name: "Use Computer Use in every chat" }))
    .not.toBeChecked();
  expect(f.getHistory).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Load recent actions" }).click();
  expect(f.getHistory).toHaveBeenCalledOnce();
});

it("edits, resets and turns off the instructions agents get", async () => {
  const f = fixture({ defaultEnabled: true });
  const view = await render(<ComputerBetaSettings />);
  await view.getByText("Edit instructions").click();
  const text = view.getByRole("textbox", { name: "Full Access and Auto chats" });
  await expect.element(text).toHaveValue(DEFAULT_COMPUTER_INSTRUCTIONS.cua);
  await text.fill("Only use Safari.");
  await view.getByRole("button", { name: "Save: Full Access and Auto chats" }).click();
  expect(f.updateSettings).toHaveBeenLastCalledWith({
    computerInstructions: { cua: "Only use Safari." },
  });
  await view.getByRole("button", { name: "Reset to default: Full Access and Auto chats" }).click();
  expect(f.updateSettings).toHaveBeenLastCalledWith({ computerInstructions: { cua: "" } });
  await expect.element(text).toHaveValue(DEFAULT_COMPUTER_INSTRUCTIONS.cua);
  await view.getByRole("switch", { name: "Instructions for agents" }).click();
  expect(f.updateSettings).toHaveBeenLastCalledWith({ computerInstructions: { enabled: false } });
  await expect.element(view.getByText("Edit instructions")).not.toBeInTheDocument();
});

it("keeps Codex on its own Computer Use until switched on", async () => {
  const f = fixture({ defaultEnabled: true });
  const view = await render(<ComputerBetaSettings />);
  const codex = view.getByRole("switch", { name: "Also in every Codex chat" });
  await expect.element(codex).not.toBeChecked();
  await codex.click();
  expect(f.setPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({ defaultEnabled: true, codexDefaultEnabled: true }),
  );
});

it("removes Auto approvals by local chat, even if a title is unavailable", async () => {
  const id = ThreadId.make("local-chat");
  const f = fixture({ approvedCuaThreadIds: [id, "deleted"] });
  const previous = useStore.getState().environmentStateById;
  const sharing = useSharingModeStore.getState();
  const now = new Date().toISOString();
  useStore.setState({
    environmentStateById: {
      [LOCAL]: {
        ...selectEnvironmentState(useStore.getState(), LOCAL),
        sidebarThreadSummaryById: {
          [id]: {
            id,
            shellDetail: "archived-stub",
            environmentId: LOCAL,
            projectId: ProjectId.make("project"),
            title: "Check invoices",
            temporary: {
              since: now,
              rule: { afterMinutes: 60, onClose: false, onSettle: false },
            },
            createdAt: now,
            updatedAt: now,
            archivedAt: now,
            branch: null,
            worktreeId: null,
            worktreePath: null,
            latestUserMessageAt: null,
            lineage: null,
          },
        },
      },
    },
  });
  try {
    const view = await render(<ComputerBetaSettings />);
    const heading = view.getByText("Saved Cua Driver approvals");
    await expect.element(heading).toBeVisible();
    await expect.element(view.getByText(/Auto asks once per task/)).toBeVisible();
    const local = view.getByRole("button", { name: "Remove Check invoices" });
    await expect.element(local).toBeVisible();
    useSharingModeStore.setState({ manual: true });
    await expect.element(local).not.toBeInTheDocument();
    await expect.element(view.getByText("Check invoices")).not.toBeInTheDocument();
    await view.getByRole("button", { name: "Remove Chat local-chat" }).click();
    expect(f.revokeCuaThread).toHaveBeenCalledWith(id);
    await expect.element(view.getByText("Chat local-chat")).not.toBeInTheDocument();
    await view.getByRole("button", { name: "Remove Chat deleted" }).click();
    expect(f.revokeCuaThread).toHaveBeenLastCalledWith("deleted");
    await expect.element(heading).not.toBeInTheDocument();
    expect(f.revokeApp).not.toHaveBeenCalled();
  } finally {
    useSharingModeStore.setState(sharing);
    useStore.setState({ environmentStateById: previous });
  }
});

it("checks the permissions when it opens", async () => {
  const f = fixture({ defaultEnabled: true });
  const view = await render(<ComputerBetaSettings />);
  await vi.waitFor(() => expect(f.checkPermissions).toHaveBeenCalledOnce());
  await expect
    .element(view.getByRole("switch", { name: "Use Computer Use in every chat" }))
    .toBeChecked();
});

it("explains a stale grant after an update and offers Quit & Reopen", async () => {
  const f = fixture({ defaultEnabled: true, accessibility: "denied", staleGrant: true });
  const view = await render(<ComputerBetaSettings />);
  await expect.element(view.getByText("macOS may still list an older Ryco")).toBeVisible();
  await view.getByRole("button", { name: "Quit & Reopen" }).click();
  expect(f.restartApp).toHaveBeenCalledOnce();
});

it("explains once that Computer Use moved to its own helper app", async () => {
  const f = fixture({
    defaultEnabled: true,
    accessibility: "denied",
    movedToHelper: true,
    appDisplayName: "Ryco Computer Use",
  });
  const view = await render(<ComputerBetaSettings />);
  await expect.element(view.getByText("Computer Use now runs as Ryco Computer Use")).toBeVisible();
  await expect.element(view.getByText(/Granted to Ryco Computer Use/)).toBeVisible();
  await expect.element(view.getByText(/may still list an older/)).not.toBeInTheDocument();
  await view.getByRole("button", { name: "Set up" }).click();
  // It guides the permissions only; it does not turn Computer Use on for every chat.
  expect(f.setup).toHaveBeenCalledOnce();
  expect(f.turnOn).not.toHaveBeenCalled();
});

it("warns when Agent Control was turned off after setup", async () => {
  const f = fixture({ defaultEnabled: true, agentControl: false });
  const view = await render(<ComputerBetaSettings />);
  await expect
    .element(view.getByText("Agent Control is off, so agents can't use the computer."))
    .toBeVisible();
  await view.getByRole("button", { name: "Turn on Agent Control" }).click();
  expect(f.updateSettings).toHaveBeenCalledWith({ agentControl: { enabled: true } });
  await expect
    .element(view.getByText("Agent Control is off, so agents can't use the computer."))
    .not.toBeInTheDocument();
});

it("only exports explicitly selected managed permissions and never changes local grants", async () => {
  const f = fixture({ defaultEnabled: true });
  const view = await render(<ComputerBetaSettings />);
  await view.getByText("Choose permissions to preapprove").click();
  const save = view.getByRole("button", { name: "Choose app and export…" });
  await expect.element(save).toBeDisabled();
  await view.getByRole("switch", { name: "Contacts" }).click();
  await view.getByRole("switch", { name: "Automation" }).click();
  await view.getByRole("switch", { name: "Contacts" }).click();
  expect(f.exportPrivacyProfile).not.toHaveBeenCalled();
  await save.click();
  expect(f.exportPrivacyProfile).toHaveBeenCalledWith(["AppleEvents"]);
  await expect.element(view.getByText(/Exported the profile for com.example.Editor/)).toBeVisible();
  expect(f.setPreferences).not.toHaveBeenCalled();
  expect(f.setupPermission).not.toHaveBeenCalled();
});

it("opens personal Mac privacy panes without requiring a driver version switch", async () => {
  const f = fixture({ defaultEnabled: true });
  const view = await render(<ComputerBetaSettings />);
  await expect.element(view.getByRole("switch", { name: /Cua Driver/i })).not.toBeInTheDocument();
  await view.getByRole("button", { name: "Automation", exact: true }).click();
  expect(f.openPrivacyPane).toHaveBeenCalledWith("AppleEvents");
  expect(f.exportPrivacyProfile).not.toHaveBeenCalled();
  await view.getByRole("switch", { name: "Background only" }).click();
  expect(f.setPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({ backgroundOnly: true }),
  );
});
