import type { HostedConnectionStatusText } from "@ryco/client-runtime/authorization";
import type { HubText } from "./texts.ts";

/** Translate the runtime's decision only after it has supplied the status and tone. */
const statusKeys = {
  Offline: "offline",
  "Checking access": "checking",
  Synchronizing: "sync",
  Stale: "stale",
  "Delivery unknown": "unknown",
  "Authorization removed": "access",
  Revoked: "revoked",
  Incompatible: "incompatible",
  Online: "online",
  "Encrypted · Verified locally": "verified",
  "Encrypted · Account trusted": "trusted",
  "Encrypted web": "web",
  "Legacy connection": "legacy",
  "Not verified": "unverified",
  Securing: "securing",
  "Securing this device": "setup",
  "Device encryption unavailable": "noKey",
  "Device removed": "removed",
  Unavailable: "unavailable",
  idle: "idle",
  "requesting ticket": "ticket",
  connecting: "connecting",
  authenticating: "auth",
  "opening channel": "opening",
  online: "pending",
  draining: "draining",
  "terminal failure": "failed",
} as const satisfies Record<HostedConnectionStatusText, string>;

export function localizeStatus(status: HostedConnectionStatusText, t: HubText) {
  const key = statusKeys[status];
  return { label: t(`short.${key}`), text: t(`status.${key}`) };
}
