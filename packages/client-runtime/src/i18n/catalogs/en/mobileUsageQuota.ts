import { defineMessages } from "../../messages.ts";

// The web chat also imports the quota selectors. Keep their English defaults independent
// of the full phone catalog while sharing the same namespace and message keys.
export const usageQuotaMessages = defineMessages("mobileUsage", {
  "hub.account": "Account {position}",
  "hub.noWindows": "No usage windows reported.",
  "hub.unsupported": "{provider} has no quota API Ryco reads; request counts only.",
  "hub.skipped": "Disabled on the hub, so its quota is not read.",
  "hub.quotaFailed": "The quota could not be read.",
});
