/**
 * Release notes for every public Ryco release: one source for the marketing
 * site's changelog (`marketing/`) and the app's What's new dialog.
 *
 * Pure data with no imports, so the standalone marketing app can import this
 * file by path. Keep entries newest first, focused on user-facing outcomes;
 * the linked GitHub release stays the source of truth for the complete
 * pull-request list and install notes.
 */

export interface ChangelogHighlight {
  readonly title: string;
  readonly summary: string;
}

export interface ChangelogRelease {
  /** The release's version without the leading "v", e.g. "0.1.44". */
  readonly version: string;
  /** Display date, e.g. "November 9, 2026". */
  readonly date: string;
  /** ISO date, e.g. "2026-11-09". */
  readonly dateTime: string;
  readonly summary: string;
  readonly highlights: ReadonlyArray<ChangelogHighlight>;
  readonly releaseUrl: string;
}

const RELEASE_BASE = "https://github.com/saka-gg/ryco/releases/tag";

/** The marketing site's changelog page, with every release. */
export const CHANGELOG_PAGE_URL = "https://ryco.space/changelog";

export const CHANGELOG_RELEASES: ReadonlyArray<ChangelogRelease> = [
  {
    version: "0.1.79",
    date: "January 1, 2027",
    dateTime: "2027-01-01",
    summary:
      "The chat has a new timeline and a new message box, Grok Build replaces Cursor and the Grok CLI, and Codex can use your own API endpoint.",
    releaseUrl: `${RELEASE_BASE}/v0.1.79`,
    highlights: [
      {
        title: "A new chat timeline",
        summary:
          "Each turn has one line that says how long it took and what it made, and folds the work away when the answer is there. Steered messages, messages from other chats and connected apps, compacted context, images, pages and usage limits each have their own place. Images and tables open larger from the answer.",
      },
      {
        title: "A new message box",
        summary:
          "In a started chat it rests as one line and opens while you write. Approvals and questions come one at a time above it, next to what runs beside the turn: agents, pull requests, commands and queued messages. Below it you always see the device, the workspace and the branch, with the terminal in the middle.",
      },
      {
        title: "Grok Build",
        summary:
          "One Grok Build provider replaces Cursor and the Grok CLI, and needs no separate command-line tool. Turn it on and sign in with your browser or an API key. Old chats stay readable; hand one over to Grok Build to continue it.",
      },
      {
        title: "Codex through your own endpoint",
        summary:
          "Give a Codex provider an API base URL and an API key to send its requests through CLIProxyAPI or another Responses API. Existing chats move along. New Codex and Claude chats also start with newer default models, and Codex models are listed without “GPT”.",
      },
      {
        title: "Automations and pull requests at a glance",
        summary:
          "Automations open as a full page where you edit schedules in place. In the sidebar, a chat with several pull requests shows how many are open, draft, closed and merged; rest on the counts to see the list.",
      },
      {
        title: "Computer Use instructions you can edit",
        summary:
          "Your messages are sent as you wrote them, without the Computer Use text in front. Change that text or turn it off in Settings → Computer Use. Codex now uses its own Computer Use unless you turn on “Also in every Codex chat”.",
      },
    ],
  },
  {
    version: "0.1.78",
    date: "December 29, 2026",
    dateTime: "2026-12-29",
    summary:
      "Choose how long to allow Computer Use on your Mac, steer a running turn without interrupting it, and start temporary chats in an existing checkout.",
    releaseUrl: `${RELEASE_BASE}/v0.1.78`,
    highlights: [
      {
        title: "Computer Use approvals by chat",
        summary:
          "With Background only off, Full Access lets Cua Driver control your Mac without a separate task prompt. In Auto, allow one task or remember your choice for that chat. Remove saved approvals in Settings → Computer Use. Temporary chat approvals expire when you quit Ryco.",
      },
      {
        title: "Steering without interrupting Claude",
        summary:
          "By default, Claude finishes the reply or tool call in progress and reads your guidance at the next step. You can still choose to interrupt instead. Steered messages appear in the turn they belong to.",
      },
      {
        title: "Temporary chats in existing checkouts",
        summary:
          "Press Temporary to work in the project root or an existing worktree. If New worktree was on, Ryco switches back to the project root so a temporary chat leaves no new checkout behind.",
      },
      {
        title: "More room for conversations",
        summary:
          "Your account, connected apps, usage and settings share one sidebar row. Updates and warnings appear above it only when needed.",
      },
      {
        title: "Safer queues and notes",
        summary:
          "After a restart, queued messages wait until you press Resume. If a note fails to save, your edits come back when you return to the project.",
      },
      {
        title: "Faster project navigation",
        summary:
          "New worktrees start faster and threads open with less work. The command palette opens faster in projects with many checkouts and shows the matching text in long messages.",
      },
    ],
  },
  {
    version: "0.1.77",
    date: "December 28, 2026",
    dateTime: "2026-12-28",
    summary: "A computer with network access turned on can be added to your Ryco account.",
    releaseUrl: `${RELEASE_BASE}/v0.1.77`,
    highlights: [
      {
        title: "Network access and your account together",
        summary:
          'With network access turned on, the desktop app could not add its computer to your account: it showed "This computer is not in your account yet", and Try again never helped. The computer now joins with network access on, so you no longer have to turn it off first.',
      },
    ],
  },
  {
    version: "0.1.76",
    date: "December 28, 2026",
    dateTime: "2026-12-28",
    summary:
      "Signing in to your Ryco account is the whole setup again, and a computer that cannot join says why.",
    releaseUrl: `${RELEASE_BASE}/v0.1.76`,
    highlights: [
      {
        title: "A computer that joins again",
        summary:
          "A computer that was removed from your account, or whose connection to the Hub was reset, could be signed in without ever showing up among your devices. Signing in now adds it again by itself. This needs the current Hub.",
      },
      {
        title: "No more button that does nothing",
        summary:
          "Finish setup is gone. If your computer is missing from your account, the start page, Account, and Devices & connections now say why in plain words and offer one button: Add this computer, Try again, or Restart Ryco.",
      },
      {
        title: "Signing in turns the connection back on",
        summary:
          "If you turned the Hub connection off and sign in later, Ryco turns it on again and adds the computer, with a restart only when one is needed.",
      },
      {
        title: "Plain words on the Security tab",
        summary:
          "A computer that is in no account showed a raw error on its Security tab. It now says that you need to sign in first.",
      },
    ],
  },
  {
    version: "0.1.75",
    date: "December 28, 2026",
    dateTime: "2026-12-28",
    summary:
      "Sign in on a Windows PC without a security chip, turn the Hub connection off at once, and make a chat temporary with one press.",
    releaseUrl: `${RELEASE_BASE}/v0.1.75`,
    highlights: [
      {
        title: "Windows PCs without a security chip",
        summary:
          "The Windows app now signs in to your Ryco account on these PCs too. Before the first sign-in, Ryco asks whether Windows may keep your account’s keys instead of a chip, and says what that means for their safety. Then your other devices show up by themselves. You can remove the PC from your account on any other device.",
      },
      {
        title: "A Hub connection you can turn off",
        summary:
          "While Ryco reconnects to the Hub, the Access page of this computer in Settings now says why and offers Retry now and Turn off. Turning it off works at once, without a restart, and stays that way until you turn it on again. A sign-in that broke off no longer leaves Ryco reconnecting for good.",
      },
      {
        title: "Sign-outs that reach the Hub",
        summary:
          "When you sign out of the desktop app, the Hub now ends that sign-in right away instead of waiting until it expires. Your chats stay, on this computer and on your other devices.",
      },
      {
        title: "Temporary with one press",
        summary:
          "The Temporary switch above the message box of a new chat now just turns it on or off. Right-click it to choose when new temporary chats are deleted, or use Settings → Inbox & threads.",
      },
      {
        title: "One Hub address",
        summary:
          "The desktop app always connects to app.ryco.space, so there is no address to enter any more. If you run your own Hub, start Ryco with RYCO_HUB_ORIGIN. An address you entered in an earlier version keeps working.",
      },
    ],
  },
  {
    version: "0.1.74",
    date: "December 28, 2026",
    dateTime: "2026-12-28",
    summary:
      "Manage your Hub account and devices in the normal settings, sign in to it on Windows, and start chats that delete themselves.",
    releaseUrl: `${RELEASE_BASE}/v0.1.74`,
    highlights: [
      {
        title: "Your Hub in the normal settings",
        summary:
          "The Hub’s pages in the desktop app are part of Settings now: Account, Connected apps, and Devices & connections. One map shows every device and how this computer reaches it. Choose a device to change the order of the ways, verify it, open its settings, or remove it from your account. Add a device brings every way to add one together, and Home stays your start page.",
      },
      {
        title: "Hub accounts on Windows",
        summary:
          "The Windows app can now sign in to your Ryco account, so your other devices show up in it. The PC needs a TPM 2.0 security chip. If Windows Firewall keeps your devices from reaching the PC over the local network, allow Ryco on the Access page of this computer in Settings. Windows asks for an administrator once.",
      },
      {
        title: "Temporary chats",
        summary:
          "Turn on Temporary above the message box of a new chat, and it deletes itself: after a time without activity, when you close it, when you settle it, or any of these together. You see how long is left, and Keep makes it an ordinary chat. Files the agent made stay, and so does what your provider stores on its side. The device the chat runs on needs this version.",
      },
      {
        title: "One switch for token saving",
        summary:
          "Settings → Plugins & MCP has one switch for the token modes and the plugins behind them, such as RTK and Caveman. It starts turned off, unless you had chosen a default token mode. While it is off, the message box shows no token control and installed plugins stay out of new sessions where they can be turned off. Settings names the command that removes RTK’s own hook.",
      },
    ],
  },
  {
    version: "0.1.73",
    date: "December 28, 2026",
    dateTime: "2026-12-28",
    summary:
      "Manage your Hub account in the Mac app, reach your devices over your local network first, and add a new one without typing a code.",
    releaseUrl: `${RELEASE_BASE}/v0.1.73`,
    highlights: [
      {
        title: "The Hub in the Mac app",
        summary:
          "When you are signed in to a Hub, the Mac app has its Home, Apps, and Account pages beside your threads, with your handle at the bottom of the sidebar. See what runs on each device and set up connected apps without opening the website. Passkeys, passwords, and two-factor authentication stay on the website.",
      },
      {
        title: "Your local network first",
        summary:
          "The Mac app now reaches your account’s other devices over your local network when it can, encrypted to the device itself. The new Connections page shows the way to each device and how fast it answers. Drag the local network, Tailscale, and the Hub into the order you want, for all devices or for one. Both devices need this version, and your system may ask whether Ryco may use the network.",
      },
      {
        title: "New devices without typing a code",
        summary:
          "Add device on the home page of the Mac app now finds computers with Ryco on your network. Compare six digits on both computers, agree on both, and it is on your account. On the other computer, choose Let it be found under Settings → All devices → Hub, or run ryco hub nearby. Your own computers on Tailscale and in your SSH configuration are listed with the steps to set them up.",
      },
      {
        title: "Connections that come back",
        summary:
          "The desktop app leaves a network that went silent within seconds and returns to the local network once it works again. Devices reconnect after the Hub or the app’s own server restarts, and direct connections over Tailscale work again instead of always going through the Hub. A request that fails no longer interrupts the others on its connection.",
      },
      {
        title: "Connected apps by name",
        summary:
          "Chats now show which connected app sent a message, started the thread, or renamed it, with its logo. Each device’s server log records what every app asked for and how it went, never the content.",
      },
    ],
  },
  {
    version: "0.1.72",
    date: "December 27, 2026",
    dateTime: "2026-12-27",
    summary:
      "Start and follow Ryco threads from Claude and other assistants, decide what each app may do, and open the Hub on a new home page.",
    releaseUrl: `${RELEASE_BASE}/v0.1.72`,
    highlights: [
      {
        title: "Ryco from your assistant",
        summary:
          "Add your Hub’s address once to Claude or another assistant that supports custom MCP servers, then sign in. Ask it to start a thread in a project on any of your devices, with the model, effort, and worktree you want, or to tell you how one is going. Open Apps on the Hub for the address and the steps.",
      },
      {
        title: "Control over connected apps",
        summary:
          "Choose the devices, projects, and permissions for each app on the Hub, and disconnect it at any time. Connected apps stay off on a device until you turn them on for it, and the limits under Settings → Agent Control → Connected apps always win. The Hub can read these requests and answers while it passes them on.",
      },
      {
        title: "A home page for the Hub",
        summary:
          "The Hub now opens on your devices, recent threads, and connected apps instead of a plain list of nodes. See what is working or waiting for you on each device, and pick up a thread from there.",
      },
    ],
  },
  {
    version: "0.1.71",
    date: "December 26, 2026",
    dateTime: "2026-12-26",
    summary:
      "Follow related threads across machines in the Inbox, answer approvals from Needs you, and check Computer Use readiness from the CLI.",
    releaseUrl: `${RELEASE_BASE}/v0.1.71`,
    highlights: [
      {
        title: "Work groups across machines",
        summary:
          "When an agent starts another thread, the Inbox groups their work together, even across linked machines. See progress, projects, and machines at a glance. Expand the group to see each thread or rename it from the group menu.",
      },
      {
        title: "Approvals in the Inbox",
        summary:
          "On desktop, allow or decline command and file requests from Needs you above the thread list. In long chats, open requests stay visible alongside the agent’s latest work, even after many other approvals have been answered.",
      },
      {
        title: "Work groups on iPhone",
        summary:
          "In the iPhone app, still in development, find work groups under All in Chats. Tap a waiting chat in Needs you to review the request in its thread.",
      },
      {
        title: "Computer Use status",
        summary:
          "Run ryco computer-use status to check the standalone CLI’s platform and companion status without launching a helper or requesting permissions. On Windows, Desktop now shows helper status separately from Computer Use availability.",
      },
    ],
  },
  {
    version: "0.1.70",
    date: "December 24, 2026",
    dateTime: "2026-12-24",
    summary:
      "View floating computer and simulator previews in chat, keep machine status up to date after reconnecting, and avoid repeated work on changes and history.",
    releaseUrl: `${RELEASE_BASE}/v0.1.70`,
    highlights: [
      {
        title: "Floating computer and simulator previews",
        summary: "Computer and simulator previews can now appear in floating panels in the chat.",
      },
      {
        title: "Status updates after reconnecting",
        summary:
          "Open machine resource and warning views resume their scheduled refreshes when a connection comes back, even if the last reading is still fresh. Ryco keeps the existing refresh interval without starting overlapping checks.",
      },
      {
        title: "Less repeated work on changes and history",
        summary:
          "Ryco clears obsolete diff cache records and no longer drops a reused result just because an older cache entry is replaced. Nodes also avoid duplicate work when sending updated conversation history to the Hub, without changing what is sent.",
      },
      {
        title: "Clearer local Agent Control setup",
        summary:
          "If local pairing becomes unavailable while you are setting up an integration, Ryco pauses that form. You can still review or revoke saved permissions, and the settings explain that saved integrations may work again if the machine's policy changes.",
      },
      {
        title: "Security and stability maintenance",
        summary:
          "This release includes upstream security and stability fixes for the components used to render diagrams, carry WebSocket connections, and handle project archives.",
      },
    ],
  },
  {
    version: "0.1.69",
    date: "December 23, 2026",
    dateTime: "2026-12-23",
    summary:
      "Manage threads on linked machines from your current chat, check delegated work, and keep conversations up to date when a connection drops.",
    releaseUrl: `${RELEASE_BASE}/v0.1.69`,
    highlights: [
      {
        title: "Thread controls across machines",
        summary:
          "Ask your agent to search chats on a linked machine, inspect subagents and code changes, or switch a thread’s model. With both machines updated, your agent can also edit or remove follow-ups it queued from this chat before they run.",
      },
      {
        title: "Live chat recovery",
        summary:
          "If a direct connection stalls, the desktop app can switch to the Hub relay when available. Ryco also reconnects a stalled conversation or thread list when the rest of the app is still online.",
      },
      {
        title: "Clearer progress on delegated work",
        summary:
          "Check whether a task on another machine is waiting for input or approval, read its reply, or ask your agent to cancel it. Ryco marks incomplete replies and checks that an approved request to steer or interrupt still targets the same turn.",
      },
    ],
  },
  {
    version: "0.1.68",
    date: "December 23, 2026",
    dateTime: "2026-12-23",
    summary:
      "Organize project tasks on shared boards, choose the new Claude models, and open delegated results on the machine where the work ran.",
    releaseUrl: `${RELEASE_BASE}/v0.1.68`,
    highlights: [
      {
        title: "Project boards and lists",
        summary:
          "Open Kanban to see the same project tasks as cards or a list. Preview a GitHub Projects view and copy the cards you want, or import Jira data. Edits stay in Ryco and do not change the original board.",
      },
      {
        title: "Result links on the right machine",
        summary:
          "When delegated work finishes on another machine, its result card opens the thread on that machine. If the thread is unavailable, the card no longer links to an unrelated chat with the same ID.",
      },
      {
        title: "Claude model choices",
        summary:
          "You can now select Claude Opus 5.6 or Sonnet 5.6. Fast Mode remains available for Opus 5.5 but is not offered for Opus 5.6.",
      },
      {
        title: "Less repeated connection work",
        summary:
          "The desktop app no longer requests a full list of machines each time it keeps an open view connected. The iPhone app, still in development, stops checking old connections after it switches to a new one.",
      },
    ],
  },
  {
    version: "0.1.67",
    date: "December 19, 2026",
    dateTime: "2026-12-19",
    summary:
      "The iPhone app, still in development, opens conversations faster on slow connections, and its sign-in and Hub account screens are clearer.",
    releaseUrl: `${RELEASE_BASE}/v0.1.67`,
    highlights: [
      {
        title: "Conversations first on slow connections",
        summary:
          "In the iPhone app, still in development, a saved conversation appears as soon as you open it, without waiting for your other machines to load. The conversation on screen loads before older history, and long threads with many changed files open with a much smaller first download. A machine you removed no longer comes back after a restart.",
      },
      {
        title: "Clearer sign-in and Hub account",
        summary:
          "Back and the other sign-in links stay above the keyboard, and a tap outside the field closes it. Code steps open the number pad and can fill in the code from your email, and an error from one step no longer follows you to the next. With All machines selected, the Hub account no longer shows Unavailable while everything works, and a Hub outage shows one notice instead of two.",
      },
      {
        title: "Less background traffic",
        summary:
          "Machines no longer upload conversations to cloud history when nothing changed, and updates from delegated tasks send only what changed instead of the whole request each time.",
      },
    ],
  },
  {
    version: "0.1.66",
    date: "December 18, 2026",
    dateTime: "2026-12-18",
    summary:
      "Connect Codex or Claude Desktop to Ryco to read threads, inspect projects and request new worktrees on a machine you choose.",
    releaseUrl: `${RELEASE_BASE}/v0.1.66`,
    highlights: [
      {
        title: "Ryco in other apps",
        summary:
          "In Settings → Agent Control, choose which projects an app can see and copy its MCP configuration. Connect locally or over SSH to search conversations, read project preferences and check worktrees and machine defaults.",
      },
      {
        title: "New worktrees with your approval",
        summary:
          "Choose Read and request work to let an app propose a new Git worktree. Review the repository, branch and starting point in Ryco before it creates the checkout. No chat starts and the project setup script stays off.",
      },
    ],
  },
  {
    version: "0.1.65",
    date: "December 18, 2026",
    dateTime: "2026-12-18",
    summary:
      "New threads open on another of your devices when the one you picked cannot be reached, instead of failing.",
    releaseUrl: `${RELEASE_BASE}/v0.1.65`,
    highlights: [
      {
        title: "Drafts that always open",
        summary:
          "When the machine a new thread or chat would start on cannot be reached, for example with “Relay unavailable”, the desktop app opens the draft on this device, or on another connected machine, in the same project where it has one. A warning shows the original error, and a machine whose connection is failing is skipped right away.",
      },
    ],
  },
  {
    version: "0.1.64",
    date: "December 18, 2026",
    dateTime: "2026-12-18",
    summary:
      "The desktop app can open by itself when you sign in, so a restarted computer is reachable from your other devices again, and the website offers the right download for your processor.",
    releaseUrl: `${RELEASE_BASE}/v0.1.64`,
    highlights: [
      {
        title: "Open at login",
        summary:
          "Turn on Settings → Power → Open at login and the desktop app starts in the background when you sign in to macOS, Windows or Linux, so your other devices can reach the computer again after a restart without anyone opening Ryco. The window stays out of the way until you open it: click the Dock icon on a Mac, the taskbar button on Windows, or open Ryco again on Linux.",
      },
      {
        title: "Downloads for your processor",
        summary:
          "The download page on ryco.space lists separate x64 and ARM64 installers for Windows and Linux, so each button gets the file that runs on your machine. The Mac instructions now say to open the disk image and drag Ryco into Applications.",
      },
    ],
  },
  {
    version: "0.1.63",
    date: "December 14, 2026",
    dateTime: "2026-12-14",
    summary:
      "The desktop app uses far less processor and memory while agents work in the background, and a signed-out Grok no longer opens its sign-in page.",
    releaseUrl: `${RELEASE_BASE}/v0.1.63`,
    highlights: [
      {
        title: "A quiet app while agents work",
        summary:
          "Spinners and other looping animations now stop when the window is hidden, in the background or left untouched for two minutes, and continue the moment you come back. With threads working and nobody at the window, the app's processor use drops from about half a core to almost nothing.",
      },
      {
        title: "Less memory in the background",
        summary:
          "After a few minutes away, the app gives back memory it can rebuild, such as the terminals of threads you are not looking at; they reload when you open them. An idle agent now stays ready for ten minutes on the thread you last had open instead of thirty minutes on four, and helpers for Computer Use and device previews stop when unused.",
      },
      {
        title: "No surprise Grok sign-in page",
        summary:
          "With the Grok CLI installed but signed out, checking your providers opened xAI's sign-in page in the browser each time. The app now shows Grok as not signed in and leaves the browser alone.",
      },
      {
        title: "Machines list on the phone",
        summary:
          "In the iPhone app, still in development, the Machines sheet shows its list the first time you open it.",
      },
    ],
  },
  {
    version: "0.1.62",
    date: "December 13, 2026",
    dateTime: "2026-12-13",
    summary:
      "The desktop app keeps your machines connected, Settle no longer spins without an answer and failed updates say why.",
    releaseUrl: `${RELEASE_BASE}/v0.1.62`,
    highlights: [
      {
        title: "Machines that stay connected",
        summary:
          "The desktop app now keeps up to three of your machines connected, including ones you have not opened on that device, so their thread lists stay current. A connection that drops reconnects on its own.",
      },
      {
        title: "New threads that show up",
        summary:
          "A thread you start on another machine from the desktop app now appears in the list once that machine has prepared it, also when preparing its worktree takes a while.",
      },
      {
        title: "Settle with an answer",
        summary:
          "Settle, Snooze, Hide and Archive stop waiting after 25 seconds when the machine does not confirm, and tell you the change may still apply. A thread set to Settle when done no longer holds up the others.",
      },
      {
        title: "Update failures you can see",
        summary:
          "When an app update cannot be downloaded or installed, Settings → About shows the reason. If the installer does not start, the app opens again instead of staying hidden.",
      },
      {
        title: "Updating a machine from another device",
        summary:
          "Following an update of another machine no longer gives up after ten minutes while the machine is still working on it. If an update fails and the earlier version cannot be put back at once, the machine restores it the next time the new version fails to start.",
      },
    ],
  },
  {
    version: "0.1.61",
    date: "December 12, 2026",
    dateTime: "2026-12-12",
    summary:
      "Manage tasks across machines, open threads in separate windows and pick up a pull request review on another device.",
    releaseUrl: `${RELEASE_BASE}/v0.1.61`,
    highlights: [
      {
        title: "One board for connected machines",
        summary:
          "Turn an issue into a task, filter by assignee and edit up to 50 cards together. Each card shows whether its change went through. If someone edits a task while you have it open, you can keep your changes for comparison.",
      },
      {
        title: "Thread groups and desktop windows",
        summary:
          "Group related chats from different machines. On desktop, choose Open in new window to keep a thread beside your work. Choosing it again brings the same window forward.",
      },
      {
        title: "Pull request reviews across devices",
        summary:
          "Build a review guide in Files or save a patch to read offline. Use Transfer draft to leave a private copy on the machine and load it on another device. Ryco checks the account and revisions before handing it over.",
      },
      {
        title: "Fresher issues and pull requests",
        summary:
          "Search beyond the first page of results and retry a tracker that failed without losing results from the others. Reopening a pull request reuses checks already in progress.",
      },
      {
        title: "Edits in separate windows",
        summary:
          "Two windows can stash prompts at the same time. If both edit the same review, the second window lets you copy your unsaved text.",
      },
      {
        title: "Task updates on iPhone",
        summary:
          "In the iPhone app, still in development, you can change assignees and reorder linked chats. Saved task lists stay separate when several machines update together.",
      },
    ],
  },
  {
    version: "0.1.60",
    date: "December 12, 2026",
    dateTime: "2026-12-12",
    summary:
      "Settle threads on another device, open remote threads faster and keep the same project when you switch devices.",
    releaseUrl: `${RELEASE_BASE}/v0.1.60`,
    highlights: [
      {
        title: "Settle across devices",
        summary:
          "Choose Connect and settle in the Inbox to wake an idle connection. Once Ryco sends the request, it keeps the connection open for the reply even if you close the Inbox.",
      },
      {
        title: "Faster access to remote work",
        summary:
          "The thread you open takes priority over background reads. Opening a pull request connects to the device with the selected checkout and resumes loading when that device reconnects.",
      },
      {
        title: "Project switching across devices",
        summary:
          "When you switch a draft to another device, Ryco finds the same repository and folder even if the path differs. If several copies match, you can still choose the one you want.",
      },
      {
        title: "More reliable device links",
        summary:
          "Ryco remembers a working Hub connection when a direct connection fails. Linked nodes can match a device across its direct and Hub connections. Choose Load links to check an idle device.",
      },
    ],
  },
  {
    version: "0.1.59",
    date: "December 12, 2026",
    dateTime: "2026-12-12",
    summary:
      "Keep working when another device goes offline, see newer threads in the sidebar and repair links between devices.",
    releaseUrl: `${RELEASE_BASE}/v0.1.59`,
    highlights: [
      {
        title: "Local drafts when a device is offline",
        summary:
          "New Thread warns you if the selected device is unavailable and opens a local draft when possible. If you picked a specific project, Ryco looks for the same project on this device.",
      },
      {
        title: "Clearer device links",
        summary:
          "Linked nodes shows each direction once when both devices report the same link. If one device has lost its side, choose Relink to review and restore that direction.",
      },
      {
        title: "Fresher remote threads",
        summary:
          "The Hub sidebar can pick up newer thread titles and activity after a connection drops. Desktop reconnects to recent devices when they come back online.",
      },
      {
        title: "Remote previews",
        summary:
          "Chat and Artifacts share image downloads from the device that owns the thread. Image previews retry after a reconnect, and large inline images can load in smaller pieces.",
      },
    ],
  },
  {
    version: "0.1.58",
    date: "December 12, 2026",
    dateTime: "2026-12-12",
    summary:
      "Agents can work on your other machines through linked nodes, other machines' threads stay current, and a first message that fails no longer takes its draft with it.",
    releaseUrl: `${RELEASE_BASE}/v0.1.58`,
    highlights: [
      {
        title: "Agents that work across your machines",
        summary:
          "Link two of your machines in Settings → Connections → Linked nodes, or with `ryco link`, and an agent on one can read, start, steer and wait for threads on the other, in new worktrees too, with results returning to its chat. Links work directly or through the Hub, are two-way by default, and each direction chooses whether the agent's changes wait for your approval or run on their own.",
      },
      {
        title: "Other machines stay current",
        summary:
          "A machine that dropped its connection comes back within seconds again instead of waiting up to a minute after a few drops, so its threads no longer show an old Working or Connecting state. Through the hosted app, a thread shows as working as soon as it starts.",
      },
      {
        title: "A failed first message keeps its draft",
        summary:
          "When a new thread could not start, it used to appear briefly and vanish with your message. The draft now stays in the sidebar with your message and attachments, and shows what went wrong so you can send again.",
      },
      {
        title: "Windows project folders",
        summary:
          "On Windows, a project is found by its folder whatever its letter case or slashes, so threads for pull requests, setup scripts and new worktrees no longer miss their project.",
      },
    ],
  },
  {
    version: "0.1.57",
    date: "December 10, 2026",
    dateTime: "2026-12-10",
    summary:
      "Chats can move to another computer with their work, Devin and Pi join as providers, and there is a new Issues page, guest links and a German interface for Settings.",
    releaseUrl: `${RELEASE_BASE}/v0.1.57`,
    highlights: [
      {
        title: "Continue a chat on another computer",
        summary:
          "A chat can move to another of your machines together with its uncommitted work: it opens there at once and its files follow. Messages you typed after the last reply arrive as held follow-ups, linked Tasks point to the chat's new machine, and a move that was interrupted is cleaned up on the next start.",
      },
      {
        title: "Devin and Pi",
        summary:
          "Devin and Pi are new built-in providers. Both use the MCP servers you choose for a thread. Pi also has plan mode, can import its earlier sessions and gets Ryco's Agent Control tools.",
      },
      {
        title: "Issues and pull requests",
        summary:
          "A new Issues page lists issues from Linear, GitHub, GitLab and Jira. Agents can read issues, pull requests and CI logs, and can propose pull request actions, including merging a chain of pull requests, that wait for your approval.",
      },
      {
        title: "MCP servers, skills and secrets per thread",
        summary:
          "Choose MCP servers and skills for each thread. Apps from MCP servers show in the chat, and in Claude chats they can call their own server's tools once you approve each call. Provider variables, source-control tokens and MCP server values can point to 1Password, the macOS Keychain or Windows Credential Manager instead of holding the secret.",
      },
      {
        title: "Guest links and sharing mode",
        summary:
          "Share one thread with a link that expires: the guest watches live and proposes messages that you approve. Guest links work for machines the guest's browser reaches directly. Sharing mode hides threads with tags you mark as private from lists and notification titles while your screen is shared.",
      },
      {
        title: "German, usage limits and more",
        summary:
          "Settings, Tasks, Pull requests, Automations and Statistics are available in German under Settings → Appearance → Language. When an account reaches its usage limit, a new thread can be offered another account or provider. Messages take up to 20 attachments, tables copy as text, HTML or an image, the desktop app previews a dev server that runs on another machine, dictation and read-aloud are built in, and the app has less to load when it starts.",
      },
    ],
  },
  {
    version: "0.1.56",
    date: "December 6, 2026",
    dateTime: "2026-12-06",
    summary:
      "Goals in Claude chats now run on Claude Code's own goal checks, and the goal bar shows only what it can track.",
    releaseUrl: `${RELEASE_BASE}/v0.1.56`,
    highlights: [
      {
        title: "Claude goals that check themselves",
        summary:
          "A goal set in a Claude chat now uses Claude Code's own goal support: Claude keeps working until a check finds the goal met, and the goal completes on its own when it is. The goal bar counts the checks that found it unmet, and expanding it shows the reason the last one gave.",
      },
      {
        title: "A tidier goal bar",
        summary:
          "For providers that only get the goal as a reminder, the goal bar no longer shows a timer stuck at 0:00 or the note under it, so it takes less room above the composer.",
      },
    ],
  },
  {
    version: "0.1.55",
    date: "December 4, 2026",
    dateTime: "2026-12-04",
    summary:
      "Pages and charts agents publish in a chat now show in the web app at app.ryco.space, and adding a provider instance without a label works again.",
    releaseUrl: `${RELEASE_BASE}/v0.1.55`,
    highlights: [
      {
        title: "Agent pages in the web app",
        summary:
          "Charts, tables and other pages an agent shows in a chat came up blank or without their charts in the web app at app.ryco.space. They now render there as they do in the desktop app, with their scripts, chart libraries and images.",
      },
      {
        title: "Instances without a label",
        summary:
          "Add instance did nothing when the optional Label was left empty. The instance now gets a name of its own, and a name that is already taken sends you back to the step where you can fix it.",
      },
    ],
  },
  {
    version: "0.1.54",
    date: "December 4, 2026",
    dateTime: "2026-12-04",
    summary:
      "Google Antigravity joins the providers, and Windows nodes reach every drive in the folder picker, open PowerShell or Command Prompt, and run terminals in the shell you pick.",
    releaseUrl: `${RELEASE_BASE}/v0.1.54`,
    highlights: [
      {
        title: "Google Antigravity",
        summary:
          "Run Google's Gemini agent through the Antigravity CLI you already use. Add it in Settings → Providers, sign in with the CLI's own Google login, and pick from the models your plan includes, Gemini and Claude among them. Plan mode, the access modes and your Antigravity usage limits work as they do for other providers. It is in early access.",
      },
      {
        title: "Every drive on Windows",
        summary:
          "The folder picker for adding and cloning projects now lists a Windows machine's other drives, with a drive switcher in the path bar, so a project on D: no longer needs the system file dialog.",
      },
      {
        title: "PowerShell and Command Prompt",
        summary:
          "On Windows, Open in now offers PowerShell and Command Prompt next to Windows Terminal, so a machine without Windows Terminal can still open a project in a terminal.",
      },
      {
        title: "Terminals in the shell you choose",
        summary:
          "On Windows, the menu next to New Terminal starts a terminal in PowerShell, Command Prompt, Git Bash or WSL. A terminal keeps its shell when the machine restarts, and its tab names the shell.",
      },
    ],
  },
  {
    version: "0.1.53",
    date: "December 3, 2026",
    dateTime: "2026-12-03",
    summary:
      "The strip above the message box that lists delegated threads and background work now stays within the window, so you can always close it.",
    releaseUrl: `${RELEASE_BASE}/v0.1.53`,
    highlights: [
      {
        title: "A delegation strip you can always close",
        summary:
          "With many delegated threads, working agents or Agent Control requests, the opened strip above the message box used to grow past the top of the window and take its close button with it. Its header now stays in place and the list below it scrolls.",
      },
    ],
  },
  {
    version: "0.1.52",
    date: "December 2, 2026",
    dateTime: "2026-12-02",
    summary:
      "Turning on Agent Control now reaches the threads you already have open: their agents get the Ryco tools from your next message, without starting a new chat.",
    releaseUrl: `${RELEASE_BASE}/v0.1.52`,
    highlights: [
      {
        title: "Agent Control in open threads",
        summary:
          "Threads that started while Agent Control was off, or lost it when you turned it off, get the Ryco tools from your next message once it is on again. Claude picks them up in the running session. Codex, Cursor and Copilot sessions restart and carry on with the same conversation first, so that one message takes a moment longer. OpenCode threads are unchanged.",
      },
    ],
  },
  {
    version: "0.1.51",
    date: "November 22, 2026",
    dateTime: "2026-11-22",
    summary:
      "Agents can now hand a browser tab or a terminal to you when a sign-in, a code or a decision needs a person, and they can work in the same terminals you see. You get a card and a notification, do your part, and the agent carries on.",
    releaseUrl: `${RELEASE_BASE}/v0.1.51`,
    highlights: [
      {
        title: "Sign-ins the agent hands to you",
        summary:
          "When a page in Ryco's browser needs a sign-in, a code or a captcha, the agent hands the tab to you instead of asking for credentials in chat. A card says what is needed, the thread shows Needs your answer and you get a notification. Sign in, and the agent continues by itself once the page moves on, or press Done or Won't do.",
      },
      {
        title: "What you type stays yours",
        summary:
          "While a tab is with you, agents cannot read or use it. Before the agent gets it back, password and code fields are emptied, and what the page logged or sent while you were signing in is withheld from the agent.",
      },
      {
        title: "Agents in your terminals",
        summary:
          "Agents can run commands in their thread's terminals, read what is on screen, wait for output and answer simple prompts, in the same terminals you see and can type in. An agent's terminal opens as a quiet tab. Typing into a terminal you opened asks you once per task, unless the thread has Full access.",
      },
      {
        title: "Passwords and device codes in the terminal",
        summary:
          "When a command waits for a password or a sign-in, the agent hands the terminal to you. The card shows the sign-in link and the device code with Open and Copy, and Show opens that terminal. Agents cannot type into a hidden password prompt, and what you type there never reaches them.",
      },
      {
        title: "Finish a sign-in from another device",
        summary:
          "A browser tab that waits for you on your desktop can be opened from another browser or from the iPhone app, still in development: Open tab on the card shows that one tab, for you only, until the hand-off ends.",
      },
    ],
  },
  {
    version: "0.1.50",
    date: "November 18, 2026",
    dateTime: "2026-11-18",
    summary:
      "A release of fixes from a review of the whole app: turns that could hang, git problems with unusual file names, sign-in and security hardening, plus an animated background for empty chats and an email change that keeps your verified address until the new one is confirmed.",
    releaseUrl: `${RELEASE_BASE}/v0.1.50`,
    highlights: [
      {
        title: "Turns that no longer hang",
        summary:
          "A newer Codex, Cursor or Grok CLI that sends a message this version does not know no longer leaves a thread on Working or drops the connection mid-turn. An agent process that crashed is noticed at once instead of after several minutes, an approval that Codex withdrew clears its card, and a stopped turn is saved once.",
      },
      {
        title: "Git with real-world file names and branches",
        summary:
          "Files with umlauts, spaces or quotes in their names can be staged and committed. Opening a pull request in a worktree no longer resets a local branch that has commits you have not pushed, and creating a worktree in a large repository copies the files your .worktreeinclude names instead of timing out.",
      },
      {
        title: "Sign-in and access hardening",
        summary:
          "Leaving a Hub now ends the sessions and pairing codes it had vouched for. Only owners can change a project's picture, a damaged signing key is replaced instead of used, old sign-in records are cleaned up, and a machine whose clock is slightly off can connect to Ryco Cloud again.",
      },
      {
        title: "Email change keeps your verified address",
        summary:
          "On Ryco Cloud, a new email address stays pending until you confirm it, so password sign-in and reset keep working with the old one in the meantime. The account screen shows the pending address with resend and cancel, and password sign-in in the browser now includes the anti-bot check. This needs a Ryco Cloud update that follows this release.",
      },
      {
        title: "Chats: background, files and steered turns",
        summary:
          "Empty chats get an animated background; choose Flow field, Halftone or Off under Settings → Appearance → Interface → Chat background. When you delete the last conversation of a chat you can choose Also delete files. Statistics count all the work of a Claude turn you steered, and opening a thread from a message link no longer pulls you back while the turn streams.",
      },
      {
        title: "Desktop, terminals and the iPhone app",
        summary:
          "On Windows and Linux the desktop app quits when you close its window, and closing a terminal on Windows ends its shell. Menu actions open the app when no window is open. Devices that are not showing a terminal no longer download its history. In the iPhone app, still in development, you can enter the code from a verification email and delete a chat with its files.",
      },
    ],
  },
  {
    version: "0.1.49",
    date: "November 15, 2026",
    dateTime: "2026-11-15",
    summary:
      "The desktop app keeps its connections to your other machines through reloads, network changes and a Hub that was briefly unreachable, and reconnects your recently used machines when it starts.",
    releaseUrl: `${RELEASE_BASE}/v0.1.49`,
    highlights: [
      {
        title: "Recent machines ready when the app starts",
        summary:
          "The desktop app remembers the last three machines you used on Ryco Cloud and connects them again when it starts, when you come back to it after it was in the background, and after a reload, so opening one of their threads no longer waits for a fresh connection. A machine that cannot be reached is left alone for a few minutes instead of being retried.",
      },
      {
        title: "Machines reconnect after a reload",
        summary:
          "After View → Reload, a crashed window that recovered, or closing the window and opening it again, threads on your other machines connect again on their own instead of staying disconnected until the app was minimized for a while.",
      },
      {
        title: "Signed in even when the Hub was unreachable at start",
        summary:
          "If the desktop app starts while Ryco Cloud cannot be reached, for example offline or on a captive network, it keeps your sign-in and tries again on its own, at once when the network comes back or the Mac wakes, instead of asking you to sign in.",
      },
      {
        title: "Faster recovery after a network change",
        summary:
          "When the Mac wakes, is unlocked or its network comes back, the desktop app checks its Ryco Cloud connection right away, so new connections no longer wait up to 45 seconds on a connection that died with the old network.",
      },
    ],
  },
  {
    version: "0.1.48",
    date: "November 14, 2026",
    dateTime: "2026-11-14",
    summary:
      "Send while a file is still uploading, move a thread to another project, an optional suggestion for your next prompt, and Statistics that count sessions run outside Ryco.",
    releaseUrl: `${RELEASE_BASE}/v0.1.48`,
    highlights: [
      {
        title: "Send while attachments upload",
        summary:
          "Send no longer waits for a file to finish uploading. The message is held with its upload progress and goes out when the uploads are done; Cancel puts it back into the composer. If an upload fails you can retry, send without the file or cancel.",
      },
      {
        title: "Move a thread to another project",
        summary:
          "A thread's menu has Move to project, with the machine's other projects and No project. The thread keeps its history and works in the new project from its next message. Undo and diffs for turns from before the move are no longer offered.",
      },
      {
        title: "A suggestion for your next prompt",
        summary:
          "With Settings → Chat → Suggestions → Suggest next prompt turned on, the empty composer shows a predicted next message after a Claude or Codex turn. Tab fills it in and Escape hides it. It is off by default.",
      },
      {
        title: "Statistics for the whole machine",
        summary:
          "Statistics → Activity has a Ryco | This machine switch. This machine also counts the Claude Code and Codex sessions run outside Ryco, with estimated tokens and cost split between Ryco and outside it.",
      },
      {
        title: "Fixes in chats, diffs and terminals",
        summary:
          "A chat opened at its end stays at its end when the header grows. Jumping between changes in the Diff panel reaches files that were not drawn yet and no longer fights your scrolling. A terminal's history no longer prints stray answers at the prompt after a reconnect. A Claude error such as a missing model is no longer reported as a lost session, and a Cursor request fails at once when its agent has stopped instead of hanging.",
      },
      {
        title: "Less kept in the browser on Ryco Cloud",
        summary:
          "On Ryco Cloud in the browser, messages waiting for their uploads, comparison selections and saved browser-panel sites now stay in memory instead of the browser's local storage. The desktop app writes its settings and saved machines readable by your user only.",
      },
    ],
  },
  {
    version: "0.1.47",
    date: "November 11, 2026",
    dateTime: "2026-11-11",
    summary:
      "Automations that run without a project, a choice of app icons, and an iPhone app with a page per machine, open source licenses and calmer offline machines.",
    releaseUrl: `${RELEASE_BASE}/v0.1.47`,
    highlights: [
      {
        title: "Automations without a project",
        summary:
          "The Automations dialog has a No project entry. A schedule there starts a new chat on each run, or sends its prompt into one chat you pick.",
      },
      {
        title: "A choice of app icons",
        summary:
          "Ryco can wear a Light, Dark, Ember or Ignition icon on macOS, Windows and Linux, and in the iPhone app, still in development.",
      },
      {
        title: "A machine that can't be reached says so calmly",
        summary:
          "A machine that is off, asleep or on another network now reads as offline with a short sentence and a retry, instead of a technical error.",
      },
      {
        title: "A page for every machine on the phone",
        summary:
          "In the iPhone app, still in development, the machines sheet lists each machine with its status, and a tap opens its own page with its actions, settings and access. Settings shows Machines once.",
      },
      {
        title: "Schedules set up like a chat, and open source licenses",
        summary:
          "On the phone, a schedule now uses the same model picker and menu as a chat. Settings → About lists the open source licenses of everything the app ships.",
      },
    ],
  },
  {
    version: "0.1.46",
    date: "November 10, 2026",
    dateTime: "2026-11-10",
    summary:
      "Ryco sends and stores far less: reconnects resume instead of loading everything again, images arrive as previews, a recurring server freeze is gone, and agent pages can be zoomed.",
    releaseUrl: `${RELEASE_BASE}/v0.1.46`,
    highlights: [
      {
        title: "Reconnects that pick up where they left off",
        summary:
          "After a network change, a wake from sleep or a switch between machines, Ryco now fetches only what changed instead of the whole thread list and every open thread. Terminal output goes only to windows that show that terminal, and hidden tabs do far less work.",
      },
      {
        title: "Lighter threads, files and diffs",
        summary:
          "Long tool output and very long messages arrive as a preview with the rest one click away. Files, file trees and local changes that have not changed are no longer downloaded again, and large diffs load file by file.",
      },
      {
        title: "Images as previews, cached for good",
        summary:
          "Images in a chat load as small previews and open in full size on click. Once loaded, images, project icons and avatars stay cached instead of being fetched again after an hour.",
      },
      {
        title: "Zoom for agent pages and images",
        summary:
          "Pages an agent publishes can be zoomed with buttons, the keyboard or a pinch, and fitted to the panel width. Images zoom at the pointer and can be dragged around.",
      },
      {
        title: "No more freezes, and a smaller database",
        summary:
          "A cleanup that paused the server for several seconds every few hours now runs without anyone noticing. Settings → Storage lists old database backups and offers “Compact now” when the database holds a lot of unused space.",
      },
      {
        title: "A quicker, more complete iPhone app",
        summary:
          "The iPhone app, still in development, shows images, pages and files an agent attached, keeps its connection through a short app switch and opens faster with large saved data. Approval and question alerts show the command or question, and the app icon carries a badge.",
      },
    ],
  },
  {
    version: "0.1.45",
    date: "November 10, 2026",
    dateTime: "2026-11-10",
    summary:
      "Claude Fable 5.2, automations that start on a webhook, Statistics costs from the same price list as Usage, and the coming iPhone app gains a desktop-style composer.",
    releaseUrl: `${RELEASE_BASE}/v0.1.45`,
    highlights: [
      {
        title: "Claude Fable 5.2",
        summary:
          "Fable 5.2 joins the model picker with Fast mode and a choice of 200k or 1M context, and choosing plain “fable” now means Fable 5.2. It shows up once Claude Code is v2.1.321 or newer.",
      },
      {
        title: "Automations that start on a webhook",
        summary:
          "An automation can now run when its webhook is called, so a GitHub webhook, a GitHub Actions step or a curl request starts it. Its editor shows the URL, the secret and ready-made snippets. The Ryco Cloud URL follows once Cloud supports it.",
      },
      {
        title: "Statistics costs you can trust",
        summary:
          "Settings → Statistics now prices usage with the same price list and custom prices as Usage, so current models such as Opus 5.5 and GPT-6 have a cost. Cache writes and Fast mode are billed at their own rates from now on.",
      },
      {
        title: "What's new, in the app",
        summary:
          "Settings → About and the command palette open a What's new dialog, which also appears once after an update. Each GitHub release opens with the same notes.",
      },
      {
        title: "A desktop-style composer on the phone",
        summary:
          "The iPhone app, still in development, gets a composer laid out like the desktop one, with provider tabs in the model picker and a tuning dial. A machine picker with status rings sits on every tab, and a chat keeps following a new turn without jumping when you scroll up.",
      },
      {
        title: "More of Ryco on the phone",
        summary:
          "The iPhone app imports Codex and Claude Code conversations, copies projects between machines, edits project settings, and runs chats without a project, with goals and plan actions. It can also message a subagent, search inside a chat and resume after a usage limit.",
      },
    ],
  },
  {
    version: "0.1.44",
    date: "November 9, 2026",
    dateTime: "2026-11-09",
    summary:
      "Full access agents drive simulators without asking, a new Ryco Cloud sign-in, and the coming iPhone app gains Git, files, scripts, dev servers and scheduled tasks.",
    releaseUrl: `${RELEASE_BASE}/v0.1.44`,
    highlights: [
      {
        title: "Devices without the prompts",
        summary:
          "A chat in Full access can boot, attach and control simulators and emulators on its own, so an agent testing your app no longer stops to ask at every tap.",
      },
      {
        title: "A new Cloud sign-in",
        summary: "Signing in to Ryco Cloud opens on a redesigned split-screen page.",
      },
      {
        title: "Your projects on the phone",
        summary:
          "The iPhone app, still in development, now covers branches, commits, staging, compare and blame, edits files and searches inside them, runs project scripts and dev servers with a browser preview, manages simulators, browses issues, Actions and Jira, and lists scheduled tasks.",
      },
    ],
  },
  {
    version: "0.1.43",
    date: "November 9, 2026",
    dateTime: "2026-11-09",
    summary:
      "A thread list that survives SQLite 3.54, and the coming iPhone app gains tabs, pull request review and Tasks.",
    releaseUrl: `${RELEASE_BASE}/v0.1.43`,
    highlights: [
      {
        title: "Thread lists keep loading",
        summary:
          "A held follow-up queue no longer breaks the thread list on machines with SQLite 3.54.",
      },
      {
        title: "Pull requests on the phone",
        summary:
          "The iPhone app's new PRs tab opens a pull request, reviews it file by file with viewed state and line comments, and edits its title, reviewers and labels while checks update live.",
      },
      {
        title: "A phone app with tabs",
        summary:
          "Chats, global search, usage, Tasks and Settings each get a tab. Tasks span every machine, can be captured from anywhere and start a chat in one tap, and the chat screen gains a floating header with live status.",
      },
    ],
  },
  {
    version: "0.1.42",
    date: "November 8, 2026",
    dateTime: "2026-11-08",
    summary:
      "Queued messages from agents and automations go out without a review stop, and the coming iPhone app gets swipe actions, dictation, a share extension and richer notifications.",
    releaseUrl: `${RELEASE_BASE}/v0.1.42`,
    highlights: [
      {
        title: "Automations keep moving",
        summary:
          "A message an agent or automation queued sends without the Claude resume review, and Claude wake turns keep the tools bound to that turn.",
      },
      {
        title: "Quicker on the phone",
        summary:
          "In the iPhone app, swipe a chat to pin or archive it, search messages, dictate on the device, attach any file, share into Ryco from other apps, and act on notifications without opening the app. A Live Activity and a widget show what your agents are doing.",
      },
    ],
  },
  {
    version: "0.1.41",
    date: "November 7, 2026",
    dateTime: "2026-11-07",
    summary: "Computer Use reads more clearly in the chat and stays on for normal sends.",
    releaseUrl: `${RELEASE_BASE}/v0.1.41`,
    highlights: [
      {
        title: "Computer Use in plain words",
        summary:
          "Computer Use calls show in the chat as what they do, not as tool names, and normal sends no longer skip Computer Use on a Mac where it is granted.",
      },
      {
        title: "Sturdier on macOS",
        summary:
          "Several chats can keep using the computer after one brings an app to the front, and Mac releases sign and staple more reliably.",
      },
    ],
  },
  {
    version: "0.1.40",
    date: "November 7, 2026",
    dateTime: "2026-11-07",
    summary: "Computer Use recognises your Mac when you connect through Ryco Cloud.",
    releaseUrl: `${RELEASE_BASE}/v0.1.40`,
    highlights: [
      {
        title: "Computer Use through Cloud",
        summary:
          "Ryco knows this Mac by its Cloud id too, so Computer Use works from chats you open through Ryco Cloud.",
      },
    ],
  },
  {
    version: "0.1.39",
    date: "November 7, 2026",
    dateTime: "2026-11-07",
    summary:
      "Simulators and emulators in the chat, Computer Use as its own signed app, and several chats at the computer at once.",
    releaseUrl: `${RELEASE_BASE}/v0.1.39`,
    highlights: [
      {
        title: "Phones next to the chat",
        summary:
          "Run an iOS Simulator or Android emulator inside Ryco with live video and touch, keys, paste and rotation, float it over the chat or keep it in a tab, and view it in 3D. Agents read its screen and drive it, a setup wizard installs what is missing, and it streams through Cloud to the browser and phone too.",
      },
      {
        title: "Computer Use, set up in one click",
        summary:
          "Computer Use runs as its own signed helper app with one-button setup, approval per app and Input Monitoring only if you want it. Several chats can use the computer at the same time, and the menu bar shows one calm status.",
      },
      {
        title: "Codex asks in the chat",
        summary:
          "When Codex needs an answer from an MCP server, such as an app approval for OpenAI's Computer Use, the question appears in the chat.",
      },
      {
        title: "Composer and copies",
        summary:
          "The composer footer is simpler, the model picker groups providers in tabs along the top, and folders that aren't Git repositories copy to another machine too.",
      },
    ],
  },
  {
    version: "0.1.38",
    date: "November 6, 2026",
    dateTime: "2026-11-06",
    summary:
      "Redesigned settings for every device at once, projects you can copy to another machine, and a rounder, calmer window.",
    releaseUrl: `${RELEASE_BASE}/v0.1.38`,
    highlights: [
      {
        title: "Settings for every device",
        summary:
          "One settings page covers this app and each of your machines. See every device's value side by side, share a setting across devices with overrides where one differs, and restore providers to the devices you choose.",
      },
      {
        title: "Copy a project to another machine",
        summary:
          "Send a project to another machine with its unpushed commits and changes, pick machines and folders when you add a project, and see every machine in the project selector.",
      },
      {
        title: "A softer look",
        summary:
          "Rounded corners throughout, solid dialog buttons, a translucent Mac window without dark flashes, and drafts that wait in the Inbox until you finish them.",
      },
    ],
  },
  {
    version: "0.1.37",
    date: "November 1, 2026",
    dateTime: "2026-11-01",
    summary:
      "Chat tabs, VS Code themes, agents that watch and wait for you, updates that install themselves, and a markedly faster app.",
    releaseUrl: `${RELEASE_BASE}/v0.1.37`,
    highlights: [
      {
        title: "Tabs, forks and other machines",
        summary:
          "Open chats stay as tabs in the chat header. A side chat continues as its own forked thread (⌘⌥S), Fork from here can carry a conversation to another of your machines, and whole Codex and Claude Code projects import in one go.",
      },
      {
        title: "Agents that watch, wait and ask",
        summary:
          "Agents can watch a command and wake only when its output changes, link the pull requests they open to their chat, move into a new worktree and carry on, and ask for an API key through a private card that writes it to your .env, never into the chat. You can message a running Claude subagent without stopping it, and cap how deep agents delegate.",
      },
      {
        title: "Review against any branch",
        summary:
          "The diff panel compares your working tree with any branch, jumps between hunks and browses changed files as a tree. The Create PR dialog takes your own title and description, opens drafts and commits local changes first.",
      },
      {
        title: "Make it yours",
        summary:
          "Import VS Code color themes with contrast repair and light/dark pairing, pick dark mode's palette on its own, make text and borders stronger or softer, and export your preferences to set up another machine.",
      },
      {
        title: "Updates that look after themselves",
        summary:
          "With automatic updates on, the desktop app downloads updates and installs them when you quit, and CLI nodes and provider CLIs update while nobody is using them; ryco update does the same from a terminal. Ryco Nightly is now its own app, with its own data and update channel.",
      },
      {
        title: "Faster everywhere",
        summary:
          "Code highlighting runs on a WebAssembly highlighter about ten times faster than before, long streaming answers update in about a millisecond, live streaming to remote clients uses roughly half the traffic, and pull request badges spend about 78% fewer GitHub API points.",
      },
    ],
  },
  {
    version: "0.1.36",
    date: "October 30, 2026",
    dateTime: "2026-10-30",
    summary:
      "One-click updates for every machine, pull requests you can ship and watch from anywhere, a follow-up queue that lives on the node, and goals agents keep working toward.",
    releaseUrl: `${RELEASE_BASE}/v0.1.36`,
    highlights: [
      {
        title: "Update everything in one click",
        summary:
          "Update every machine, its provider CLIs and the app itself from one button, on desktop or phone, and leave out any update you want to skip. A node update that fails to start rolls back on its own, database included.",
      },
      {
        title: "Ship, watch and fix pull requests",
        summary:
          "Ship commits, pushes and opens the pull request in one click from the Crown. Agents watch a pull request instead of polling and wake when a check fails or someone reviews, Auto-fix CI turns failures into fixes, and every pull request that needs you, across repositories and machines, sits on one page.",
      },
      {
        title: "A queue and goals on the node",
        summary:
          "Messages you send to a busy chat queue on the node and go out in order, even with every window closed. Give a thread a goal and it keeps working after each clean turn until the agent marks it done or blocked. Schedules can run on weekdays at a set time, or feed an existing chat as a heartbeat.",
      },
      {
        title: "Keyboard first",
        summary:
          "Open any file with ⌘P, search contents with ⇧⌘F, go back and forward with ⌘[ and ⌘], close and reopen tabs with ⌘W and ⇧⌘T, jump to the next thread that needs you, and settle or snooze many inbox threads at once with one Undo.",
      },
      {
        title: "Write, quote and undo",
        summary:
          "Large pastes fold into attachments, ↑ recalls earlier prompts, assistant text can be quoted back as a chip with your comment, and macOS app windows drop straight into the composer. Edit an earlier prompt and keep the agent's file changes, or undo a turn's changes with a rescue snapshot taken first.",
      },
      {
        title: "Providers, usage and alerts",
        summary:
          "Sign in to Codex, Claude, Cursor, Grok and OpenCode from Settings, run OpenCode 2, and compact Claude and Codex conversations on request. Statistics gains a Today recap and cost by token type, and Ryco alerts you with toasts, notifications, sound and a badge when any connected thread finishes or needs you.",
      },
      {
        title: "A sturdier node",
        summary:
          "Ryco keeps the machine awake while agents work, runs them at a lower CPU priority, backs up the database before every migration and adds ryco db backup, ryco db restore and ryco doctor. Git actions keep running through dropped connections and pick up again after reconnecting.",
      },
    ],
  },
  {
    version: "0.1.35",
    date: "October 21, 2026",
    dateTime: "2026-10-21",
    summary: "A calmer Hub inbox that follows each machine's own settled state.",
    releaseUrl: `${RELEASE_BASE}/v0.1.35`,
    highlights: [
      {
        title: "Old errors stop topping the inbox",
        summary:
          "The Hub takes the settled state from your machines, so a thread that failed earlier and was dealt with no longer floats to the top of the inbox.",
      },
    ],
  },
  {
    version: "0.1.34",
    date: "October 20, 2026",
    dateTime: "2026-10-20",
    summary: "Machines report their Ryco version when they connect to the Hub.",
    releaseUrl: `${RELEASE_BASE}/v0.1.34`,
    highlights: [
      {
        title: "Know what each machine runs",
        summary:
          "A node reports its version when it connects to the Hub, so the apps can tell which machines are behind.",
      },
    ],
  },
  {
    version: "0.1.33",
    date: "October 20, 2026",
    dateTime: "2026-10-20",
    summary:
      "Tasks inside Ryco, a translucent Mac window, thread artifacts, and instant switching between your machines.",
    releaseUrl: `${RELEASE_BASE}/v0.1.33`,
    highlights: [
      {
        title: "Tasks, built in",
        summary:
          "A Tasks workspace keeps your to-do list next to your chats. Start a chat from a task and it stays linked to it.",
      },
      {
        title: "Switch machines instantly",
        summary:
          "Ryco keeps recent machines warm, so moving between them through the Hub is instant and project icons stay in place.",
      },
      {
        title: "A translucent window on macOS",
        summary: "The desktop app can let your wallpaper through, with adjustable translucency.",
      },
      {
        title: "Mentions, artifacts and terminals",
        summary:
          "Drag a thread into the composer to mention it, find a thread's pages and files in its own Artifacts tab, and see terminal counts and running status across thread views.",
      },
      {
        title: "Git text your way",
        summary:
          "Give Ryco your own instructions for generated commit messages and pull request text. Idle temporary chat folders clean themselves up.",
      },
    ],
  },
  {
    version: "0.1.32",
    date: "October 16, 2026",
    dateTime: "2026-10-16",
    summary:
      "Fork any chat, edit queued messages, follow worktree setup live, and open, reconnect and boot noticeably faster.",
    releaseUrl: `${RELEASE_BASE}/v0.1.32`,
    highlights: [
      {
        title: "Fork a chat",
        summary:
          "Branch any conversation into a new thread and take it in another direction, on desktop, web and mobile.",
      },
      {
        title: "Edit what's queued",
        summary:
          "Queued messages can be edited before they send, and background subagents fold into one work-log row, grouped by the batch that spawned them.",
      },
      {
        title: "Worktrees that tell you more",
        summary:
          "Watch worktree setup progress live, switch a new thread to a worktree in one click, see each checkout's disk usage, and link several pull requests to one workspace.",
      },
      {
        title: "Usage through CLIProxyAPI",
        summary:
          "Accounts routed through a CLIProxyAPI hub show their usage in Ryco like any other provider.",
      },
      {
        title: "Faster to open",
        summary:
          "Cold boot, first page opens and reconnects are quicker, and archived threads travel as slim stubs instead of full records.",
      },
      {
        title: "Stronger Hub sessions",
        summary:
          "Relay tickets are now minted by the Hub over your account connection, relay responses are compressed inside the encrypted payload, and credentials never reach the client's copy of the server settings.",
      },
    ],
  },
  {
    version: "0.1.31",
    date: "October 10, 2026",
    dateTime: "2026-10-10",
    summary:
      "Live work chapters, a pull requests page, settings as their own page, chats without a project, and new speed and context options for Codex and Claude.",
    releaseUrl: `${RELEASE_BASE}/v0.1.31`,
    highlights: [
      {
        title: "Watch the work as it happens",
        summary:
          "A running turn reads as live chapters with a reasoning timeline, and the inbox uses compact rows with status glyphs and motion.",
      },
      {
        title: "Pull requests, front and centre",
        summary:
          "A dedicated pull requests page and a workspace pull request tab, image previews in pull requests and diffs, and inline HTML previews on mobile and web.",
      },
      {
        title: "The Crown and a new settings page",
        summary:
          "The overview rail shows the project's logo, clickable CI checks, workflow cards, git actions and per-worktree Notes. Settings moved to a dedicated page, with morphing dialogs throughout.",
      },
      {
        title: "Projects, workspaces and chats",
        summary:
          "A projects map, safe workspace deletion and an Automations dialog that tells you about missed runs. Chats can start without a project and be promoted into one later.",
      },
      {
        title: "Speed and context options",
        summary:
          "Codex gains an Ultrafast speed tier; Claude Opus 5.5 gains fast mode and a 1M context window, now the default. The composer tunes models in place and the context meter shows Claude's prompt cache. Model comparison launches were retired.",
      },
      {
        title: "Cloud that heals itself",
        summary:
          "Cloud connections recover on their own, hosted browser sessions persist across devices, device trust gaps are closed, and thread history in Cloud is opt-in. Standalone MCP clients can use Agent Control with approval-gated thread and workspace actions.",
      },
    ],
  },
  {
    version: "0.1.30",
    date: "October 1, 2026",
    dateTime: "2026-10-01",
    summary:
      "Set a machine up for your other devices with ryco setup, keep it running as a background service, and resume streams after a reconnect.",
    releaseUrl: `${RELEASE_BASE}/v0.1.30`,
    highlights: [
      {
        title: "ryco setup and a background service",
        summary:
          "An interactive guide sets up the background service, your Ryco account, Tailscale and pairing. The service starts at login and restarts if it stops.",
      },
      {
        title: "Reconnects that resume",
        summary:
          "Remote machines reconnect more resiliently, and streaming replies resume where they left off instead of starting over.",
      },
    ],
  },
  {
    version: "0.1.29",
    date: "September 30, 2026",
    dateTime: "2026-09-30",
    summary: "A fix release for draft authorization and desktop diagnostics.",
    releaseUrl: `${RELEASE_BASE}/v0.1.29`,
    highlights: [
      {
        title: "Tighter drafts, working diagnostics",
        summary: "Draft requests are authorized more strictly, and desktop diagnostics work again.",
      },
    ],
  },
  {
    version: "0.1.28",
    date: "September 30, 2026",
    dateTime: "2026-09-30",
    summary:
      "Compare models side by side, keep worktrees tidy, and undo sidebar actions, with beta computer use and steadier long-running sessions.",
    releaseUrl: `${RELEASE_BASE}/v0.1.28`,
    highlights: [
      {
        title: "Compare models on the same prompt",
        summary:
          "Send one prompt to two to four models at once. Each runs in its own thread, branch, and worktree, so you can review the results side by side and keep the best one.",
      },
      {
        title: "Worktrees and project settings under control",
        summary:
          "See what worktrees use on disk, preview cleanup before anything is removed, and opt into retention rules. Submodule setup is configurable, and projects can set default models, environments, and branch prefixes for new threads.",
      },
      {
        title: "Undo, snippets, and imported history",
        summary:
          "Archive, settle, snooze, and unpin offer a five-second Undo. Completed shell code blocks can be pasted into a fresh terminal pane without running them, and existing Codex and Claude histories can be imported into Ryco.",
      },
      {
        title: "Beta computer use and optional questions",
        summary:
          "Agents can use your desktop in a beta with approvals and safety controls. Codex can ask non-blocking questions while it keeps working, and the in-app browser allows one-time sign-in popups.",
      },
      {
        title: "A calmer inbox and timeline",
        summary:
          "Inbox order stays put while turns stream, with a Pinned section and live pull request badges and stacks. Tool runs collapse into one summary row, Agent Control activity stays with its thread, and provider notices sit dismissibly above the composer.",
      },
      {
        title: "Steadier sessions and model choices",
        summary:
          "Long Codex threads resume without reloading their entire history, streaming replies are stored incrementally, and failed uploads retry after reconnecting. Claude Opus 5.5 and Sonnet 5.5 are available, favorites remember reasoning effort, and usage history covers OpenCode and Cursor.",
      },
    ],
  },
  {
    version: "0.1.27",
    date: "September 16, 2026",
    dateTime: "2026-09-16",
    summary:
      "Review code across revisions, work in multiple chats, and manage project automations with a more capable desktop workspace.",
    releaseUrl: `${RELEASE_BASE}/v0.1.27`,
    highlights: [
      {
        title: "Review the changes that matter",
        summary:
          "Compare your branch or a commit with HEAD, inspect line blame at the right revision, and navigate files without losing your place. Staged and unstaged changes get separate views with guarded staging actions.",
      },
      {
        title: "Keep several conversations in view",
        summary:
          "Split the workspace into up to four thread panes, send selected assistant text to a current, side, or new chat, and export a complete thread as Markdown. Completed messages can display bounded Mermaid diagrams.",
      },
      {
        title: "Plan and review scheduled work",
        summary:
          "Project settings gain an automation centre for schedules and recent runs. Each due run still requires its own approval, and governed workspace tools keep agent-initiated lifecycle actions under review.",
      },
      {
        title: "A smoother path from setup to editing",
        summary:
          "First-run local setup walks through providers and projects, while editor autosave protects against conflicting changes. Pending questions and approvals recover more predictably after interruptions.",
      },
      {
        title: "Clearer device and desktop control",
        summary:
          "The simulator panel gains a dedicated device frame, and macOS computer-use capture keeps its live sharing stream resilient and visible while an agent works.",
      },
    ],
  },
  {
    version: "0.1.26",
    date: "September 14, 2026",
    dateTime: "2026-09-14",
    summary:
      "Work with attachments, side questions, simulators, and more provider workflows without losing track of the main task.",
    releaseUrl: `${RELEASE_BASE}/v0.1.26`,
    highlights: [
      {
        title: "Preview more files in chat",
        summary:
          "PDF and text attachments open inside the app, and queued send retries preserve drafts and attachments. Streaming Markdown also reuses completed content to keep long answers responsive.",
      },
      {
        title: "Ask a quick side question",
        summary:
          "An isolated, read-only Side chat and /btw let you ask without derailing the current task. Approval history stays scoped to the active thread.",
      },
      {
        title: "Test on more devices",
        summary:
          "Simulator controls cover iOS and Android, including multiple simulator hosts over SSH, with lifecycle safeguards for device testing.",
      },
      {
        title: "More providers and review context",
        summary:
          "Verified ACP Registry providers can be added, OpenCode Task subagents show their lifecycles, and GitHub review remembers which files you have viewed.",
      },
      {
        title: "Worktrees and sessions stay dependable",
        summary:
          "Set a worktree branch prefix, keep Codex child cancellation predictable, and find project paths and settings directly from thread menus.",
      },
    ],
  },
  {
    version: "0.1.25",
    date: "September 11, 2026",
    dateTime: "2026-09-11",
    summary:
      "Desktop startup gets faster, local projects return reliably, and device customization and hosted Inbox preferences stay consistent.",
    releaseUrl: `${RELEASE_BASE}/v0.1.25`,
    highlights: [
      {
        title: "Get back to your local projects",
        summary:
          "Startup restores access to existing local projects and preserves device preferences. The desktop app stays responsive and requests system permissions when you use the related feature.",
      },
      {
        title: "Recognize every device",
        summary:
          "Device names stay consistent between settings and execution targets, and customizable icons help you recognize your devices across desktop, web, and mobile.",
      },
      {
        title: "A more dependable hosted Inbox",
        summary:
          "Project artwork, snooze, and auto-settle work again on hosted nodes, with Inbox preferences retained after reloads. Centered device icons and larger project names make rows easier to scan.",
      },
    ],
  },
  {
    version: "0.1.24",
    date: "September 11, 2026",
    dateTime: "2026-09-11",
    summary:
      "Cloud sign-in takes fewer steps, settings make their scope clearer, and mobile and desktop connections recover more reliably.",
    releaseUrl: `${RELEASE_BASE}/v0.1.24`,
    highlights: [
      {
        title: "Simpler Cloud sign-in",
        summary:
          "GitHub sign-in restores saved accounts, uses the default Cloud address, and enrolls desktop nodes automatically. Devices select supported encryption and credential storage without manual setup.",
      },
      {
        title: "Know which settings you are changing",
        summary:
          "This app and This browser preferences are separate from named-node settings. Appearance stays local, node configuration follows the selected node and its permissions, and advanced security controls live under Connections.",
      },
      {
        title: "Reconnect and resume with confidence",
        summary:
          "Mobile and desktop connections recover after network interruptions and node or Hub restarts. Editing becomes available again after fresh authorization and synchronization.",
      },
      {
        title: "More responsive desktop nodes",
        summary:
          "Slow project-icon reads no longer block core node services, and quitting the desktop app waits for its backend to stop. Local Mac development launchers also help Keychain retain access decisions across rebuilds.",
      },
      {
        title: "Safer diagnostic exports",
        summary:
          "Sensitive authentication headers are redacted before HTTP traces are exported, keeping credentials out of shared diagnostics.",
      },
    ],
  },
  {
    version: "0.1.23",
    date: "September 9, 2026",
    dateTime: "2026-09-09",
    summary:
      "Settings become easier to navigate, desktop quitting becomes configurable, and busy workspaces do less background work.",
    releaseUrl: `${RELEASE_BASE}/v0.1.23`,
    highlights: [
      {
        title: "Find and preview your preferences",
        summary:
          "Settings gain focused subsections, theme previews, dedicated composer controls, and shared diff layout preferences that carry through to source control.",
      },
      {
        title: "Choose how the desktop app quits",
        summary:
          "Configurable quit gestures include visible feedback and saved preferences, helping prevent accidental exits while keeping your preferred shortcut close at hand.",
      },
      {
        title: "Less background work in large projects",
        summary:
          "Sidebar activity follows visible rows, thread prewarming waits for idle time, and source control avoids redundant status refreshes while preserving current results.",
      },
      {
        title: "Attachments keep their proportions",
        summary:
          "Images attached to your messages preserve their original proportions instead of filling a fixed grid, making wide and tall images easier to inspect.",
      },
    ],
  },
  {
    version: "0.1.22",
    date: "September 7, 2026",
    dateTime: "2026-09-07",
    summary:
      "Agents can deliver generated files directly in chat, use computer controls, and share live project previews while long-running work stays easier to follow.",
    releaseUrl: `${RELEASE_BASE}/v0.1.22`,
    highlights: [
      {
        title: "Generated files stay with the conversation",
        summary:
          "Assistant messages can deliver persistent file attachments with image previews, audio and video playback, and downloads. General files can also be attached to your own turns.",
      },
      {
        title: "Computer use and live project previews",
        summary:
          "Cross-platform computer-use support, a project browser, and shared live previews bring more of the working environment into Ryco, with improved macOS permission attribution.",
      },
      {
        title: "Keep long-running work organized",
        summary:
          "Snooze threads, preview destination-aware context handoffs in the Inbox, and keep thread goals synchronized with provider runtimes. Subagent activity and liveness are clearer too.",
      },
      {
        title: "More reliable provider history and context",
        summary:
          "Missed history is recovered, failed runtimes are retired, stale requests expire, and authoritative context resets remain intact. OpenCode Go gains usage limits and context fallbacks.",
      },
      {
        title: "A smoother everyday workspace",
        summary:
          "The composer shrinks while you read, new worktrees fetch current origin refs, and resource diagnostics help explain runtime load alongside faster event processing and asset delivery.",
      },
    ],
  },
  {
    version: "0.1.21",
    date: "September 5, 2026",
    dateTime: "2026-09-05",
    summary:
      "Account login now establishes end-to-end encrypted device connections automatically whenever the client can support them.",
    releaseUrl: `${RELEASE_BASE}/v0.1.21`,
    highlights: [
      {
        title: "Encrypted without manual pairing",
        summary:
          "Desktop, mobile, and supported web clients enroll after account login, receive Hub-signed device grants, and negotiate the strongest available E2EE mode without asking users to transfer a code.",
      },
      {
        title: "Trust stays visible",
        summary:
          "Verification codes, key hashes, device enrollment, and connection security remain inspectable so automatic setup never turns trust into a hidden black box.",
      },
      {
        title: "Startup and recovery are fail-safe",
        summary:
          "Initialized node policy, bounded retries, isolated grants, and protected relay bootstrap buffering keep automatic connections reliable while failing closed on invalid or unsupported security state.",
      },
      {
        title: "OpenCode and ACP show more of the work",
        summary:
          "OpenCode now reports token usage, todos, permission types, and retries more faithfully, while ACP-backed providers normalize reasoning chunks and file diffs into shared runtime events.",
      },
    ],
  },
  {
    version: "0.1.20",
    date: "September 3, 2026",
    dateTime: "2026-09-03",
    summary: "The model picker becomes quieter and lets the available models speak for themselves.",
    releaseUrl: `${RELEASE_BASE}/v0.1.20`,
    highlights: [
      {
        title: "No more temporary model badges",
        summary:
          "The model-level NEW label and its supporting catalog metadata are removed, keeping model selection consistent as remote catalogs evolve.",
      },
    ],
  },
  {
    version: "0.1.19",
    date: "September 3, 2026",
    dateTime: "2026-09-03",
    summary:
      "Claude models can evolve between app releases while local logs and activity history stay bounded.",
    releaseUrl: `${RELEASE_BASE}/v0.1.19`,
    highlights: [
      {
        title: "Claude Fable 5.1 arrives",
        summary:
          "The Claude catalog adds Fable 5.1 with its supported effort levels, aliases, context options, and a clear upgrade prompt when the installed CLI is too old.",
      },
      {
        title: "Model updates no longer require an app release",
        summary:
          "A validated remote manifest can refresh Claude model metadata, with last-known-good caching and the bundled catalog as safe fallbacks.",
      },
      {
        title: "User data growth stays controlled",
        summary:
          "Old provider logs are swept, native and canonical streams rotate independently, and oversized activity payloads are bounded before reaching persistent history.",
      },
    ],
  },
  {
    version: "0.1.18",
    date: "August 31, 2026",
    dateTime: "2026-08-31",
    summary:
      "A calmer Inbox uses less work while idle and can safely settle inactive tasks for you.",
    releaseUrl: `${RELEASE_BASE}/v0.1.18`,
    highlights: [
      {
        title: "Less rendering when nothing changes",
        summary:
          "The Inbox reduces compositor and off-screen rendering work, improving efficiency without relying on constant polling.",
      },
      {
        title: "Optional automatic settling",
        summary:
          "A shared web and native setting can settle inactive tasks after a chosen delay, with centralized safeguards and exact boundary scheduling.",
      },
    ],
  },
  {
    version: "0.1.17",
    date: "August 30, 2026",
    dateTime: "2026-08-30",
    summary: "macOS releases now focus on the Apple Silicon systems Ryco actively supports.",
    releaseUrl: `${RELEASE_BASE}/v0.1.17`,
    highlights: [
      {
        title: "A simpler macOS release path",
        summary:
          "Intel builds and universal updater merging are removed, while local packaging, downloads, and support guidance consistently target Apple Silicon.",
      },
    ],
  },
  {
    version: "0.1.16",
    date: "August 30, 2026",
    dateTime: "2026-08-30",
    summary:
      "Local projects resolve to one clear device target, and interrupted diagnostics explain themselves without sounding like failures.",
    releaseUrl: `${RELEASE_BASE}/v0.1.16`,
    highlights: [
      {
        title: "One canonical local workspace",
        summary:
          "Desktop remains the source of truth for local projects and This device execution, preventing a Hub alias from creating duplicate workspaces or connections.",
      },
      {
        title: "Interruptions are not failures",
        summary:
          "Interrupted diagnostic spans remain visible with neutral presentation instead of inheriting stale causes or alarming failure styling.",
      },
    ],
  },
  {
    version: "0.1.15",
    date: "August 30, 2026",
    dateTime: "2026-08-30",
    summary:
      "Provider sessions, workspace content, and long-running threads now stay safer and more predictable through failures.",
    releaseUrl: `${RELEASE_BASE}/v0.1.15`,
    highlights: [
      {
        title: "Workspace images stay inside the workspace",
        summary:
          "Markdown images now load through the contained binary file boundary, with strict path checks, raster validation, private caching, and hardened download headers.",
      },
      {
        title: "Provider sessions recover cleanly",
        summary:
          "Authenticated health checks, durable resumes, cancellation-safe prompts, recovered child approvals, and shared local server ownership prevent duplicate processes and stuck sessions.",
      },
      {
        title: "Failures remain visible and actionable",
        summary:
          "Pull-request polling reports provider failures with bounded backoff, model catalogs survive transient outages, and temporarily unavailable selections remain visible instead of silently changing.",
      },
      {
        title: "Long histories replay reliably",
        summary:
          "Projection recovery resumes from the durable event high-water mark, while bounded title retries repair temporary generation failures without blocking thread creation.",
      },
      {
        title: "Large inputs stay responsive",
        summary:
          "Linear-time protocol framing, bounded composer link parsing, and provider-neutral subagent model and effort metadata improve performance and make delegated work easier to understand.",
      },
    ],
  },
  {
    version: "0.1.14",
    date: "August 30, 2026",
    dateTime: "2026-08-30",
    summary:
      "Everyday agent work becomes safer and more resilient, from reconnects and worktrees to attachments and provider controls.",
    releaseUrl: `${RELEASE_BASE}/v0.1.14`,
    highlights: [
      {
        title: "Files reach the providers that can use them",
        summary:
          "Provider-aware attachments add bounded general-file support, preserve workspace references elsewhere, and harden server reads against unsafe paths and file swaps.",
      },
      {
        title: "Sessions recover instead of getting stuck",
        summary:
          "Reconnect refreshes, bounded activity persistence, safer interrupts, terminal snapshots, and startup reconciliation keep long-running work responsive through failures.",
      },
      {
        title: "Worktrees repair themselves",
        summary:
          "New worktrees initialize submodules, missing recorded worktrees can be recreated, partial bootstraps can be retried, and feature branches publish under the correct name.",
      },
      {
        title: "Provider lifecycles get sharper",
        summary:
          "Context compaction, stable subagent attribution, hardened child sessions, current multi-agent events, and recoverable approvals improve behavior across providers.",
      },
      {
        title: "Faster controls with clearer feedback",
        summary:
          "Provider settings gain a responsive master-detail editor, threads gain keyboard pinning, and native session failures now explain what users can safely do next.",
      },
    ],
  },
  {
    version: "0.1.13",
    date: "August 30, 2026",
    dateTime: "2026-08-30",
    summary:
      "Hosted node configuration now reaches native clients reliably across startup and reconnect.",
    releaseUrl: `${RELEASE_BASE}/v0.1.13`,
    highlights: [
      {
        title: "Native clients see the right node configuration",
        summary:
          "Hub configuration projection is repaired so phone and desktop clients stay aligned with the node they are actually using.",
      },
    ],
  },
  {
    version: "0.1.12",
    date: "August 29, 2026",
    dateTime: "2026-08-29",
    summary: "Desktop settings remain bound to the node that owns them, even as routing changes.",
    releaseUrl: `${RELEASE_BASE}/v0.1.12`,
    highlights: [
      {
        title: "Desktop settings stay on their machine",
        summary:
          "Routed desktop sessions keep settings reads and writes on the intended node instead of silently falling back to another environment.",
      },
    ],
  },
  {
    version: "0.1.11",
    date: "August 29, 2026",
    dateTime: "2026-08-29",
    summary: "Selecting another node now routes its settings requests to the correct machine.",
    releaseUrl: `${RELEASE_BASE}/v0.1.11`,
    highlights: [
      {
        title: "Settings follow the selected node",
        summary:
          "Machine-specific settings now load and save through the active routed connection, making multi-node administration predictable.",
      },
    ],
  },
  {
    version: "0.1.10",
    date: "August 29, 2026",
    dateTime: "2026-08-29",
    summary:
      "Cross-node trust, hosted recovery, and machine-scoped settings become safer and clearer.",
    releaseUrl: `${RELEASE_BASE}/v0.1.10`,
    highlights: [
      {
        title: "Stronger cross-node boundaries",
        summary:
          "Trust establishment, request targeting, and client parity are hardened so remote nodes agree on identity and authority before accepting work.",
      },
      {
        title: "Hosted sessions recover without losing their place",
        summary:
          "Cold routes survive node recovery, desktop claims retry safely, and mobile source-control connections stay fenced to their active lifecycle.",
      },
      {
        title: "Settings explain where they live",
        summary:
          "Machine-scoped values now show their provenance, making it easier to understand which node owns each setting.",
      },
      {
        title: "A browsable release history",
        summary:
          "The marketing site gains a dedicated changelog with editorial summaries and direct links to every public release.",
      },
    ],
  },
  {
    version: "0.1.9",
    date: "August 29, 2026",
    dateTime: "2026-08-29",
    summary:
      "Ryco grows from a desktop workspace into a secure, cross-device control plane for coding agents.",
    releaseUrl: `${RELEASE_BASE}/v0.1.9`,
    highlights: [
      {
        title: "Ryco goes mobile",
        summary:
          "A native iOS app brings threads, reviews, connections, settings, model controls, and Hub authentication to the phone experience.",
      },
      {
        title: "Secure hosted access",
        summary:
          "Hosted Hub onboarding, relay recovery, node management, passkeys, account security, and end-to-end encrypted channels make remote work safer and more resilient.",
      },
      {
        title: "One runtime across every client",
        summary:
          "The shared client runtime now owns transport, connection supervision, authorization, relay behavior, and core state for web, desktop, and mobile.",
      },
      {
        title: "A calmer way to track work",
        summary:
          "AI Focus ranks the unified inbox while timeline folds, a chat minimap, richer statistics, and subagent observability keep busy workspaces legible.",
      },
      {
        title: "More agents, stronger handoffs",
        summary:
          "Grok joins the provider roster, durable cross-provider handoffs preserve context, and automatic runtime mode keeps sessions aligned with each client.",
      },
    ],
  },
  {
    version: "0.1.8",
    date: "July 11, 2026",
    dateTime: "2026-07-11",
    summary:
      "Search, planning, and pull request preparation move closer to the conversation where the work happens.",
    releaseUrl: `${RELEASE_BASE}/v0.1.8`,
    highlights: [
      {
        title: "Ask before you build",
        summary:
          "Ask mode is available across providers and the composer, giving research and planning turns a clear home before implementation begins.",
      },
      {
        title: "Find any message faster",
        summary:
          "Message search is now part of the command palette, so long-running threads stay easy to navigate.",
      },
      {
        title: "Pull request drafts from real changes",
        summary:
          "A dedicated PR content generator turns the actual change set into a useful GitHub pull request title and description.",
      },
      {
        title: "A public home for Ryco",
        summary:
          "The standalone marketing site launched with real product views, provider details, downloads, and a clearer introduction to the project.",
      },
    ],
  },
  {
    version: "0.1.7",
    date: "July 2, 2026",
    dateTime: "2026-07-02",
    summary:
      "Managed subagents become easier to follow, measure, and control across active projects.",
    releaseUrl: `${RELEASE_BASE}/v0.1.7`,
    highlights: [
      {
        title: "Subagents become first-class work",
        summary:
          "Managed thread orchestration, reliable replay and interrupts, stable codenames, and recognizable avatars make delegated work easier to follow.",
      },
      {
        title: "Workspace statistics arrive",
        summary:
          "New server queries and UI panels expose activity and usage patterns without sending operational data away from Ryco.",
      },
      {
        title: "A more useful overview",
        summary:
          "The overview panel gains a flexible layout system and an interactive design lab for refining the workspace around current work.",
      },
      {
        title: "Provider controls get sharper",
        summary:
          "Claude Fable 5 and ultracode effort are supported, provider update checks can be disabled, and thread rows can be renamed in place.",
      },
    ],
  },
  {
    version: "0.1.6",
    date: "June 17, 2026",
    dateTime: "2026-06-17",
    summary:
      "Subagent activity gets its own workspace while diagnostics make runtime behavior easier to inspect.",
    releaseUrl: `${RELEASE_BASE}/v0.1.6`,
    highlights: [
      {
        title: "Dedicated subagent panels",
        summary:
          "Live subagent streams can open beside the primary conversation, keeping parallel work visible without mixing every update into one timeline.",
      },
      {
        title: "Runtime diagnostics",
        summary:
          "Queue and projection metrics join a dedicated diagnostics settings page for a clearer view of performance under load.",
      },
      {
        title: "Less composer clutter",
        summary:
          "Wide composer labels collapse automatically, while send flow and project settings logic move into clearer shared modules.",
      },
    ],
  },
  {
    version: "0.1.5",
    date: "June 12, 2026",
    dateTime: "2026-06-12",
    summary: "Jira work can now move directly into an isolated coding workspace.",
    releaseUrl: `${RELEASE_BASE}/v0.1.5`,
    highlights: [
      {
        title: "Jira-linked worktrees",
        summary:
          "Create and track a worktree from a Jira work item, keeping the issue, branch, and coding session connected from the start.",
      },
    ],
  },
  {
    version: "0.1.4",
    date: "June 11, 2026",
    dateTime: "2026-06-11",
    summary:
      "The workspace becomes faster, more coherent, and easier to shape around projects and provider instances.",
    releaseUrl: `${RELEASE_BASE}/v0.1.4`,
    highlights: [
      {
        title: "A redesigned workspace overview",
        summary:
          "Chat overview and side panels were recomposed, explorer headers were simplified, and sidebar status language now stays consistent.",
      },
      {
        title: "Projects stay close at hand",
        summary:
          "Local folders join the project sidebar and workflow runs group naturally by pull request or branch.",
      },
      {
        title: "Faster startup under load",
        summary:
          "Runtime load control, refreshed bundling, TypeScript 6 configuration, and updated tests reduce startup work and improve maintainability.",
      },
      {
        title: "More precise appearance and state",
        summary:
          "Surface transparency controls arrive, composer traits are keyed by provider instance, and pull request status refreshes more reliably after push.",
      },
    ],
  },
  {
    version: "0.1.3",
    date: "June 1, 2026",
    dateTime: "2026-06-01",
    summary:
      "Source control moves deeper into the workspace, backed by substantial streaming and rendering performance work.",
    releaseUrl: `${RELEASE_BASE}/v0.1.3`,
    highlights: [
      {
        title: "Issues become ready-to-code worktrees",
        summary:
          "Branch names can be generated from issue metadata, worktrees can start from a chosen base branch, and changed files open directly from the timeline.",
      },
      {
        title: "Smoother live sessions",
        summary:
          "Provider streams, chat updates, and terminal output are coalesced and batched, reducing churn during fast assistant output.",
      },
      {
        title: "GitHub checks inside Ryco",
        summary:
          "Browse Actions status, see pull request checks in source control, and rerun workflows without leaving the project view.",
      },
      {
        title: "Better issue and PR conversations",
        summary:
          "Redesigned detail dialogs support comment posting, quote replies, linked numbers in the chat header, and clearer authorship metadata.",
      },
    ],
  },
  {
    version: "0.1.2",
    date: "May 28, 2026",
    dateTime: "2026-05-28",
    summary:
      "Desktop startup and macOS installation get friendlier while appearance controls gain familiar presets.",
    releaseUrl: `${RELEASE_BASE}/v0.1.2`,
    highlights: [
      {
        title: "A real desktop startup state",
        summary:
          "A lightweight bootstrap shell appears while the backend starts, replacing the empty wait with clear progress.",
      },
      {
        title: "VS Code theme presets",
        summary:
          "Familiar color presets and expanded appearance controls make it faster to tune Ryco to an existing editor setup.",
      },
      {
        title: "Safer unsigned macOS updates",
        summary:
          "Release guidance and installer fallbacks make installation and updates more predictable before notarized builds are available.",
      },
      {
        title: "A cleaner validation pipeline",
        summary:
          "GitHub CI moves to a shared validation workflow and the published server package now includes its own README.",
      },
    ],
  },
  {
    version: "0.1.1",
    date: "May 22, 2026",
    dateTime: "2026-05-22",
    summary:
      "Ryco's first public release establishes the local multi-agent workspace and the workflows around it.",
    releaseUrl: `${RELEASE_BASE}/v0.1.1`,
    highlights: [
      {
        title: "A workspace that feels like yours",
        summary:
          "Custom themes, preferred editor settings, JetBrains support, file previews, diff search, and editor-linked line numbers shape the core workspace.",
      },
      {
        title: "Multiple coding agents, one home",
        summary:
          "Provider settings, GitHub Copilot support, usage visibility, model short names, and reliable early-event handling establish the multi-provider runtime.",
      },
      {
        title: "Source control beyond GitHub",
        summary:
          "GitLab, Bitbucket, Azure DevOps, Forgejo, and Jira context can flow into threads alongside GitHub issues and pull requests.",
      },
      {
        title: "Worktrees built into the conversation",
        summary:
          "Fresh worktrees, staged attachments, terminal tabs, issue creation, project avatars, and safe branch cleanup bring everyday repository work into chat.",
      },
      {
        title: "Extensible from day one",
        summary:
          "MCP server management, provider MCP settings, plugins, skill mentions, interactive keybindings, and faster startup create room for different workflows.",
      },
    ],
  },
];
