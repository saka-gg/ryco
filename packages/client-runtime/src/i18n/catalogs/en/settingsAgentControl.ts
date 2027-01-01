/**
 * Settings → Agent Control: local clients, agent tools, MCP installations and integrations,
 * delegation limits, the Linear connection, and where a device's Computer use lives.
 *
 * Capability grants are keyed by their `AGENT_CONTROL_CAPABILITIES` name
 * (`capability.externalListProjects.label`), installation and integration states by their
 * contract ids, so the shared helpers in `state/settings` keep their English for mobile.
 */
import { defineMessages } from "../../messages.ts";

export const settingsAgentControlMessages = defineMessages("settingsAgentControl", {
  "common.refresh": "Refresh",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.edit": "Edit",
  "common.on": "On",
  "common.off": "Off",
  "error.unknown": "An error occurred.",
  "error.requestFailed": "The request failed.",
  "topology.unproven": "Ryco could not prove a direct loopback-only topology.",

  "computerUse.title": "Computer Use",
  "computerUse.loading": "Loading device integrations…",
  "computerUse.permissionsTitle": "Device permissions",
  "computerUse.thisDevice": "this device",
  "computerUse.needsDesktop": "Computer use needs the Ryco desktop app on {device}.",
  "computerUse.openOnDevice":
    "To enable screen recording, accessibility, or computer use on {device}, open the Ryco desktop app on {device} and use Settings → Devices → {device} → Computer use. Operating system permissions must be approved on that device.",

  "agentControl.title": "Agent Control",
  "agentControl.description":
    "Private tools for every agent, including visual replies (inline HTML pages). Ryco sessions receive the tools automatically. Connect supported standalone provider profiles with one click. Routine private-session actions run directly; destructive and security-sensitive changes require approval.",
  "agentControl.enable": "Enable Agent Control",
  "agentControl.enabledDescription":
    "Ryco-managed sessions receive Agent Control from their next message, including threads that are already open, without changing the provider's global MCP configuration.",
  "agentControl.disabledDescription":
    "Agent Control is unavailable to Ryco sessions and external clients.",
  "manual.title": "Use Ryco in another app (MCP)",
  "manual.description":
    "Connect Codex, Claude Desktop or another MCP client to this machine locally or over SSH. Choose what it can read and which changes it can request.",
  "capability.externalReadSettings.label": "Read machine defaults",
  "capability.externalReadSettings.description":
    "See streaming, update and worktree defaults. Credentials, paths and command lines stay private.",
  "capability.externalCreateWorktree.label": "Request new worktrees",
  "capability.externalCreateWorktree.description":
    "Create a branch and checkout after approval, without starting an agent or running project setup.",
  "preset.read": "Read only",
  "preset.supervised": "Read and request work",
  "preset.help":
    "Both presets share thread messages, project preferences, workspace paths, Git status and machine defaults. Requesting work adds tasks and new worktrees, each subject to your approval.",
  "preset.customize": "Customize permissions ({count})",
  "setup.machine": "Connect to {machine}",
  "setup.manual":
    "Pair manually with a one-time code instead of saving the credential on the Ryco machine",
  "setup.local": "Same machine",
  "setup.remote": "Another machine via SSH",
  "setup.example": "user@build-mac",
  "setup.host": "SSH alias or user@host for the Ryco machine",
  "setup.sshHelp":
    "Use a trusted Mac or Linux host you can already reach without a password prompt from the client machine. The credential stays on the Ryco host.",
  "setup.invalid": "Enter a host alias or user@host without spaces, ports or options.",
  "setup.codex":
    "Add this section to ~/.codex/config.toml on the machine running Codex. Keep existing entries and use a unique server name. Restart Codex.",
  "setup.claude-desktop":
    "In Claude Desktop, open Settings → Developer → Edit Config. Merge this entry into mcpServers, save, then fully quit and reopen Claude Desktop.",
  "setup.claude-code":
    "Merge this server into your project's .mcp.json, approve the server in Claude Code and restart the session. Keep machine-specific paths private.",
  "setup.generic-mcp":
    "Merge this entry into the client's MCP server configuration, then restart the client.",
  "setup.test": "Ask the app which Ryco machine and projects it can see.",
  "manual.show": "Show",
  "manual.hide": "Hide",

  "hubApps.title": "Connected apps",
  "hubApps.description":
    "Assistants such as ChatGPT and Claude that you connected on your Hub. They work here without Agent Control being on for Ryco's own agents.",
  "hubApps.needsHub":
    "Apps such as ChatGPT and Claude reach a device through your Hub. Link {device} to your Ryco account first.",
  "hubApps.enable": "Let connected apps use {device}",
  "hubApps.enableDescription":
    "They can read and start threads here, within the access you gave each one on the Hub. The Hub and the app's provider can read what passes.",
  "hubApps.runWith": "Threads run with",
  "hubApps.runWithDescription":
    "The most a thread from an app may do here without asking, whatever the Hub allows.",
  "hubApps.askFirst": "Ask me first",
  "hubApps.askFirstDescription":
    "Every change an app asks for waits until you approve it here, whatever the Hub says.",
  "hubApps.commands": "Commands",
  "hubApps.commandsDescription":
    'Whether an app you gave "Run commands" on the Hub may run terminal commands on this device. They run in a terminal of a thread, where you can watch and stop them. The command and what it prints pass through the Hub and go to the assistant\'s provider.',
  "hubApps.commandsAtOnceHint":
    "Commands still ask you first: running at once also needs Full access above, and Ask me first off.",
  "hubApps.commands.off": "Not allowed",
  "hubApps.commands.ask": "Ask me each time",
  "hubApps.commands.run": "Run at once",
  "hubApps.none": "No app has used this device yet.",
  "hubApps.usedHere":
    "Apps that used this device. One you disconnected on the Hub stays listed until you forget it.",
  "hubApps.neverUsed": "Not used yet",
  "hubApps.lastUsed": "Last used {when}",
  "hubApps.blocked": "Blocked",
  "hubApps.block": "Block",
  "hubApps.unblock": "Unblock",
  "hubApps.forget": "Forget",
  "hubApps.forgetLabel": "Forget {name}",
  "hubApps.forgetHint": "Takes it off this list until it uses this device again.",
  "hubApps.blockLabel": "Block {name}",
  "hubApps.unblockLabel": "Unblock {name}",
  "hubApps.refreshLabel": "Refresh connected apps",
  "hubApps.changeFailed": "Could not change {name}",

  "delegation.title": "Delegation limits",
  "delegation.description":
    "Stop agents from delegating without end. A chat you start can hand work to tasks, and tasks can hand work on in turn. These limits apply to new requests; tasks already created keep running.",
  "delegation.depthTitle": "How deep tasks can go",
  "delegation.depthDescription":
    "Levels of tasks below the chat that started them. A task at the last level gets no delegation tools.",
  "delegation.tasksTitle": "Tasks per chat",
  "delegation.tasksDescription":
    "How many tasks one chat and everything it delegated may create in all, finished and archived ones included.",
  "delegation.concurrentTitle": "Concurrent tasks on this machine",
  "delegation.concurrentDescription":
    "Limit automatic starts across all local chats that delegate work. Running tasks keep going. You can manually resume a task above the limit.",
  "delegation.noLimit": "No limit",
  "delegation.oneLevel": "1 level: tasks can't delegate",
  "delegation.levels": { one: "{count} level", other: "{count} levels" },
  "delegation.tasks": { one: "{count} task", other: "{count} tasks" },

  "client.generic-mcp": "Generic MCP",
  "capability.externalListProjects.label": "List allowed projects",
  "capability.externalListProjects.description":
    "Discover only projects inside this integration's scope.",
  "capability.externalCreateTask.label": "Request tasks",
  "capability.externalCreateTask.description": "Submit one task to Ryco's normal approval queue.",
  "capability.externalReadTask.label": "Read own tasks",
  "capability.externalReadTask.description":
    "Read or wait only for tasks created by this integration.",
  "capability.externalReadAutomations.label": "Read automations",
  "capability.externalReadAutomations.description":
    "Read bounded schedules and run outcomes inside the selected project scope.",
  "capability.externalManageAutomations.label": "Request automations",
  "capability.externalManageAutomations.description":
    "Propose schedule changes; each due run still requires separate approval.",
  "capability.externalReadActivity.label": "Read activity",
  "capability.externalReadActivity.description":
    "Read bounded payload-free project and provider event summaries.",
  "capability.externalReadDiagnostics.label": "Read diagnostics",
  "capability.externalReadDiagnostics.description":
    "Read redacted count-only health summaries for allowed projects, and provider usage limits.",
  "capability.externalReadThreads.label": "Read threads",
  "capability.externalReadThreads.description":
    "List, search, read, wait on, and inspect threads in allowed projects. Terminal output stays private.",
  "capability.externalReadReviews.label": "Read reviews",
  "capability.externalReadReviews.description":
    "Read checkpoint diffs and review history for threads in allowed projects.",
  "capability.externalReadFiles.label": "Read workspace files",
  "capability.externalReadFiles.description":
    "Read any text file in a thread's workspace or worktree, including local configuration.",
  "capability.externalReadWorkspaces.label": "Read projects and workspaces",
  "capability.externalReadWorkspaces.description":
    "Read project preferences, workspace paths, and Git status without changing them.",
  "capability.externalControlThreads.label": "Request thread control",
  "capability.externalControlThreads.description":
    "Propose messages, interrupts, and thread updates in allowed projects; each request needs approval.",
  "capability.externalManageWorkspaces.label": "Request workspace changes",
  "capability.externalManageWorkspaces.description":
    "Propose archiving, restoring, or deleting workspaces in allowed projects; each request needs approval.",
  "capability.externalSharedCheckout.label": "Request shared checkout",
  "capability.externalSharedCheckout.description":
    "May request the local checkout; each request still needs approval.",
  "capability.externalFullAccess.label": "Request full access",
  "capability.externalFullAccess.description":
    "May request a full-access runtime; each request still needs approval.",

  "form.nameRequired": "A display name is required.",
  "form.projectIdsRequired": "Enter at least one project ID for selected-project scope.",
  "form.rateLimitPositive": "Rate limit must be a positive whole number.",
  "form.rateLimitMax": "Rate limit can be at most {max} requests per minute.",
  "form.activeLimitPositive": "Active-task limit must be a positive whole number.",
  "form.activeLimitMax": "Active-task limit can be at most {max}.",
  "form.displayName": "Display name",
  "form.displayNamePlaceholder": "Local Codex",
  "form.client": "Client",
  "form.scope": "Project scope",
  "form.scopeAll": "All current and future projects",
  "form.scopeAllDescription": "The client can discover every project on this local Ryco instance.",
  "form.scopeSelected": "Selected projects",
  "form.projectIdsLabel": "Selected project IDs",
  "form.projectIdsHelp": "Comma-separated stable project IDs. Unknown IDs remain inaccessible.",
  "form.capabilities": "Capability grants",
  "form.expires": "Expires",
  "form.expiresHelp": "Empty means no expiry.",
  "form.rateLimit": "Requests per minute",
  "form.activeLimit": "Concurrent active tasks",

  "integration.never": "Never",
  "integration.status.revoked": "Revoked",
  "integration.status.expired": "Expired",
  "integration.status.paired": "Paired",
  "integration.status.pairing": "Pairing",
  "integration.status.unpaired": "Unpaired",
  "integration.title": "External integrations",
  "integration.description":
    "Pair a local MCP client with a revocable identity. Every task request waits in Ryco for explicit user approval before a thread is created.",
  "integration.refreshLabel": "Refresh integrations",
  "integration.new": "New integration",
  "integration.unavailableTitle": "Local pairing is unavailable",
  "integration.unavailableDetail":
    "{reason} Use an explicit loopback bind with Tailscale Serve off. With Hub, the machine owner must also set RYCO_LOCAL_MCP_WITH_HUB=1 before starting Ryco.",
  "integration.reviewSavedGrants":
    "Before changing this machine’s policy, review saved project scopes and permissions. Existing unexpired integrations may become usable again; revoke any you no longer trust. Ryco will not change this policy from this screen.",
  "integration.createAndPair": "Create and pair",
  "integration.emptyTitle": "No external integrations",
  "integration.emptyDescription": "Create one to pair an MCP client Ryco can't detect on its own.",
  "integration.closeEditor": "Close editor",
  "integration.pairAgain": "Pair again",
  "integration.revoke": "Revoke",
  "integration.deleteLabel": "Delete {name}",
  "integration.deleteConfirm": "Delete {name}? This cannot be undone.",
  "integration.saveChanges": "Save changes",
  "integration.scope": "Project scope",
  "integration.limits": "Limits",
  "integration.limitsValue": "{rate}/minute · {active}/{max} active",
  "integration.expiry": "Expiry",
  "integration.lastUsed": "Last used",
  "integration.capabilities": "Capabilities",
  "integration.toast.loadFailed": "Failed to load external integrations",
  "integration.toast.createFailed": "Failed to create integration",
  "integration.toast.updateFailed": "Failed to update integration",
  "integration.toast.resumeFailed": "Failed to resume pairing",
  "integration.toast.revokeFailed": "Failed to revoke integration",
  "integration.toast.deleteFailed": "Failed to delete integration",
  "pairing.title": "Finish pairing locally",
  "pairing.description":
    "Pairing code expires {expires}. The code is shown only for this ceremony; the generated MCP configuration never contains it.",
  "pairing.copyCode": "Copy code",
  "pairing.codeGone":
    "The pairing code is no longer displayed. Choose Pair again to generate a new one.",
  "pairing.runCommand": "Run this bridge command, then enter the code",
  "pairing.copyCommand": "Copy pairing command",
  "pairing.configuration": "MCP configuration",
  "pairing.copyConfiguration": "Copy configuration",

  "automatic.title": "Automatic inside Ryco",
  "automatic.description":
    "Supported sessions started by Ryco receive Agent Control automatically. There is nothing to install in those provider profiles.",
  "automatic.loading": "Loading providers…",
  "automatic.emptyTitle": "No provider instances",
  "automatic.emptyDescription": "No configured provider instances were found.",
  "automatic.status.automatic": "Automatic",
  "automatic.status.automaticDescription": "Available in every new Ryco-managed session.",
  "automatic.status.unavailable": "Unavailable",
  "automatic.status.unavailableDescription":
    "This provider does not expose automatic Agent Control yet.",
  "automatic.status.disabled": "Disabled",
  "automatic.status.disabledDescription": "This provider instance is disabled.",

  "install.title": "Connect an installed provider",
  "install.description":
    "Ryco detects local provider profiles and writes their native MCP configuration. The default grants project listing and task request/read access, limited to 60 requests per minute and one active task. Every task still requires approval.",
  "install.refreshLabel": "Refresh Agent Control providers",
  "install.unavailableTitle": "Local installation is unavailable",
  "install.notAvailableTitle": "Not available here",
  "install.notAvailableDescription":
    "This Ryco environment does not expose provider MCP installation yet.",
  "install.noProfilesTitle": "No installable profiles",
  "install.noProfilesDescription": "Configure a supported provider instance first, then refresh.",
  "install.instances": {
    one: "{count} configured provider instance",
    other: "{count} configured provider instances",
  },
  "install.serverName": "MCP name {name}",
  "install.status.notConnected": "Not connected",
  "install.status.connected": "Connected",
  "install.status.repairNeeded": "Needs repair",
  "install.status.disconnected": "Disconnected",
  "install.status.disconnecting": "Disconnecting",
  "install.status.connecting": "Connecting",
  "install.repair": "Repair",
  "install.disconnect": "Disconnect",
  "install.close": "Close",
  "install.customize": "Customize",
  "install.connect": "Connect",
  "install.preserved":
    "Ryco left this provider's MCP entry untouched because it had been edited after installation.",
  "install.customizeHelp":
    "Customize the credential scope and limits before Ryco installs it. The provider profile is fixed to this detected workspace.",
  "install.connectCustom": "Connect with these permissions",
  "install.toast.loadFailed": "Failed to load Agent Control providers",
  "install.toast.connected": "{provider} connected",
  "install.toast.connectedDescription":
    "The credential was stored locally and was not shown to the browser.",
  "install.toast.connectFailed": "Failed to connect {provider}",
  "install.toast.repaired": "{provider} repaired",
  "install.toast.repairFailed": "Failed to repair {provider}",
  "install.disconnectConfirm": "Disconnect Agent Control from {provider}?",
  "install.toast.disconnected": "{provider} disconnected",
  "install.toast.disconnectFailed": "Failed to disconnect {provider}",

  "tools.envReferenceHint":
    "Use {example} to read a value from the environment instead of storing it. Sensitive values are kept in this device's secret store and never shown again.",
  "tools.envTitle": "Environment variables",
  "tools.headersTitle": "HTTP headers",
  "tools.addVariable": "Add",
  "tools.envNameLabel": "Environment variable {index} name",
  "tools.envValueLabel": "Environment variable {index} value",
  "tools.headerNameLabel": "HTTP header {index} name",
  "tools.headerValueLabel": "HTTP header {index} value",
  "tools.storedSecretPlaceholder": "Stored secret - enter a new value to replace",
  "tools.sensitive": "Sensitive",
  "tools.removeEnv": "Remove variable {name}",
  "tools.removeHeader": "Remove header {name}",
  "tools.dialogAddTitle": "Add Ryco server",
  "tools.dialogEditTitle": "Edit Ryco server",
  "tools.dialogDescription":
    "Ryco adds this server to every thread whose provider can take it. Projects and threads can turn it off.",
  "tools.fieldName": "Name",
  "tools.fieldTransport": "Transport",
  "tools.fieldCommand": "Command",
  "tools.fieldArgs": "Arguments",
  "tools.fieldArgsHelp": "One argument per line.",
  "tools.fieldUrl": "URL",
  "tools.onForNewThreads": "On for new threads",
  "tools.saveFailed": "Could not save the server.",
  "tools.title": "Ryco servers (added to every thread)",
  "tools.descriptionShort":
    "Ryco adds these to each thread's session, next to each provider's own servers.",
  "tools.description":
    "Ryco adds these to each thread's session, next to each provider's own servers. Projects and threads can turn each one off.",
  "tools.unsupportedTitle": "Ryco servers and skills",
  "tools.unsupportedDescription":
    "Update this device's Ryco server to add servers and hide skills for every thread.",
  "tools.removeConfirm": "Remove the Ryco server “{name}”? Its stored secrets are deleted too.",
  "tools.removeFailed": "Could not remove the server",
  "tools.updateFailed": "Could not update the server",
  "tools.add": "Add server",
  "tools.emptyTitle": "No Ryco servers",
  "tools.emptyDescription": "Add a command or URL server once, and every thread gets it.",
  "tools.removeLabel": "Remove {name}",
  "tools.onLabel": "{name} on for new threads",
  "skills.title": "Skills",
  "skills.description":
    "Skills hidden from every agent on this device. Projects and threads can turn one back on.",
  "skills.showAgain": "Show again",
  "skills.showAgainLabel": "Show {name} again",
  "skills.placeholder": "Skill name",
  "skills.inputLabel": "Skill to hide",
  "skills.hide": "Hide skill",
  "skills.updateFailed": "Could not update hidden skills",
  "support.title": "Where they apply",
  "support.description":
    "Each provider gets Ryco's servers and skill switches only where it can take them per thread.",
  "support.session": "Per thread",
  "support.unsupported": "Not applied",
  "support.servers": "Servers: {scope}",
  "support.serversCommandsOnly": "Servers: {scope} (commands only)",
  "support.skills": "Skills: {scope}",
  "support.note.cursor":
    "Grok Build gets URL servers only when its agent advertises them, and has no way to hide one skill.",
  "support.note.acpRegistry":
    "ACP agents get URL servers only when they advertise them, and have no way to hide one skill.",
  "support.note.opencode":
    "OpenCode's MCP servers and skills are configured per directory and shared by every thread there, so Ryco adds none.",
  "support.note.antigravity": "Antigravity has no per-session MCP or skill configuration.",
  "support.note.devin": "Ryco does not pass MCP servers or skill switches to Devin sessions yet.",
  "support.note.pi": "Pi has no per-session MCP or skill configuration Ryco can use.",
  "project.unsupportedDescription":
    "Update this device's Ryco server to choose servers and skills per project.",
  "project.emptyDescription":
    "This device has no Ryco servers or hidden skills. Add them in Settings → MCP servers.",
  "project.saveFailed": "Could not save the project's tools.",
  "project.followsOn": "Follows the device (on).",
  "project.followsOff": "Follows the device (off).",
  "project.onDeviceOff": "On for this project; the device has it off.",
  "project.offDeviceOn": "Off for this project; the device has it on.",
  "project.serverTitle": "Ryco server {name}",
  "project.serverLabel": "{name} on for new threads in this project",
  "project.skillTitle": "Skill {name}",
  "project.skillLabel": "Skill {name} on for new threads in this project",

  "linear.description":
    "A Linear API key lets the Issues page list, read and comment on your workspace's issues. It stays in this device's secret store.",
  "linear.addKey": "Add key",
  "linear.replaceKey": "Replace key",
  "linear.apiKey": "API key",
  "linear.apiKeyDescription":
    "Create one under Linear › Settings › Security & access. Stored in this device's server secret store, never in the browser.",
  "linear.saveKey": "Save key",
  "linear.readFailed": "Couldn’t read the Linear connection.",
  "linear.reading": "Reading the Linear connection",
  "linear.connected": "Connected",
  "linear.notWorking": "Not working",
  "linear.signedInAs": "Signed in as {account}",
  "linear.removeLabel": "Remove the Linear key",
  "linear.emptyTitle": "Linear isn’t connected",
  "linear.emptyDescription":
    "Add an API key to show Linear issues next to the repository's and Jira's.",
  "linear.toast.connected": "Linear connected",
  "linear.toast.connectedOrganization": "Issues from {organization} now show on the Issues page.",
  "linear.toast.connectedDescription": "Linear issues now show on the Issues page.",
  "linear.toast.notSaved": "Linear key not saved",
  "linear.toast.notAccepted": "Linear did not accept the key.",
  "linear.toast.notRemoved": "Linear key not removed",
  "linear.toast.notChanged": "The key was not changed.",
});
