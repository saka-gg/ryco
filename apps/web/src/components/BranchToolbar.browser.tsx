import "../index.css";
import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

/*
 * The toolbar's intent preload: hovering or focusing the terminal toggle
 * fetches the drawer's chunk (code only, never a PTY). The stores and the
 * heavy child selectors are stubbed; only the toolbar's own wiring is under
 * test.
 */
const { loadThreadTerminalDrawer, ids } = vi.hoisted(() => ({
  loadThreadTerminalDrawer: vi.fn(() => Promise.resolve()),
  ids: {
    environmentId: "environment-branch-toolbar",
    projectId: "project-branch-toolbar",
    threadId: "thread-branch-toolbar",
  },
}));

const ENVIRONMENT_ID = EnvironmentId.make(ids.environmentId);
const THREAD_ID = ThreadId.make(ids.threadId);
const DRAFT_ID = "draft-branch-toolbar" as NonNullable<
  ComponentProps<typeof BranchToolbar>["draftId"]
>;

vi.mock("../workspacePanelPreload", () => ({ loadThreadTerminalDrawer }));
// The execution target label's module reaches the draft and environment stores;
// the toolbar only needs its text here.
vi.mock("./chat/ExecutionTargetSelect", () => ({
  ExecutionTargetLabel: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../store", () => ({
  useStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock("../storeSelectors", () => ({
  createThreadStructureSelectorByRef: () => () => undefined,
  createProjectSelectorByRef: () => () => ({
    id: ids.projectId,
    environmentId: ids.environmentId,
    name: "Demo project",
  }),
}));
vi.mock("../composerDraftStore", async () => {
  // The real module's other exports (the `DraftId` brand) with the store stubbed.
  const composer = await import("@ryco/client-runtime/state/composer");
  const draft = {
    environmentId: ids.environmentId,
    projectId: ids.projectId,
    threadId: ids.threadId,
    worktreePath: null,
    envMode: "worktree",
  };
  const state = {
    getDraftSession: () => draft,
    getDraftThreadByRef: () => draft,
    setDraftThreadContext: () => undefined,
  };
  return {
    ...composer,
    useComposerDraftStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});
vi.mock("./BranchToolbarBranchSelector", () => ({ BranchToolbarBranchSelector: () => null }));
vi.mock("./BranchToolbarEnvironmentSelector", () => ({
  BranchToolbarEnvironmentSelector: () => null,
}));
vi.mock("./BranchToolbarEnvModeSelector", () => ({ BranchToolbarEnvModeSelector: () => null }));
vi.mock("./ProjectSwitcher", () => ({ ProjectSwitcher: () => null }));

import { BranchToolbar } from "./BranchToolbar";
import "../index.css";
import "./composerDeck/composerLow.css";

function Toolbar(props: {
  readonly terminalOpen: boolean;
  readonly threadId?: ThreadId;
  readonly device?: string;
}) {
  return (
    <BranchToolbar
      environmentId={ENVIRONMENT_ID}
      threadId={props.threadId ?? THREAD_ID}
      draftId={DRAFT_ID}
      envLocked={false}
      terminalAvailable
      terminalOpen={props.terminalOpen}
      terminalToggleShortcutLabel={null}
      onToggleTerminal={() => undefined}
      terminalCount={1}
      runningTerminalCount={0}
      device={props.device ? { environmentId: ENVIRONMENT_ID, label: props.device } : undefined}
    />
  );
}

describe("BranchToolbar intent preloads", () => {
  afterEach(() => {
    loadThreadTerminalDrawer.mockClear();
  });

  it("fetches the terminal drawer's chunk on hover and focus while the drawer is closed", async () => {
    const screen = await render(<Toolbar terminalOpen={false} />);
    try {
      const toggle = page.getByRole("button", { name: "Toggle terminal drawer" });
      await toggle.hover();
      await vi.waitFor(() => expect(loadThreadTerminalDrawer).toHaveBeenCalled());

      loadThreadTerminalDrawer.mockClear();
      (toggle.element() as HTMLElement).focus();
      expect(loadThreadTerminalDrawer).toHaveBeenCalledOnce();
    } finally {
      await screen.unmount();
    }
  });

  it("does not preload the drawer once it is open", async () => {
    const screen = await render(<Toolbar terminalOpen />);
    try {
      const toggle = page.getByRole("button", { name: "Toggle terminal drawer" });
      await toggle.hover();
      (toggle.element() as HTMLElement).focus();
      await userEvent.unhover(toggle);
      expect(loadThreadTerminalDrawer).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });
});

it("eases to its new width when one of its parts changes", async () => {
  const other = ThreadId.make("thread-branch-toolbar-other");
  const screen = await render(<Toolbar terminalOpen={false} device="Mini" />);
  try {
    const capsule = page.getByTestId("composer-env").element() as HTMLElement;
    const width = () => capsule.getBoundingClientRect().width;
    const durations = () =>
      capsule.getAnimations().map((move) => move.effect?.getTiming().duration);
    const frames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame);
    };
    // Its font may still come in.
    await document.fonts.ready;
    await vi.waitFor(() => expect(durations()).toEqual([]));
    const before = width();
    await screen.rerender(<Toolbar terminalOpen={false} device="The studio" />);
    await vi.waitFor(() => expect(durations()).toEqual([380]));
    await vi.waitFor(() => expect(durations()).toEqual([]));
    expect(width()).toBeGreaterThan(before + 10);

    // Another thread's row is there at once, also over a move that is still running.
    await screen.rerender(<Toolbar terminalOpen={false} device="Mini" />);
    await vi.waitFor(() => expect(durations()).toEqual([380]));
    await screen.rerender(<Toolbar terminalOpen={false} device="The laptop" threadId={other} />);
    for (let frame = 0; frame < 4; frame += 1) {
      expect(durations()).toEqual([]);
      await frames(1);
    }

    // The room around it having changed first does not take the next move away.
    capsule.parentElement!.parentElement!.style.width = "390px";
    await frames(4);
    expect(durations()).toEqual([]);
    await screen.rerender(<Toolbar terminalOpen={false} device="Mini" threadId={other} />);
    await vi.waitFor(() => expect(durations()).toEqual([380]));
  } finally {
    await screen.unmount();
  }
});
