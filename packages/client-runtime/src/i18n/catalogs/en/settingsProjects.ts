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
  "common.saving": "Saving…",
  "common.thisNode": "This node",
  "common.useDeviceDefault": "Use device default",
  "common.resetToDefault": "Reset to default",
  "common.useDeviceDefaultFor": "Use device default for {setting}",
  "common.inherit": "Inherit",
  "defaults.title": "Project defaults",
  "defaults.description": "Used by new threads and worktrees in every project on this device.",
  "defaults.overrides": "Per-project overrides",
  "defaults.unsupported":
    "Update this device's Ryco server to configure inherited project defaults.",
  "defaults.saveFailed": "Could not save project defaults.",
  "defaults.reload": "Reload",
  "scope.label": "Project default scope",
  "scope.all": "All projects",
  "scope.removed": "Project removed",
  "model.title": "Initial model and effort",
  "model.description": "The model and reasoning effort new threads start with.",
  "model.name": "initial model",
  "worktreeRoot.title": "Worktree root",
  "worktreeRoot.description":
    "Where new worktrees are created. Use an absolute path or ~/; leave empty to use the default. Existing checkouts keep their paths.",
  "worktreeRoot.descriptionProject":
    "Where new worktrees are created. Use an absolute path or ~/; leave empty to inherit. Existing checkouts keep their paths.",
  "worktreeRoot.name": "worktree root",
  "worktreeRoot.inherited": "Inherited: {path}",
  "worktreeRoot.effective": "Effective: {path}",
  "worktreeRoot.managed": "Ryco-managed directory",
  "worktreeRoot.inheritPlaceholder": "Inherit device default",
  "worktreeRoot.inputLabel": "Worktree root directory",
  "worktreeRoot.saveFailed": "Could not save worktree root. Try again.",
  "submodules.title": "Worktree submodules",
  "submodules.description":
    "How new worktrees initialize submodules. Project overrides take precedence over repository configuration and the device default.",
  "submodules.ariaLabel": "Worktree submodule initialization",
  "submodules.unsupported":
    "This node does not support configurable submodules. Update the node to change this setting.",
  "submodules.inherit": "Use repository configuration when present, otherwise the device default.",
  "submodules.saveFailed": "Could not save submodule initialization. Try again.",
  "submodules.option.recursive.label": "Recursive",
  "submodules.option.recursive.description":
    "Initialize all submodules, including nested submodules.",
  "submodules.option.top-level.label": "Top-level only",
  "submodules.option.top-level.description":
    "Initialize direct submodules; leave nested submodules uninitialized.",
  "submodules.option.none.label": "None",
  "submodules.option.none.description":
    "Skip initialization; use a setup script or initialize manually.",
  "cleanup.title": "Cleanup suggestions",
  "cleanup.description":
    "Suggestions appear on each project's page under Workspaces, where a project can also change these. They always need your approval: running work, background tasks, open terminals, pinned threads and unfinished goals are never suggested, and nothing is removed because a pull request merged.",
  "cleanup.archive.title": "Suggest archiving inactive conversations",
  "cleanup.archive.description": "After this many days without activity.",
  "cleanup.archive.ariaLabel": "Inactive conversation suggestion",
  "cleanup.remove.title": "Suggest deleting finished workspaces",
  "cleanup.remove.description":
    "Once every conversation of a workspace has been archived this long. Nothing is deleted until you review it.",
  "cleanup.remove.ariaLabel": "Finished workspace suggestion",
  "cleanup.off": "Off",
  "cleanup.days": { one: "{count} day", other: "{count} days" },
  "cleanup.saveFailed": "Could not save suggestion settings",
  "cleanup.errorOccurred": "An error occurred.",
  "cleanup.hintProject": "This project · {values}",
  "cleanup.hintDevice": "Device setting · {values}",
  "cleanup.deviceOption": "Device setting ({days})",
  "cli.title": "Command line",
  "cli.command": "Terminal command",
  "cli.shadowed":
    "Another {name} at {path} runs first in a new terminal. Remove it to use this app's.",
  "cli.notInstalled":
    "Run `{name}` in any terminal (pairing, Hub, threads and more) against this app's node.",
  "cli.installed": "Installed at {path}. Open a new terminal to use it.",
  "cli.notOnPath":
    "Installed at {path}, which is not on your PATH yet. Add its folder to your PATH to run `{name}`.",
  "cli.readFailed": "Could not read the terminal command's state.",
  "cli.failed": "Something went wrong.",
  "cli.install": "Install",
  "cli.remove": "Remove",
  "cli.installAria": "Install the {name} command",
  "cli.removeAria": "Remove the {name} command",
  "threads.mode.resetName": "new threads",
  "threads.prefix.resetName": "worktree branch prefix",
  "threads.changeTypes.resetName": "change type branch names",
  "threads.continue.resetName": "continue after restart",
  "threads.baseDirectory.resetName": "add project base directory",
  "editor.resetName": "default editor",

  "workspaces.description":
    "The main checkout and its worktrees. The map shows them across every device, with their threads and the automations that run there.",
  "workspaces.newWorktree": "New worktree",
  "workspaces.none": "No worktrees yet",
  "workspaces.count": { one: "{count} worktree", other: "{count} worktrees" },
  "workspaces.archivedCount": { one: "{count} archived", other: "{count} archived" },
  "workspaces.needsCare": { one: "{count} needs care", other: "{count} need care" },
  "workspaces.emptyDescription":
    "Worktrees let threads work on several branches at once without touching the main checkout.",
  "workspaces.openMap": "Open map",
  "workspaces.archiveFailed": "Failed to archive “{title}”",
  "workspaces.suggestions.intro": "Suggested cleanup — nothing changes until you choose.",
  "workspaces.suggestions.allArchived": {
    one: "All {count} conversation archived {time}",
    other: "All {count} conversations archived {time}",
  },
  "workspaces.suggestions.delete": "Delete…",
  "workspaces.suggestions.inactiveSince": "Inactive since {time}",
  "workspaces.suggestions.archive": "Archive",
  "workspaces.disk.label": "On disk",
  "workspaces.disk.labelSize": "On disk · {size}",
  "workspaces.disk.measuring": "Measuring…",
  "workspaces.disk.listLabel": "Disk usage by workspace",
  "workspaces.disk.mainCheckout": "Main checkout",
  "workspaces.disk.workspace": "Workspace",
  "workspaces.disk.archived": "Archived",
  "workspaces.disk.unavailable": "Unavailable",
  "workspaces.disk.note":
    "The main checkout includes the repository’s Git data; worktrees count their own files.",
  "workspaces.disk.measured": "Measured {time}.",
  "workspaces.disk.measureAgain": "Measure again",
  "workspaces.followDevice.title": "Follow the device setting",
  "workspaces.followDevice.description": "Drop this project’s values and use the device’s again.",
  "workspaces.followDevice.action": "Use device setting",
});
