/**
 * Settings → Account, Connected apps, Devices & connections and Add a device in the desktop app:
 * what its Hub account holds, and how this computer reaches the other devices.
 */
import { defineMessages } from "../../messages.ts";

export const settingsHubMessages = defineMessages("settingsHub", {
  "route.lan.name": "Local network",
  "route.lan.detail": "The same Wi-Fi or cable. The fastest way, encrypted to the device itself.",
  "route.tailscale.name": "Tailscale",
  "route.tailscale.detail": "Your private network, from anywhere both devices are signed in to it.",
  "route.public.name": "Public address",
  "route.public.detail": "An HTTPS address of the device's own on the internet.",
  "route.hub.name": "Ryco Hub",
  "route.hub.detail": "From anywhere, with nothing to set up. Encrypted end to end.",
  "route.state.in-use": "In use",
  "route.state.available": "Ready",
  "route.state.unchecked": "Not checked yet",
  "route.state.unreachable": "Not reachable",
  "route.state.refused": "Refused",
  "route.state.none": "Not offered",
  "route.useFirst": "Use first",
  "route.useFirstLabel": "Use {way} first",
  "route.triedFirst": "Tried first",
  "route.move": "Move {way}, tried {position}",
  "route.position.0": "first",
  "route.position.1": "second",
  "route.position.2": "third",
  "route.position.3": "last",

  "line.connected": "Connected",
  "line.connecting": "Connecting…",
  "line.offline": "Offline",
  "line.idle": "Not connected",
  "line.paired": "Paired",

  "devices.title": "Your devices",
  "devices.add": "Add a device",
  "devices.addDetail": "Computer, phone or browser",
  "devices.thisComputer": "This computer",
  "devices.others": "Your other devices",
  "devices.online": "Online",
  "devices.signInTitle": "Your other devices are on your Ryco account",
  "devices.signInDescription":
    "Sign in on this computer and they appear here by themselves, connected over the best way there is.",
  "devices.signIn": "Sign in",

  "device.details": "{device}: connection",
  "device.open": "Open",
  "device.settings": "Settings",
  "device.close": "Close {device}",
  "device.useGeneral": "Use the general order",
  "device.orderLabel": "Order in which the ways to {device} are tried",
  "device.hubOnly": "Only through the Hub",
  "device.hubOnlyDescription": "Never connect to {device} directly from this app.",
  "device.connect": "Connect",
  "device.trust": "Protection",
  "device.verify": "Verify",
  "device.verifyIndependently": "Verify independently",
  "device.verifyCode": "Approval code from {device}",
  "device.verifyFailed": "That code does not fit. Check it on the device and try again.",
  "device.verifyStartFailed": "The check could not be started. Try again.",
  "device.cancel": "Cancel",
  "device.remove": "Remove from your account",
  "device.removeDescription":
    "It leaves your devices at once and has to be added again to come back. Nothing on it is deleted.",
  "device.removeAction": "Remove…",
  "device.pairedDescription":
    "Paired with this app directly, not through your account. Manage it under Paired directly.",

  "order.title": "Which way first",
  "order.description":
    "The first way that answers is used, and a better one takes over once it does. Choose a device above to give it an order of its own.",
  "order.label": "Order in which the ways to a device are tried",
  "order.reset": "Reset",

  "add.description":
    "A computer with Ryco, your phone, or a browser. Each finds its own way in here.",
  "add.otherWays": "Without an account",
  "add.phoneTitle": "Phone, tablet or browser",
  "add.phoneDescription": "Scan a code to use this computer from there.",
  "add.showCode": "Show code",
  "add.serverTitle": "Another Ryco by its address",
  "add.serverDescription": "Use a pairing link, or SSH to a computer you already sign in to.",
  "add.serverAction": "Connect",
  "add.back": "Devices & connections",

  "paired.title": "Paired directly",
  "paired.description": "Reached at their own address, without your account.",

  "network.title": "Let your other devices connect over the local network",
  "network.description":
    "Encrypted, and only for devices of your account. Off, they reach this computer over Tailscale or the Hub.",

  "join.waiting": "You are signed in. This computer is not in your account yet.",
  "join.joined":
    "This computer is in your account. Its key stays on this computer, and your other devices reach it encrypted end to end.",
  "join.status.waiting": "Signed in · This computer is not added yet",
  "join.status.joined": "Signed in · This computer is in your account",
  "join.status.inAccount": "In your account",
  "join.action.add": "Add this computer",
  "join.action.retry": "Try again",
  "join.action.restart": "Restart Ryco",
  "join.adding": "Adding this computer…",
  "join.notInAccount": "This computer is not in your account yet",
  "join.openAccount": "Open Account",
  "join.problem.unreachable":
    "Ryco could not reach your account, so this computer is not in it yet. Check the internet connection and try again.",
  "join.problem.connection-off":
    "This computer's connection is turned off, so it is not in your account. Adding it turns the connection on.",
  "join.problem.restart-needed":
    "The connection is turned on. Ryco has to restart once, then this computer joins by itself.",
  "join.problem.key-store":
    "Ryco cannot open this computer's key store, so it cannot join. Unlock it or restart Ryco, then try again.",
  "join.problem.removed":
    "This computer was removed from your account. Add it again if you want it back.",
  "join.problem.environment-taken":
    "Another computer uses this computer's identity, for example after Ryco's data was copied. Try again to give this one its own.",
  "join.problem.other-setup":
    "This computer is still being added another way, or belongs to another Hub. Try again. If that does not help, leave the Hub on this computer's Access page first.",
  "join.problem.refused":
    "Your account did not accept this computer. Try again, or sign out and sign in again.",
  "join.problem.not-ready":
    "This computer could not be added just now. Try again, and restart Ryco if it keeps failing.",

  "account.security": "Sign-in and security",
  "account.securityDescription":
    "Passkeys, password, two-factor, email and recovery codes are managed on the website.",
  "account.openWebsite": "Open website",
  "account.openWebsiteFailed": "The website could not be opened",
  "account.signOut": "Sign out",
  "account.signOutDescription":
    "Your other devices disappear from this app. What runs on this computer keeps running.",
  "account.signOutFailed": "This app could not sign out. Try again.",
  "account.signOutTitle": "Sign out of the Hub?",
  "account.signOutBody":
    "This app stops showing your other devices and their threads until you sign in again. Nothing is deleted on them.",
  "account.cancel": "Cancel",

  "apps.devices": "Where apps may work",
  "apps.devicesDescription":
    "Every device decides for itself. Its own limits always win over what you allow an app.",
  "apps.limits": "Limits",
  "apps.limitsLabel": "Limits for connected apps on {device}",
  "apps.noDevices": "No devices yet. Add one, then turn connected apps on for it.",
  "apps.waitsForDevice": "Its limits show once {device} is connected.",
  "apps.signInTitle": "Connected apps come through your Ryco account",
  "apps.signInDescription":
    "Sign in on this computer to connect Claude, ChatGPT and other assistants from here.",
});
