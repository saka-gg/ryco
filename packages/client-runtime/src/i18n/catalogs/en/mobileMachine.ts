/** The phone app's machine settings screens. */
import { defineMessages } from "../../messages.ts";

export const mobileMachineMessages = defineMessages("mobileMachine", {
  "machine.loading": "Loading settings…",
  "machine.notConnected": "Not connected",
  "machine.notConnectedDetail": "Connect this machine to see its settings.",
  "machine.default": "Default",
  "machine.none": "None",

  "work.writingStyle.default": "Standard",
  "work.writingStyle.defaultDescription": "Ryco's own concise style.",
  "work.writingStyle.repository": "Like the repository",
  "work.writingStyle.repositoryDescription": "Follows the repository's recent commits.",
  "work.writingStyle.conventional": "Conventional Commits",
  "work.writingStyle.conventionalDescription": "type(scope): summary.",
  "work.chats.title": "Chats",
  "work.chats.footer":
    "Chats without a project get a folder here. Empty folders are removed after the time you pick and come back when a chat needs one.",
  "work.chats.folder": "Chats folder",
  "work.chats.cleanup": "Remove empty folders",
  "work.chats.cleanupAfter": { one: "After {count} day", other: "After {count} days" },
  "work.chats.cleanupNever": "Never",
  "work.worktrees.title": "Worktrees",
  "work.worktrees.footer":
    "Where new worktrees are created and how their branches are named. Existing checkouts keep their paths.",
  "work.worktrees.root": "Worktree root",
  "work.worktrees.prefix": "Branch prefix",
  "work.worktrees.prefixTooLong": "At most {max} characters.",
  "work.worktrees.prefixInvalid": "Not a valid Git branch name.",
  "work.worktrees.changeType": "Change type in branch names",
  "work.worktrees.changeTypeDetail": "Names branches like ryco/fix/… or ryco/feat/….",
  "work.git.title": "Commits & pull requests",
  "work.git.footer":
    "Instructions are added to the prompt whenever a commit message or pull request text is generated, and take precedence over the style.",
  "work.git.writingStyle": "Writing style",
  "work.git.commitMessages": "Commit messages",
  "work.git.noInstructions": "No instructions",
  "work.git.commitPlaceholder": "e.g. Describe what changed, not file by file.",
  "work.git.pullRequests": "Pull requests",
  "work.git.pullRequestPlaceholder": "e.g. Plain language; add Before / After for UI changes.",
  "work.git.templates": "Pull request templates",
  "work.git.templatesDetail": "Fill generated descriptions from the repository's template.",
  "work.responses.footer": "How assistant text reaches every app while a reply streams.",
  "work.responses.showReplies": "Show replies",
  "work.limits.title": "Usage limits",
  "work.limits.footer":
    "Limits apply to the whole provider account. Every resumed thread re-reads its conversation, which on long Claude threads rebuilds the prompt cache at full input cost.",
  "work.limits.autoResume": "Resume after the limit resets",
  "work.limits.autoResumeDetail":
    "Sends “Continue where you left off.” at the reported reset time.",
  "work.limits.snooze": "Snooze limited threads",
  "work.limits.snoozeDetail": "Hides a stopped thread until the reset time.",
  "work.limits.handOff": "Switch accounts at a limit",
  "work.limits.handOffDetail":
    "Continues a stopped thread on another account of the same provider that has usage left. Never on a different provider.",
  "work.limits.avoid": "New threads skip limited accounts",
  "work.limits.avoidDetail":
    "Opens a new thread on another account or provider when its default model is out of usage.",
  "work.limits.usagePrices": "Usage prices",
  "work.limits.usagePricesProvider": "Provider prices",
  "work.limits.usagePricesCustom": { one: "{count} custom", other: "{count} custom" },
});
