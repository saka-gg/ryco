/**
 * What the phone app opens from a chat: the search in it, its agents, artifacts, pages, images and
 * forks. `words.*` are fixed labels the app reads once.
 */
import { defineMessages } from "../../messages.ts";

export const mobileThreadExtrasMessages = defineMessages("mobileThreadExtras", {
  "words.findInChat": "Find in chat",
  "words.previousMatch": "Previous match",
  "words.nextMatch": "Next match",
  "words.closeSearch": "Close search",
  "words.searchFailed": "Could not search the chat",
  "words.matchFailed": "Could not go to this match",
  "words.agents": "Agents",
  "words.opensChat": "Opens the chat",
  "words.expanded": "Expanded",
  "words.collapsed": "Collapsed",
  "words.artifacts": "Artifacts",
  "words.noArtifacts": "No artifacts",
  "words.olderArtifactsFailed": "Could not load older artifacts",
  "words.shareOrSave": "Share or save",
  "words.showInChat": "Show in chat",
  "words.openFailed": "Could not open the file",
  "words.close": "Close",
  "words.tryAgain": "Try again",
  "words.pageFailed": "This page could not be opened",
  "words.imageFailed": "This image could not be loaded.",
  "words.forkFromHere": "Fork from here",
  "words.forkFailed": "Could not fork the chat",
  "words.forkEditFailed": "Could not change that",
  "words.forkOtherName": "The fork has another name",
  "words.branchOrCommit": "Branch or commit",
  "find.position": "{index} of {total}",
  "find.positionOfMore": "{index} of {total} or more",
  "find.noneLoaded": "No results in the loaded messages",
  "find.searching": "Searching…",
  "find.none": "No results",

  "temporary.awayDue": "Due to go in {span}, by what this iPhone last heard",
  "temporary.awayOver": "Its time is up, by what this iPhone last heard",
  "temporary.awayClosed":
    "Goes ten minutes after this iPhone lost its machine, unless another device shows it",
  "temporary.awayHeld": "Its agent was busy when its machine was last here",
  "temporary.awayWaiting": "It was waiting for your answer when its machine was last here",
  "temporary.awayHint":
    "Its machine is away and decides alone. You can keep the chat once it is back.",
  "gone.temporaryTitle": "This temporary chat is gone",
  "gone.temporaryDetail": "Its machine deleted it, as it does with temporary chats.",
  "gone.title": "This chat no longer exists",
  "gone.detail": "It was deleted on its machine.",

  "draft.notSaved":
    "What you write here is not saved on this iPhone yet. It is lost if you close Ryco.",
  "fork.privateSource": "a private chat",

  "steer.pickup": "Picking this up at the next step",

  "conversation.unread":
    "This chat was not opened on this iPhone yet. It loads when {machine} is back.",
  "artifacts.empty": "Pages and files the agent publishes in this chat show up here.",
  "artifacts.older": "Load earlier artifacts",
  "artifacts.loading": "Looking further back…",
  "artifacts.failed": "Could not read further back. Tap to retry.",
  "artifacts.handedOver": "From another chat",
  "artifacts.page": "Page",
  "artifacts.more": "More for {name}",
  "page.loadFailed": "The machine did not answer, or it no longer has the page.",
  "parent.untitled": "Untitled task",
  "parent.delegated": "Started by {title}. Go back to it.",
  "parent.forked": "Forked from {title}. Go back to it.",
  "fork.name": "Name",
  "fork.namePlaceholder": "Named by the machine if empty",
  "fork.notNow": "The chat cannot be forked right now.",
  "fork.renameFailed": "The fork was created, but it could not be renamed.",
});
