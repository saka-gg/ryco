import type { ThreadHeaderModel } from "./threadHeaderModel.ts";

/**
 * The thread header's one ⋯ menu: everything the old header buttons (Review, Files, Terminal)
 * and the old "Task details" sheet offered, as a native menu. iOS: one "Workspace" submenu with
 * every workspace tool, then the chat and state groups inline with one "More" submenu for rare
 * items, so the menu fits on a phone screen. Android menus have no inline groups, so there it is
 * one list (`flattenThreadHeaderMenu`). The title pill opens the context sheet for what is read
 * rather than done (machine, project, branch, status, cache, delegated chats).
 */
export type ThreadHeaderMenuActionId =
  | "files"
  | "find-in-files"
  | "terminal"
  | "scripts"
  | "servers"
  | "device"
  | "devices"
  | "source-control"
  | "notes"
  | "review"
  | "pull-request"
  | "find"
  | "artifacts"
  | "side-chat"
  | "fork"
  | "rename"
  | "turn-into-project"
  | "continue-elsewhere"
  | "copy-project"
  | "add-task"
  | "copy-reference"
  | "copy-task-id"
  | "stop"
  | "stop-session"
  | "compact"
  | "keep-temporary"
  | "settlement"
  | "archive"
  | "delete";

export interface ThreadHeaderMenuAction {
  readonly id: ThreadHeaderMenuActionId;
  readonly title: string;
  /** An SF Symbol name. */
  readonly icon: string;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}

export interface ThreadHeaderMenuSection {
  readonly id: "workspace" | "chat" | "state";
  readonly actions: ReadonlyArray<ThreadHeaderMenuAction>;
  /**
   * Rarer actions behind one "More" row at the end of the group, so the menu fits on a phone
   * screen without scrolling (a scrolled menu hides its last rows).
   */
  readonly more?: ReadonlyArray<ThreadHeaderMenuAction>;
  /**
   * The whole group sits behind one row with this title and SF Symbol (iOS). The workspace tools
   * do: there are many of them, and the menu must fit on a phone screen without scrolling.
   */
  readonly collapsed?: { readonly title: string; readonly icon: string };
}

/** The "More" row's title and SF Symbol. */
export const THREAD_HEADER_MORE_TITLE = "More";
export const THREAD_HEADER_MORE_ICON = "ellipsis.circle";

export interface ThreadHeaderMenuInput {
  readonly model: ThreadHeaderModel;
  /** The thread's project has a checkout the source-control screen reads. */
  readonly sourceControlAvailable: boolean;
  /** The Terminal item's note: "Command running · 2 sessions", or null. */
  readonly terminalSubtitle?: string | null;
  /** A simulator or emulator is attached to the thread. */
  readonly deviceAvailable: boolean;
  /** The workspace tools the node and the thread can run; each shows only when true. */
  readonly tools?: {
    readonly findInFiles: boolean;
    readonly scripts: boolean;
    readonly servers: boolean;
    readonly notes: boolean;
    readonly devices: boolean;
  };
  /** The composer has a model a side question could ask. */
  readonly sideChatAvailable: boolean;
  /** A reply can be forked right now (the latest forkable one). */
  readonly forkAvailable: boolean;
  /** The thread is loaded, so its messages can be searched ("Find in chat"). */
  readonly findAvailable?: boolean;
  /** The thread is loaded, so a task can link to it ("Add to Tasks"). */
  readonly addTaskAvailable: boolean;
  /** The thread is a chat without a project, which can become one ("Turn into project"). */
  readonly promoteChatAvailable?: boolean;
  /**
   * "Continue on another computer…" is offered (the thread is loaded), disabled with the reason
   * while the thread can't move (`continueElsewhereBlockedReason`).
   */
  readonly continueElsewhere?: { readonly title: string; readonly blockedReason: string | null };
  /** The thread's project has a checkout another machine can take a copy of. */
  readonly copyProject?: { readonly title: string } | null;
  /**
   * No turn runs but the provider session is still up (`listThreadLifecycleActions`): Stop
   * session ends it and keeps the conversation.
   */
  readonly sessionStoppable?: boolean;
  /** The chat is temporary: Keep makes it an ordinary one. */
  readonly temporary?: boolean;
  /** A rename, stop, archive and the like cannot be sent now (busy, cached or offline). */
  readonly busy: boolean;
}

export function buildThreadHeaderMenu(
  input: ThreadHeaderMenuInput,
): ReadonlyArray<ThreadHeaderMenuSection> {
  const { model, busy } = input;
  const workspace: ThreadHeaderMenuAction[] = [];
  if (model.filesVisible) workspace.push({ id: "files", title: "Files", icon: "folder" });
  if (model.terminalVisible) {
    workspace.push({
      id: "terminal",
      title: "Terminal",
      icon: "apple.terminal",
      ...(input.terminalSubtitle ? { subtitle: input.terminalSubtitle } : {}),
    });
  }
  if (input.deviceAvailable) workspace.push({ id: "device", title: "Device", icon: "iphone" });
  if (input.sourceControlAvailable) {
    workspace.push({
      id: "source-control",
      title: "Source control",
      icon: "arrow.triangle.branch",
    });
  }
  if (model.reviewVisible) {
    workspace.push({
      id: "review",
      title: "Review changes",
      icon: "doc.text.magnifyingglass",
      disabled: busy,
    });
  }
  if (model.pullRequestNumber !== null) {
    workspace.push({
      id: "pull-request",
      title: `Pull request #${model.pullRequestNumber}`,
      icon: "arrow.triangle.pull",
    });
  }

  // The node's workspace tools, in the same Workspace submenu.
  if (input.tools?.findInFiles) {
    workspace.push({ id: "find-in-files", title: "Find in files", icon: "text.magnifyingglass" });
  }
  if (input.tools?.scripts) workspace.push({ id: "scripts", title: "Run script", icon: "play" });
  if (input.tools?.servers) {
    workspace.push({ id: "servers", title: "Servers & preview", icon: "safari" });
  }
  if (input.tools?.notes) workspace.push({ id: "notes", title: "Notes", icon: "note.text" });
  if (input.tools?.devices) {
    workspace.push({ id: "devices", title: "Simulators", icon: "iphone.gen3" });
  }

  const chat: ThreadHeaderMenuAction[] = [];
  if (input.findAvailable) {
    chat.push({ id: "find", title: "Find in chat", icon: "magnifyingglass" });
  }
  if (input.sideChatAvailable) {
    chat.push({ id: "side-chat", title: "Side chat", icon: "bubble.left.and.bubble.right" });
  }
  if (input.forkAvailable) {
    chat.push({ id: "fork", title: "Fork from latest reply", icon: "arrow.triangle.branch" });
  }
  chat.push({ id: "rename", title: "Rename…", icon: "pencil", disabled: busy });
  if (input.temporary) {
    chat.push({ id: "keep-temporary", title: "Keep this chat", icon: "bookmark", disabled: busy });
  }
  if (input.promoteChatAvailable) {
    chat.push({
      id: "turn-into-project",
      title: "Turn into project…",
      icon: "folder.badge.plus",
      disabled: busy,
    });
  }
  // Rarer actions, behind "More" at the end of the menu.
  const more: ThreadHeaderMenuAction[] = [];
  if (input.findAvailable) more.push({ id: "artifacts", title: "Artifacts", icon: "square.stack" });
  if (input.continueElsewhere) {
    const blocked = input.continueElsewhere.blockedReason;
    more.push({
      id: "continue-elsewhere",
      title: input.continueElsewhere.title,
      icon: "desktopcomputer",
      ...(blocked !== null ? { subtitle: blocked } : {}),
      disabled: busy || blocked !== null,
    });
  }
  if (input.copyProject) {
    more.push({ id: "copy-project", title: input.copyProject.title, icon: "square.on.square" });
  }
  if (input.addTaskAvailable) {
    more.push({ id: "add-task", title: "Add to Tasks", icon: "checklist" });
  }
  more.push(
    model.copyReference.kind === "pull-request"
      ? { id: "copy-reference", title: "Copy pull request link", icon: "link" }
      : { id: "copy-reference", title: "Copy task ID", icon: "doc.on.doc" },
  );
  if (model.copyReference.kind === "pull-request") {
    more.push({ id: "copy-task-id", title: "Copy task ID", icon: "doc.on.doc" });
  }

  const state: ThreadHeaderMenuAction[] = [];
  const turnRunning = model.moreActions.includes("stop");
  if (turnRunning) {
    state.push({
      id: "stop",
      title: "Stop current turn",
      icon: "stop.circle",
      destructive: true,
      disabled: busy,
    });
  }
  if (!turnRunning && input.sessionStoppable) {
    more.push({ id: "stop-session", title: "Stop session", icon: "power", disabled: busy });
  }
  if (model.compactAction) {
    more.push({
      id: "compact",
      title: model.compactAction.label,
      icon: "arrow.down.right.and.arrow.up.left",
      // Why it can't run; what it does is in its name.
      ...(model.compactAction.disabled ? { subtitle: model.compactAction.detail } : {}),
      disabled: busy || model.compactAction.disabled,
    });
  }
  if (model.settlementAction) {
    state.push({
      id: "settlement",
      title: model.settlementAction.label,
      icon: model.settlementAction.kind === "settle" ? "checkmark.circle" : "arrow.uturn.backward",
      ...(model.settlementAction.disabled ? { subtitle: model.settlementAction.detail } : {}),
      disabled: busy || model.settlementAction.disabled,
    });
  }
  const archive = model.moreActions.includes("archive");
  state.push({
    id: "archive",
    title: archive ? "Archive" : "Restore",
    icon: archive ? "archivebox" : "arrow.uturn.backward",
    ...(turnRunning ? { subtitle: "Stop the current turn first." } : {}),
    destructive: archive,
    disabled: busy || turnRunning,
  });
  more.push({ id: "delete", title: "Delete…", icon: "trash", destructive: true, disabled: busy });

  const sections: ThreadHeaderMenuSection[] = [];
  if (workspace.length > 0) {
    sections.push({
      id: "workspace",
      actions: workspace,
      collapsed: { title: "Workspace", icon: "folder" },
    });
  }
  sections.push({ id: "chat", actions: chat });
  sections.push({ id: "state", actions: state, more });
  return sections;
}

/**
 * The menu as one list, for Android. `@react-native-menu/menu` ignores `displayInline` there and
 * turns every group into a submenu, which with an empty title reads as a blank row; Android's
 * popup menu has no inline groups to begin with, so the groups are concatenated in order, each
 * group's "More" rows after it.
 */
export function flattenThreadHeaderMenu(
  sections: ReadonlyArray<ThreadHeaderMenuSection>,
): ReadonlyArray<ThreadHeaderMenuAction> {
  return sections.flatMap((section) => [...section.actions, ...(section.more ?? [])]);
}

/** The title a rename saves: trimmed, or null when it is empty or unchanged (nothing to send). */
export function resolveThreadRename(current: string, value: string | undefined): string | null {
  const title = value?.trim() ?? "";
  return title.length === 0 || title === current ? null : title;
}
