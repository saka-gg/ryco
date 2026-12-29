/** Settings on a Windows PC: Windows Firewall, and a PC that cannot hold an account's keys. */
import { defineMessages } from "../../messages.ts";

export const settingsWindowsMessages = defineMessages("settingsWindows", {
  "firewall.title": "Windows Firewall",
  "firewall.open": "Your other devices can reach Ryco on this PC directly.",
  "firewall.closed":
    "Windows Firewall keeps your other devices from reaching Ryco on this PC directly. They use Tailscale or the Hub instead, which can be slower.",
  "firewall.closedHint":
    "Windows asks for an administrator once. Only devices on your private network are let in, and only to Ryco.",
  "firewall.publicNetwork":
    "This PC treats its network as a public one, so Ryco stays closed to it. At home, set the network to private in the Windows settings.",
  "firewall.managed":
    "Windows Firewall blocks every incoming connection here, or your organization decides about it. Ryco cannot change that.",
  "firewall.unknown": "Windows did not say whether your other devices can reach Ryco on this PC.",
  "firewall.status.open": "Allowed",
  "firewall.status.closed": "Blocked",
  "firewall.status.publicNetwork": "Public network",
  "firewall.status.managed": "Blocked by Windows",
  "firewall.status.unknown": "Unknown",
  "firewall.allow": "Allow in Windows Firewall",
  "firewall.allowing": "Waiting for Windows…",
  "firewall.openNetworkSettings": "Open network settings",
  "firewall.checkAgain": "Check again",
  "firewall.declined": "Nothing was changed: Windows did not get an administrator’s approval.",
  "firewall.failed": "Windows did not take the rule. Your other devices are still kept out.",
  "accountKeys.title": "Ryco account",
  "accountKeys.noTpm":
    "Sign in, and your other devices show up here. Windows offers Ryco no security chip on this PC, so it asks you first whether Windows may keep your account’s keys instead.",
  "accountKeys.signIn": "Sign in",
  "accountKeys.signingIn": "Opening sign-in…",
  "accountKeys.failed": "Signing in did not work. Try again.",
  "withoutChip.title": "Sign in without a security chip?",
  "withoutChip.body":
    "This PC has no security chip that Ryco can use, so Windows would keep your account’s keys, encrypted for your Windows user. A harmful program that runs as you could copy them and use your account elsewhere, until you remove this PC from your account on another device.",
  "withoutChip.tip":
    "Many PCs have the chip and only turned it off. Look for “Intel PTT” or “AMD fTPM” in the firmware settings (UEFI). Then this question is gone.",
  "withoutChip.cancel": "Cancel",
  "withoutChip.continue": "Continue to sign-in",
  "withoutChip.row": "Without a security chip",
  "withoutChip.rowDescription":
    "Windows keeps your account’s keys on this PC, because it has no security chip that Ryco can use.",
  "withoutChip.chipAvailable":
    "This PC has a security chip now. Let it keep your account’s keys: Ryco restarts, and you sign in once more.",
  "withoutChip.end": "Delete keys",
  "withoutChip.useChip": "Use the chip",
  "withoutChip.endTitle": "Delete this PC’s account keys?",
  "withoutChip.endBody":
    "Ryco signs out, takes this app out of your account, deletes the keys and restarts. Your chats stay, on this PC and on your other devices, and you can sign in again at any time.",
  "withoutChip.endFailed": "The keys were not deleted. Try again.",
  "accountKeys.checkFailed":
    "Windows did not say whether this PC has a TPM 2.0 security chip for your account’s keys, so you can’t sign in yet.",
  "accountKeys.checkAgain": "Check again",
});
