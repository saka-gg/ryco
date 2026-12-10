/** Settings → Projects & worktrees: project defaults, worktrees, lifecycle and where projects open. */
import { defineMessages } from "../../messages.ts";

export const settingsProjectsMessages = defineMessages("settingsProjects", {
  "editor.title": "Default editor",
  "editor.description":
    "Pin which editor opens directories and files. Auto uses your last selection from the Open menu.",
  "editor.noneInstalled":
    "No installed editors detected. Install a supported IDE to pick a default.",
  "editor.auto": "Auto (last used)",
  "threads.title": "Projects & threads",
  "threads.mode.name": "Default thread mode",
  "threads.mode.description": "Pick the default workspace mode for newly created draft threads.",
  "threads.mode.local": "Local",
  "threads.mode.worktree": "New worktree",
  "threads.prefix.name": "Worktree branch prefix",
  "threads.prefix.description":
    "Prefix for generated branches on this device. Use a Git namespace such as team/agent, without a trailing slash. Leave empty for no prefix. Existing branches keep their names.",
  "threads.prefix.invalidTitle": "Invalid worktree branch prefix",
  "threads.prefix.invalidDescription":
    "Use a valid Git namespace of up to 128 characters without a trailing slash, or leave it empty.",
  "threads.changeTypes.name": "Name worktree branches by change type",
  "threads.changeTypes.description":
    "Generated worktree branches start with the kind of change, such as fix/ or feat/, instead of the prefix. The prefix still names a new worktree's temporary branch until its first message is named.",
  "threads.continue.name": "Continue threads automatically after a restart",
  "threads.continue.description":
    "When Ryco restarts while an agent is working, send “Continue where you left off.” automatically. Threads you stopped, threads waiting for your approval, and restarts more than 30 minutes later are not continued.",
  "threads.baseDirectory.name": "Add project base directory",
  "threads.baseDirectory.description":
    'Leave empty to use "~/" when the Add Project browser opens.',
});
