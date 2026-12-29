# Sharing mode

Sharing mode keeps chosen threads off the screen while it is shared or recorded. You mark tags
as **Hide while sharing**; while sharing mode is on, threads with such a tag leave every list,
and their titles leave notifications. [Temporary chats](temporary-chats.md) are hidden the same
way, without a tag. Nothing changes on the node: tags, threads and their
messages stay as they are, and other devices keep showing them.

## What is hidden

While sharing mode is on, a thread with a hidden tag is left out of:

- Web and desktop: the sidebar (Inbox and project tree), the command palette's threads,
  its message search results and its thread actions. Thread alerts
  (system notifications, in-app toasts, desktop notifications) and the "Checks passed" toast
  name it "Private thread". The window and tab title never carry a thread title.
- iOS app: Home and the Inbox, Search (chats and messages), the keyboard command palette, the
  Live Activity, and the app icon's recent threads, where it is named "Private thread". Thread
  alerts the app posts itself name it "Private thread".

Alerts that the Hub pushes while the app is closed (background alerts) are built by the node and
still carry the thread's title: sharing mode is a setting of each device and the node does not
know it.

## A private thread that is on screen

When sharing mode starts while a private thread is open, its conversation, title and composer
are replaced by "Hidden while sharing" (web and desktop: in its pane, so a split view keeps its
other panes). **Show anyway** shows that thread until sharing mode ends; web and desktop also
offer **Turn off sharing mode**. A thread opened by link, history or a notification while
sharing mode is on gets the same cover. The workspace panel (files, diff, terminal) is not
covered: it shows the project, not the conversation.

## When it is on

| Where                               | Automatic                                                                                                                                                                    | Manual                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| iOS app                             | Yes: while iOS reports the screen as captured (`UIScreen.isCaptured`): screen recording, AirPlay or cable mirroring, SharePlay screen sharing. Screenshots are not captures. | Settings → Workspace → Sharing mode                                 |
| Android app                         | No (the app has no capture signal there)                                                                                                                                     | Settings → Workspace → Sharing mode                                 |
| Desktop app (macOS, Windows, Linux) | No: Electron and the operating systems offer no dependable signal that another app shares or records the screen                                                              | Command palette, `mod+alt+shift+h`, Settings → Inbox → Sharing mode |
| Browser (local or hosted)           | No: a page cannot know that its tab or screen is shared or recorded                                                                                                          | Command palette, `mod+alt+shift+h`, Settings → Inbox → Sharing mode |

The manual switch stays on until it is turned off, also across a reload (web and desktop keep it
in this browser's storage, memory in hosted builds; the iOS app in its preferences). On iOS
the switch shows on and cannot be turned off while a capture is reported. The iOS app reads the
capture flag when it starts, when it comes to the front, and on every change iOS announces.

## Choosing tags

Web and desktop: Settings → Inbox → Sharing mode lists the tags in use (and hidden tags no
thread carries now); press a tag to hide it. iOS: Settings → Workspace → Sharing mode, a switch
per tag. The list is this device's (`privateThreadTags` in the client settings on web and
desktop, the app's preferences on iOS), so each device chooses its own.

Separate desktop thread windows share the manual switch and the list of private tags.
After a successful tag edit, other windows receive an empty notification and read the
saved tags from the desktop app. A failed read leaves the current tag list in place.
If the browser's notification channel is unavailable, reload the window to read changes.
Each window still keeps its own open tabs and split panes.

## Implementation

One rule decides for every app: `@ryco/client-runtime/state/threads` `sharingPrivacy.ts`
(`createSharingPrivacy`, `visibleThreadsWhileSharing`, `isThreadHiddenWhileSharing`,
`threadTitleWhileSharing`). Tags compare case-insensitively, as everywhere else. Web keeps the
switch in `apps/web/src/sharingMode.ts`; the iOS app in `apps/mobile/src/state/sharingMode.ts`,
with the capture flag from the `RycoAppRuntime` native module.

The rule and the switch are small and load with the lists, because a private thread must be
hidden in the same render that lists it. Everything else loads on first use: on web the curtain
(`SharingModeCurtain.tsx`; the pane shows nothing of the thread until it is ready), the toggle's
notice (`sharingModeNotice.ts`) and the tag editor in Settings (`setPrivateThreadTag` in
`privateThreadTags.ts`).
