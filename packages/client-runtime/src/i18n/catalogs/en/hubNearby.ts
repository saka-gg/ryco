/**
 * Adding a computer to the account in the desktop app (`docs/adding-devices.md`): what was found
 * nearby, the code both sides compare, and the ways to set up one that cannot be added by itself.
 */
import { defineMessages } from "../../messages.ts";

export const hubNearbyMessages = defineMessages("hubNearby", {
  "found.title": "Add a device",
  "found.description": "A computer with Ryco on your network shows up here by itself.",
  "found.enterCode": "Enter a code",
  "found.nearby": "Found nearby",
  "found.looking": "Looking on this network",
  "found.list": "Devices found on this network",
  "found.add": "Add",
  "found.addLabel": "Add {device}",
  "found.updateThere": "Update Ryco there first",
  "found.updateHere": "Update this app first",
  "found.app": "Ryco app {version} · {address}",
  "found.server": "Ryco server {version} · {address}",
  "found.first": "Looking for new devices…",
  "found.noNetwork": "This computer is on no local network",
  "found.none": "Nothing new here yet",
  "found.howTo":
    "Let the other computer be found: <path>Settings → Account → Add from another device</path> in the Ryco app, or <command>ryco serve --hub</command> in a terminal. It has to be on the same network and without an account.",

  "tailscale.title": "Your computers on Tailscale",
  "tailscale.offline": "Offline",
  "tailscale.offlineDetail": "{system} · offline, so nobody can tell if it runs Ryco",
  "tailscale.noRyco": "{system} · no Ryco answered",
  "tailscale.otherAccount": "{system} · runs Ryco {version}, but not on this account",
  "tailscale.stopped":
    "Tailscale is switched off or signed out on this computer, so what is on it does not show.",
  "tailscale.added": {
    one: "{devices} is on your account already.",
    other: "{devices} are on your account already.",
  },
  "tailscale.none": "No other computer of yours is on Tailscale.",

  "ssh.title": {
    one: "{count} computer from your SSH configuration",
    other: "{count} computers from your SSH configuration",
  },
  "ssh.source": "From ~/.ssh/config",

  "setup.open": "Set up",
  "setup.openLabel": "Set up {device}",
  "setup.howTo": "How to add",
  "setup.howToLabel": "How to add {device}",
  "setup.account": "On your account",
  "setup.accountRunning":
    "On {device} open Settings → Account in the Ryco app, or run this in a terminal and link it to your account. If it has another account, choose Leave this Hub on its Access page first.",
  "setup.accountNew":
    "Run this on {device}. It asks a few questions, installs Ryco and links the computer to your account, so all your devices reach it.",
  "setup.hub": "Your Hub: <address>{hub}</address>",
  "setup.enterCode": "Enter the code it shows",
  "setup.copyCommand": "Copy command: {command}",
  "setup.ssh": "Over SSH, for this computer",
  "setup.sshDescription":
    "Ryco starts on {device} and this app uses it through your SSH access. It does not join your account, so your other devices do not see it.",
  "setup.sshUser": "User there",
  "setup.sshUserPlaceholder": "As in your SSH settings",
  "setup.sshStart": "Set up over SSH",
  "setup.sshStarting": "Setting up…",
  "setup.sshConnected": "Connected.",
  "setup.sshShow": "Show device",
  "setup.sshFailed": "It could not be reached over SSH.",
  "setup.sshMissing":
    "This computer has no ssh command. Install OpenSSH, or use the command above.",

  "add.title": "Is this {device}?",
  "add.description":
    "Both show the same code, so you know that this computer talks to that one and to nobody in between.",
  "add.code": "Code {code}",
  "add.noCode": "Asking for a code",
  "add.agreed":
    "{device} agreed. Add it if it showed this code. Your account can then use its files, terminals and agents.",
  "add.compareServer":
    "In a terminal on {device} run <command>ryco hub nearby</command>, compare the code and agree there.",
  "add.compareApp": "Ryco on {device} shows a code now. Compare it and agree there.",
  "add.asking": "Asking {device}…",
  "add.waiting": "Waiting for {device}…",
  "add.unknownPlatform": "Unknown platform",
  "add.otherCode": "It showed another code",
  "add.confirm": "Add device",
  "add.adding": "Adding…",
  "add.cancel": "Cancel",
  "add.tryAgain": "Try again",
  "add.back": "Back to found devices",
  "add.refusedTitle": "Nothing was added",
  "add.refused":
    "Another code means that something else on this network answered in {device}’s name. Look for it again, or enter the code it shows after “ryco hub enroll”.",
  "add.failedTitle": "{device} was not added",
  "add.failed.busy": "{device} is talking to somebody else right now. Try again in a moment.",
  "add.failed.declined": "Somebody at {device} said no.",
  "add.failed.added":
    "{device} has an account by now. If it is yours, it shows on your home page; if not, choose Leave this Hub on it first.",
  "add.failed.expired": "Nobody answered at {device} in time.",
  "add.failed.unreachable":
    "{device} does not answer any more. Check that Ryco is still open there and on the same network.",
  "add.failed.other-hub":
    "{device} joins another Hub than this app. Set the same Hub address on both.",
  "add.failed.mismatch":
    "The Hub has other details about {device} than the device itself. Nothing was added.",
  "add.failed.unknown":
    "The Hub did not say whether {device} was added. Look on your home page before you try again.",
  "add.failed.failed":
    "{device} could not get a code from the Hub. Check its connection to the internet.",

  "added.title": "{device} is on your account",
  "added.description":
    "Its projects and agents are on your home page, here and wherever you sign in.",
  "added.name": "Name",
  "added.nameHint": "How everybody who uses this device sees it.",
  "added.nameFailed": "The name was not saved. Try again, or rename it on your home page.",
  "added.joining": "{device} is joining…",
  "added.notJoined": "It has not joined yet. You can name it on your home page once it has.",
  "added.another": "Add another device",
  "added.done": "Done",
  "added.saving": "Saving…",
});
