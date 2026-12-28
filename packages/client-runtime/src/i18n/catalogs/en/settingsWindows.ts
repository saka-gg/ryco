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
    "You can’t sign in to your account on this PC: Ryco keeps an account’s keys only in a TPM 2.0 security chip, and Windows offers none here. It may be turned off in the PC’s firmware settings (UEFI). Your other devices can still use this PC once it is added with a code.",
  "accountKeys.checkFailed":
    "Windows did not say whether this PC has a TPM 2.0 security chip for your account’s keys, so you can’t sign in yet.",
  "accountKeys.checkAgain": "Check again",
});
