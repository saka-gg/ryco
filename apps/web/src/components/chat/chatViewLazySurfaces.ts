import type { ComponentProps } from "react";

import { preloadableLazy, type PreloadableLazyComponent } from "../../lib/preloadableLazy";
import type { PullRequestThreadDialog } from "../PullRequestThreadDialog";
import type { ComposerCommandMenu } from "./ComposerCommandMenu";
import type { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ThreadMessageSearchBar } from "./ThreadMessageSearchBar";
import type { TranscriptSelectionActions } from "./TranscriptSelectionActions";

/*
 * Conditional ChatView surfaces kept out of the chat route's first-frame
 * graph. Each loads the first time ChatView wants it (`useLazyComponentReady`
 * gates the mount, so no Suspense fallback ever commits) and renders
 * synchronously from then on. The overview panel module also carries the
 * crown, the plan sidebar and the git action controls; drafts and empty
 * threads never load it. The worktree dialogs ChatView also opens this way are
 * shared with the sidebar: see `worktrees/lazyWorktreeDialogs`.
 */

export const LazyChatOverviewPanel = preloadableLazy(() =>
  import("./ChatOverviewPanel").then((module) => module.ChatOverviewPanelWithControls),
);

export const LazySideChatPanel = preloadableLazy(() =>
  import("../SideChatPanel").then((module) => module.SideChatPanel),
);

export const LazyContextHandoffInspectionPanel = preloadableLazy(() =>
  import("./ContextHandoffInspectionPanel").then((module) => module.ContextHandoffInspectionPanel),
);

export const LazyComputerBetaPreview = preloadableLazy(() =>
  import("./ComputerBetaPreview").then((module) => module.ComputerBetaPreview),
);

// Annotated through the component type: its props interface is module-private.
export const LazyExpandedImageDialog: PreloadableLazyComponent<
  ComponentProps<typeof ExpandedImageDialog>
> = preloadableLazy(() =>
  import("./ExpandedImageDialog").then((module) => module.ExpandedImageDialog),
);

export const LazyTableViewer = preloadableLazy(() =>
  import("./TableViewer").then((module) => module.TableViewer),
);

export const LazyPageViewer = preloadableLazy(() =>
  import("./PageViewer").then((module) => module.PageViewer),
);

/**
 * Wanted on every non-phone thread, but only ever shows cards once an Agent
 * Control request is pending: it loads right after the first frame instead of
 * with it.
 */
export const LazyAgentControlApprovals = preloadableLazy(() =>
  import("../agent-control/AgentControlApprovals").then((module) => module.AgentControlApprovals),
);

/**
 * What a selection in the transcript offers. Nothing shows until the reader selects text, so it
 * loads right after the first frame. Annotated: its props interface is module-private.
 */
export const LazyTranscriptSelectionActions: PreloadableLazyComponent<
  ComponentProps<typeof TranscriptSelectionActions>
> = preloadableLazy(() =>
  import("./TranscriptSelectionActions").then((module) => module.TranscriptSelectionActions),
);

/** The chat's own search, opened from the keyboard or the header. */
export const LazyThreadMessageSearchBar: PreloadableLazyComponent<
  ComponentProps<typeof ThreadMessageSearchBar>
> = preloadableLazy(() =>
  import("./ThreadMessageSearchBar").then((module) => module.ThreadMessageSearchBar),
);

/** Asks how far "Edit from here" or a turn's "Undo" goes. */
export const LazyCheckpointRevertChoiceDialog = preloadableLazy(() =>
  import("./CheckpointRevertChoiceDialog").then((module) => module.CheckpointRevertChoiceDialog),
);

/** Confirms a message a page wants to send: mounted by `useHtmlRenderMessages`. */
export const LazyHtmlRenderMessageConfirmation = preloadableLazy(() =>
  import("./HtmlRenderMessageConfirmation").then((module) => module.HtmlRenderMessageConfirmation),
);

/** The composer's `/`, `@`, `#` and skill menu: nothing shows until one of them is typed. */
export const LazyComposerCommandMenu: PreloadableLazyComponent<
  ComponentProps<typeof ComposerCommandMenu>
> = preloadableLazy(() =>
  import("./ComposerCommandMenu").then((module) => module.ComposerCommandMenu),
);

/** Picks a project on the device a hosted draft moves to. */
export const LazyDraftDeviceProjectDialog = preloadableLazy(() =>
  import("./DraftDeviceProjectDialog").then((module) => module.DraftDeviceProjectDialog),
);

/** The composer's stash list: loads on the first open of the stash badge. */
export const LazyComposerStashPicker = preloadableLazy(() =>
  import("./ComposerStashPicker").then((module) => module.ComposerStashPicker),
);

/**
 * The deck on the composer: what runs beside the turn, the queue and what needs the reader. An
 * idle chat has none of it, so it loads right after the first frame.
 */
export const LazyComposerDeck = preloadableLazy(() =>
  import("../composerDeck/deckSurfaces").then((module) => module.ComposerDeck),
);

/** What goes out with the message, above its text. In the deck's chunk. */
export const LazyComposerTray = preloadableLazy(() =>
  import("../composerDeck/deckSurfaces").then((module) => module.ComposerTray),
);

/** The composer while it listens. In the deck's chunk. */
export const LazyDictationRow = preloadableLazy(() =>
  import("../composerDeck/deckSurfaces").then((module) => module.DictationRow),
);

/** The phone tier's list of queued messages; elsewhere they are on the deck. */
export const LazyComposerQueuedMessages = preloadableLazy(() =>
  import("./ComposerQueuedMessages").then((module) => module.ComposerQueuedMessages),
);

// Annotated through the component type: its props interface is module-private.
export const LazyPullRequestThreadDialog: PreloadableLazyComponent<
  ComponentProps<typeof PullRequestThreadDialog>
> = preloadableLazy(() =>
  import("../PullRequestThreadDialog").then((module) => module.PullRequestThreadDialog),
);
