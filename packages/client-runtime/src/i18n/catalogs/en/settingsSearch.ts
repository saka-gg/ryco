/** Settings search: the title, description and extra search terms of every row the settings search finds. */
import { defineMessages } from "../../messages.ts";

export const settingsSearchMessages = defineMessages("settingsSearch", {
  "project-defaults.title": "Project defaults",
  "project-defaults.description":
    "Inherited initial model, effort, thread location, branch prefix, and worktree setup.",
  "project-defaults.keywords": "inherit override reset scope project model effort setup",
  "welcome-tour.title": "Welcome tour",
  "welcome-tour.description": "Replay provider setup, add a project, and learn the essentials.",
  "welcome-tour.keywords": "onboarding first run getting started setup",
  "diff-style.title": "Diff style",
  "diff-style.description": "Preview unified and split layouts for code changes.",
  "diff-style.keywords": "diff design side by side stacked layout",
  "computer-use.title": "Computer Use",
  "computer-use.description": "Turn on, Mac permissions and apps agents may always use.",
  "computer-use.keywords":
    "turn on accessibility screen recording input monitoring escape always allow apps approval",
  "browser-use.title": "Browser Use",
  "browser-use.description": "Pair browsers and manage agent access to local tabs.",
  "browser-use.keywords": "chrome brave edge browser extension",
  "quit-shortcut.title": "Quit shortcut",
  "quit-shortcut.description": "Prevent accidental quits: press twice, hold, or quit immediately.",
  "quit-shortcut.keywords": "ctrl cmd q exit desktop",
  "terminal-command.title": "Terminal command",
  "terminal-command.description":
    "Install the ryco command to use this app's node from any terminal.",
  "terminal-command.keywords": "cli command line shell path install ryco nightly",
  "window-capture.title": "Window capture",
  "window-capture.description":
    "Capture shortcut and Mac permissions for attaching app windows to the composer.",
  "window-capture.keywords":
    "screenshot snapshot appsnap screen recording input monitoring option keys hotkey",
  "device-name.title": "Device name",
  "device-name.description": "Rename the selected device for everyone who can access it.",
  "device-name.keywords": "machine hostname node name rename icon",
  "device-permissions.title": "Device permissions",
  "device-permissions.description":
    "Manage permissions on the selected device or learn where local approval is required.",
  "device-permissions.keywords":
    "computer use accessibility screen recording capture device local remote",
  "computer-use-device.title": "Computer use",
  "computer-use-device.description":
    "Control local apps and browsers, manage permissions, and pair a browser.",
  "computer-use-device.keywords":
    "accessibility screen recording capture cursor chrome brave edge app access foreground automation",
  "auto-settle-inactive-tasks.title": "Auto-settle inactive tasks",
  "auto-settle-inactive-tasks.description":
    "Move inactive tasks to Settled after their last message or turn.",
  "auto-settle-inactive-tasks.keywords": "housekeeping settled archive inactive threads days",
  "time-format.title": "Time format",
  "time-format.description": "System default, 12-hour or 24-hour clock.",
  "time-format.keywords": "clock hours",
  "language.title": "Language",
  "language.description": "The language of Ryco's interface: the system's, or one Ryco ships.",
  "language.keywords": "locale translation sprache idioma langue english deutsch german system",
  "default-editor.title": "Default editor",
  "default-editor.description": "Pin which editor opens directories and files.",
  "default-editor.keywords": "vscode cursor open in",
  "diff-line-wrapping.title": "Diff line wrapping",
  "diff-line-wrapping.description": "Default wrap state when the diff panel opens.",
  "diff-line-wrapping.keywords": "word wrap",
  "hide-whitespace-changes.title": "Hide whitespace changes",
  "hide-whitespace-changes.description": "Whether the diff panel ignores whitespace-only edits.",
  "hide-whitespace-changes.keywords": "diff",
  "remote-git-status.title": "Remote Git status",
  "remote-git-status.description": "Refresh remote branch and pull request metadata.",
  "remote-git-status.keywords": "git polling refresh remote",
  "pr-workflow-updates.title": "PR & workflow updates",
  "pr-workflow-updates.description":
    "Choose automatic, reduced, or manual pull request and workflow refreshes.",
  "pr-workflow-updates.keywords": "github actions checks ci polling refresh",
  "pull-request-links-in-chat.title": "Pull request links in chat",
  "pull-request-links-in-chat.description":
    "Open pull request links on the Pull requests page or in the browser.",
  "pull-request-links-in-chat.keywords": "pr link url open browser github gitlab merge request",
  "response-streaming.title": "Response streaming",
  "response-streaming.description":
    "Show replies a paragraph at a time, a whole message at a time, or token by token.",
  "response-streaming.keywords":
    "stream streaming paragraph token turn whole message buffered output assistant legacy",
  "suggest-next-prompt.title": "Suggest next prompt",
  "suggest-next-prompt.description":
    "Show the predicted next message in the empty composer after a turn; Tab fills it in.",
  "suggest-next-prompt.keywords":
    "tab autocomplete completion suggestion predict next message prompt ghost text claude codex",
  "generated-title-length.title": "Generated title length",
  "generated-title-length.description":
    "The most words a generated thread title may have, from 3 to 8.",
  "generated-title-length.keywords":
    "thread chat title name naming auto generated rename short long words limit",
  "provider-update-checks.title": "Provider update checks",
  "provider-update-checks.description": "Check installed provider CLIs for newer versions.",
  "provider-update-checks.keywords": "upgrade cli",
  "use-simulators.title": "Use simulators",
  "use-simulators.description": "Run iOS Simulators and Android Emulators from Ryco.",
  "use-simulators.keywords": "devices ios simulator android emulator xcode phone app preview",
  "agents-can-use-simulators.title": "Agents can use simulators",
  "agents-can-use-simulators.description":
    "Give agents the device tools to read and drive simulators.",
  "agents-can-use-simulators.keywords":
    "devices ios simulator android emulator agent tools mcp tap screenshot",
  "device-hosts-over-ssh.title": "Device hosts over SSH",
  "device-hosts-over-ssh.description":
    "Drive the simulators of other Macs over SSH, with Test connection.",
  "device-hosts-over-ssh.keywords":
    "devices ssh remote mac simulator host test connection ryco version",
  "lower-agent-cpu-priority.title": "Lower agent CPU priority",
  "lower-agent-cpu-priority.description":
    "Run agents and their tests and builds at a lower CPU priority.",
  "lower-agent-cpu-priority.keywords":
    "nice cpu priority responsive load performance below normal agent processes",
  "new-threads.title": "New threads",
  "new-threads.description": "Default workspace mode for newly created drafts.",
  "new-threads.keywords": "local worktree draft",
  "worktree-branch-prefix.title": "Worktree branch prefix",
  "worktree-branch-prefix.description":
    "Default prefix for generated worktree branches on this device.",
  "worktree-branch-prefix.keywords": "git namespace branch naming ryco",
  "worktree-root.title": "Worktree root",
  "worktree-root.description":
    "Environment worktree directory and project overrides. Existing checkouts keep their paths.",
  "worktree-root.keywords": "folder path location inherit reset",
  "worktree-submodules.title": "Worktree submodules",
  "worktree-submodules.description":
    "Initialization for new worktrees, with project overrides and repository configuration.",
  "worktree-submodules.keywords": "git recursive top-level none initialize inherit",
  "add-project-starts-in.title": "Add project starts in",
  "add-project-starts-in.description": "Starting directory for the Add Project browser.",
  "add-project-starts-in.keywords": "folder path",
  "archive-confirmation.title": "Archive confirmation",
  "archive-confirmation.description": "Ask before archiving a thread.",
  "archive-confirmation.keywords": "confirm",
  "delete-confirmation.title": "Delete confirmation",
  "delete-confirmation.description": "Ask before deleting a thread.",
  "delete-confirmation.keywords": "confirm remove",
  "temporary-chats.title": "Temporary chats",
  "temporary-chats.description": "What deletes a new temporary chat, and when.",
  "temporary-chats.keywords": "incognito private delete automatically ephemeral expire close",
  "unpin-confirmation.title": "Unpin confirmation",
  "unpin-confirmation.description": "Ask before removing a thread from pinned threads.",
  "unpin-confirmation.keywords": "confirm pin unpin favorite",
  "thread-alerts.title": "Thread alerts",
  "thread-alerts.description":
    "Notifications or a sound when a thread finishes, fails, or needs you.",
  "thread-alerts.keywords": "notifications sound badge alerts toast chime approval",
  "in-app-alerts.title": "In-app alerts",
  "in-app-alerts.description":
    "A toast with Open thread when another thread finishes or needs you.",
  "in-app-alerts.keywords": "notifications sound badge alerts toast",
  "update-track.title": "Update track",
  "update-track.description": "Which release channel the app follows.",
  "update-track.keywords": "beta stable release channel",
  "interface-font.title": "Interface font",
  "interface-font.description": "Normal app text, navigation, dialogs, and controls.",
  "interface-font.keywords": "typeface dm sans inter geist",
  "code-font.title": "Code font",
  "code-font.description": "Code blocks, diffs, file paths, and terminal surfaces.",
  "code-font.keywords": "monospace jetbrains fira",
  "text-size.title": "Text size",
  "text-size.description": "Scale the interface independently from the theme.",
  "text-size.keywords": "zoom font size compact",
  "contrast.title": "Contrast",
  "contrast.description": "Make text and borders stronger, or softer, than the theme draws them.",
  "contrast.keywords": "accessibility readability legibility high contrast",
  "chat-background.title": "Chat background",
  "chat-background.description": "An animated field behind new, empty chats.",
  "chat-background.keywords":
    "animation animated flow field halftone dots vortex empty new chat wallpaper motion",
  "primary-color.title": "Primary color",
  "primary-color.description": "Accent color for links, focus rings, and actions.",
  "primary-color.keywords": "accent custom violet amber",
  "translucent-window.title": "Translucent window",
  "translucent-window.description": "Let the desktop show through the app window, blurred.",
  "translucent-window.keywords":
    "vibrancy glass transparency translucent see-through wallpaper blur opacity macos",
  "app-icon.title": "App icon",
  "app-icon.description": "Light, Dark, Ember or Ignition icon in the Dock or taskbar.",
  "app-icon.keywords": "dock taskbar logo icon black white orange alternate",
  "theme-palette.title": "Theme palette",
  "theme-palette.description": "Built-in and custom color themes; import and export.",
  "theme-palette.keywords": "dark midnight graphite nord dracula catppuccin",
  "send-shortcut.title": "Send shortcut",
  "send-shortcut.description":
    "Send with Enter, or with Mod+Enter for multiline prompts or always.",
  "send-shortcut.keywords": "enter return cmd command ctrl multiline new line submit composer",
  "messages-sent-while-a-turn-runs.title": "Messages sent while a turn runs",
  "messages-sent-while-a-turn-runs.description":
    "Queue follow-ups or steer them into the running turn, or do the opposite for one message.",
  "messages-sent-while-a-turn-runs.keywords": "steer queue follow-up enter mod",
  "review-large-claude-resumes.title": "Review large Claude resumes",
  "review-large-claude-resumes.description":
    "Ask before a send resumes a large Claude conversation that sat idle.",
  "review-large-claude-resumes.keywords":
    "claude cache prompt compact compaction resume idle tokens cost don't ask again",
  "auto-collapse-wide-composer-labels.title": "Auto-collapse wide composer labels",
  "auto-collapse-wide-composer-labels.description":
    "Show long composer mode labels only on hover or focus.",
  "auto-collapse-wide-composer-labels.keywords": "chips",
  "always-use-build-mode.title": "Always use Build mode",
  "always-use-build-mode.description": "Hide the mode selector and send every turn in Build mode.",
  "always-use-build-mode.keywords": "composer",
  "chat-width.title": "Chat width",
  "chat-width.description": "How wide messages and the composer grow on large screens.",
  "chat-width.keywords": "comfortable wide full width column layout timeline monitor",
  "float-devices-agents-open.title": "Float devices agents open",
  "float-devices-agents-open.description":
    "Show a simulator an agent starts or opens in a small window over the chat. Off opens it as a tab in the workspace panel.",
  "float-devices-agents-open.keywords":
    "simulator emulator device floating mini player picture in picture agent auto show",
  "color-mode.title": "Color mode",
  "color-mode.description": "Light, dark, or follow the system preference.",
  "color-mode.keywords": "color mode dark light",
  "writing-style.title": "Writing style",
  "writing-style.description":
    "Write commit messages and pull requests like the repository or as Conventional Commits.",
  "writing-style.keywords":
    "git commit message pr title conventional commits repository style writing",
  "commit-message-instructions.title": "Commit message instructions",
  "commit-message-instructions.description": "Guide the style of generated commit messages.",
  "commit-message-instructions.keywords":
    "git writing prompt text generation conventional commits custom",
  "pull-request-instructions.title": "Pull request instructions",
  "pull-request-instructions.description": "Guide generated pull request titles and descriptions.",
  "pull-request-instructions.keywords":
    "git writing prompt text generation pr body description before after custom",
  "pull-request-templates.title": "Pull request templates",
  "pull-request-templates.description":
    "Fill pull request descriptions from the repository's template.",
  "pull-request-templates.keywords": "pr template description github gitlab merge request",
  "provider-instances.title": "Provider instances",
  "provider-instances.description": "Configure Codex, Claude, Copilot, OpenCode, and Grok Build.",
  "provider-instances.keywords": "api model driver accent",
  "where-each-provider-runs.title": "Where each provider runs",
  "where-each-provider-runs.description":
    "Every provider on every device. Add one to a device from its column.",
  "where-each-provider-runs.keywords": "providers devices table add edit ready sign in",
  "private-agent-control.title": "Private Agent Control",
  "private-agent-control.description":
    "Pair local Codex or Claude MCP clients with scoped, revocable access.",
  "private-agent-control.keywords":
    "mcp ssh claude desktop model context protocol tools pairing codex claude approval agent control",
  "connected-apps.title": "Connected apps",
  "connected-apps.description":
    "Let ChatGPT, Claude and other apps connected on your Hub use this device.",
  "connected-apps.keywords":
    "chatgpt claude cursor hub mcp assistant oauth plugin connector remote block",
  "mcp-servers.title": "MCP Servers",
  "mcp-servers.description": "Manage Codex, Claude, and other provider-native MCP servers.",
  "mcp-servers.keywords": "model context protocol tools add server oauth profiles providers",
  "ryco-servers-and-skills.title": "Ryco servers and skills",
  "ryco-servers-and-skills.description":
    "MCP servers Ryco adds to every thread, and skills hidden from agents.",
  "ryco-servers-and-skills.keywords":
    "mcp model context protocol tools server skills hide disable thread project",
  "keyboard-shortcuts.title": "Keyboard shortcuts",
  "keyboard-shortcuts.description":
    "Customize app shortcuts locally or import legacy node bindings.",
  "keyboard-shortcuts.keywords": "shortcuts hotkeys keyboard",
  "version-control.title": "Version Control",
  "version-control.description": "Git behavior and defaults.",
  "version-control.keywords": "git commit",
  "hosting-accounts.title": "Hosting accounts",
  "hosting-accounts.description": "GitHub and other source control provider connections.",
  "hosting-accounts.keywords": "github pr pull request",
  "network-access.title": "Network access",
  "network-access.description": "Expose the local backend on your network.",
  "network-access.keywords": "lan host remote",
  "pairing-link.title": "Pairing link",
  "pairing-link.description": "Scan to open this backend on another device.",
  "pairing-link.keywords": "qr code phone mobile",
  "tailscale-https.title": "Tailscale HTTPS",
  "tailscale-https.description": "Serve over your tailnet with HTTPS.",
  "tailscale-https.keywords": "vpn remote",
  "keep-this-computer-awake.title": "Keep this computer awake",
  "keep-this-computer-awake.description":
    "Stop idle sleep while other devices reach this computer or agents work, on AC power.",
  "keep-this-computer-awake.keywords": "sleep caffeinate power battery plugged in awake agents",
  "open-at-login.title": "Open at login",
  "open-at-login.description":
    "Start Ryco in the background when you sign in, so other devices reach this computer after a restart.",
  "open-at-login.keywords": "startup boot autostart launch login item background restart reboot",
  "authorized-clients.title": "Authorized clients",
  "authorized-clients.description": "Devices and sessions allowed to connect.",
  "authorized-clients.keywords": "revoke tokens",
  "update-everything.title": "Update everything",
  "update-everything.description":
    "Update Ryco and its providers on every connected device in one click.",
  "update-everything.keywords":
    "upgrade release version check for updates node cli provider channel",
  "session-code.title": "Session code",
  "session-code.description":
    "Compare this browser's channel against the one your node's CLI shows.",
  "session-code.keywords": "security verification websas e2ee compare short authentication string",
  "enrollment-fingerprint.title": "Enrollment fingerprint",
  "enrollment-fingerprint.description":
    "This node's identity, and the prekey and continuity behind it.",
  "enrollment-fingerprint.keywords": "security e2ee key fingerprint rotate lineage",
  "authorized-client-keys.title": "Authorized client keys",
  "authorized-client-keys.description":
    "Approve, reduce, revoke, or delete a client key, and open a pairing window.",
  "authorized-client-keys.keywords": "security e2ee pairing fingerprint refused attempts",
  "admission-policy.title": "Admission policy",
  "admission-policy.description":
    "Require E2EE, require approved clients, and advance the policy generation.",
  "admission-policy.keywords": "security e2ee strict fallback plaintext",
  "diagnostics.title": "Diagnostics",
  "diagnostics.description": "Logs, tracing, resource history, and live activity.",
  "diagnostics.keywords": "debug performance slow",
  "test-notification.title": "Test notification",
  "test-notification.description":
    "Fire sample notifications to preview the toast design and stacking.",
  "test-notification.keywords": "toast notifications preview trigger sample",
  "statistics.title": "Statistics",
  "statistics.description": "Usage activity and history.",
  "statistics.keywords": "heatmap usage tokens",
  "count-sessions-outside-ryco.title": "Count sessions outside Ryco",
  "count-sessions-outside-ryco.description":
    "Count Claude Code and Codex sessions run on this machine outside Ryco.",
  "count-sessions-outside-ryco.keywords":
    "statistics activity machine terminal ide claude code codex session files outside",
  "model-prices.title": "Model prices",
  "model-prices.description": "Custom prices and model mappings for usage cost.",
  "model-prices.keywords":
    "usage cost price pricing rates override map alias preview gateway unpriced",
  "archive.title": "Archive",
  "archive.description": "Archived threads; unarchive or delete them.",
  "archive.keywords": "unarchive delete restore retention cleanup suggestions",
  "import-conversations.title": "Import conversations",
  "import-conversations.description":
    "Bring Codex, Claude or Pi history into Ryco, whole projects at a time.",
  "import-conversations.keywords": "import sessions history codex claude pi migrate",
  "chats-folder.title": "Chats folder",
  "chats-folder.description": "Where chats without a project keep their files.",
  "chats-folder.keywords": "chats root folder path no project cleanup empty",
  "storage.title": "Storage",
  "storage.description": "What Ryco keeps on this device, retention, and cleanup.",
  "storage.keywords": "disk space retention cleanup database shrink compaction worktrees",
  "restore-this-device-s-defaults.title": "Restore this device's defaults",
  "restore-this-device-s-defaults.description":
    "Reset the settings this device keeps to their defaults.",
  "restore-this-device-s-defaults.keywords": "reset factory clear device",
  "settings-file.title": "Settings file",
  "settings-file.description":
    "Back up this app's and your devices' shared settings, or restore them.",
  "settings-file.keywords": "backup restore export import json preferences devices",
  "restore-this-app-s-defaults.title": "Restore this app's defaults",
  "restore-this-app-s-defaults.description": "Reset this app's settings to their defaults.",
  "restore-this-app-s-defaults.keywords": "reset factory clear app preferences",
  "usage-limits.title": "Usage limits",
  "usage-limits.description": "Resume or snooze threads that hit a usage limit.",
  "usage-limits.keywords": "limit rate auto-resume snooze quota",
  "sharing-mode.title": "Sharing mode",
  "sharing-mode.description":
    "Hide threads with chosen tags while you share or record your screen.",
  "sharing-mode.keywords":
    "screen sharing recording presentation privacy private tags hide streamer",
  "usage-limit-warnings.title": "Usage-limit warnings",
  "usage-limit-warnings.description": "Show or hide usage-limit banners in chats.",
  "usage-limit-warnings.keywords": "limit rate warning banner hide quota",
  "ryco-plugins.title": "Token saving",
  "ryco-plugins.description": "Turn token modes and the plugins for them on or off.",
  "ryco-plugins.keywords":
    "plugin skills claude codex opinionated install rtk caveman reduce usage",
  "your-devices.title": "Your devices",
  "your-devices.description": "Every device this app reaches, and on which way.",
  "your-devices.keywords":
    "all devices connections map lan local network tailscale hub ssh route latency offline verify computer",
  "which-way-first.title": "Which way first",
  "which-way-first.description":
    "Whether devices are reached over the network, Tailscale or the Hub.",
  "which-way-first.keywords": "order route access mode lan tailscale hub direct prefer connection",
  "add-a-device.title": "Add a device",
  "add-a-device.description": "Add a computer to your account, or pair a phone or browser.",
  "add-a-device.keywords": "nearby pair qr code phone tablet laptop new computer enroll connect",
  "remote-environments.title": "Another Ryco by its address",
  "remote-environments.description": "Connect with a pairing link or over SSH.",
  "remote-environments.keywords":
    "add device remote environments server backend ssh pair pairing link connect",
  "ryco-account.title": "Ryco account",
  "ryco-account.description": "Sign in, sign out, and what the website manages.",
  "ryco-account.keywords":
    "hub login logout username handle email password passkey two-factor security sessions github",
  "hub-address.title": "Hub address",
  "hub-address.description": "The Hub this computer connects to.",
  "hub-address.keywords": "relay server origin url self-hosted connection leave enroll",
  "version.title": "Version",
  "version.description": "The version of Ryco this app runs.",
  "version.keywords": "about release build check for updates",
  "what-s-new.title": "What's new",
  "what-s-new.description": "The release notes for this version of Ryco and earlier ones.",
  "what-s-new.keywords": "changelog release notes changes new features version history",
  "what-s-new-after-updates.title": "What's new after updates",
  "what-s-new-after-updates.description":
    "Show the release notes the first time Ryco opens after an update.",
  "what-s-new-after-updates.keywords": "changelog release notes update popup dialog launch",
});
