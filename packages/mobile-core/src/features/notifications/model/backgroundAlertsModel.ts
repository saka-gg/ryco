import type {
  BackgroundAlertsSnapshot,
  BackgroundAlertsSupport,
} from "@ryco/client-runtime/notifications/push";
import type { EnvironmentId } from "@ryco/contracts";

import type { AlertTranslator } from "./alertSettings.ts";

/**
 * Background alerts on the phone (`docs/push-alerts.md`): what this build can
 * do, and how the settings row words the shared state. The registration
 * policy itself is `@ryco/client-runtime/notifications/push`.
 */

export function backgroundAlertsSupport(input: {
  readonly platform: string;
  readonly personalTeamBuild: boolean;
  readonly keyStoreAvailable: boolean;
}): BackgroundAlertsSupport {
  if (input.platform !== "ios") return "unsupported-platform";
  if (input.personalTeamBuild) return "personal-team";
  return input.keyStoreAvailable ? "supported" : "unavailable-build";
}

export interface BackgroundAlertsRow {
  /** Show the row at all: never on platforms without push. */
  readonly visible: boolean;
  /** The switch can be turned on; turning it off always works. */
  readonly canEnable: boolean;
  readonly detail: string;
}

function machineList(labels: ReadonlyArray<string>, t: AlertTranslator): string {
  const [first = "", second = ""] = labels;
  if (labels.length <= 1) return first;
  return labels.length === 2
    ? t("machines.two", { first, second })
    : t("machines.more", { first, second, count: labels.length - 2 });
}

/** The settings row for background alerts. */
export function describeBackgroundAlerts(
  snapshot: BackgroundAlertsSnapshot,
  labelOf: (environmentId: EnvironmentId) => string,
  t: AlertTranslator,
): BackgroundAlertsRow {
  const blocked = (detail: string): BackgroundAlertsRow => ({
    visible: true,
    canEnable: false,
    detail,
  });
  switch (snapshot.support) {
    case "unsupported-platform":
      return { visible: false, canEnable: false, detail: "" };
    case "personal-team":
      return blocked(t("notifications.background.personalTeam"));
    case "unavailable-build":
      return blocked(t("notifications.background.unavailable"));
    case "supported":
      break;
  }
  switch (snapshot.hub) {
    case "signed-out":
      return blocked(t("notifications.background.signedOut"));
    case "hub-unsupported":
      return blocked(t("notifications.background.hubUnsupported"));
    case "platform-unsupported":
    case "topic-unsupported":
      return blocked(t("notifications.background.buildUnsupported"));
    default:
      break;
  }
  const row = (detail: string): BackgroundAlertsRow => ({ visible: true, canEnable: true, detail });
  if (!snapshot.enabled) {
    return row(
      snapshot.hub === "unreachable"
        ? t("notifications.background.unreachable")
        : t("notifications.background.off"),
    );
  }
  switch (snapshot.device) {
    case "permission-denied":
      return row(t("notifications.blocked"));
    case "token-unavailable":
      return row(t("notifications.background.noToken"));
    case "key-unavailable":
      return row(t("notifications.background.noKey"));
    default:
      break;
  }
  switch (snapshot.hub) {
    case "unknown":
    case "checking":
    case "available":
    case "registering":
      return row(t("notifications.background.turningOn"));
    case "unreachable":
      return row(t("notifications.background.unreachable"));
    case "enrollment-pending":
      return row(t("notifications.background.enrolling"));
    case "failed":
      return row(t("notifications.background.failed"));
    default:
      break;
  }
  const outdated: string[] = [];
  const hubWithoutAlerts: string[] = [];
  const on: string[] = [];
  for (const [environmentId, environment] of snapshot.environments) {
    if (environment.status === "update-needed") outdated.push(labelOf(environmentId));
    if (environment.status !== "registered") continue;
    if (environment.hubDelivery === "hub-unsupported")
      hubWithoutAlerts.push(labelOf(environmentId));
    else on.push(labelOf(environmentId));
  }
  if (outdated.length > 0) {
    const machines = machineList(outdated, t);
    return row(
      on.length > 0
        ? t("notifications.background.outdatedPartly", { machines, others: machineList(on, t) })
        : t("notifications.background.outdated", { machines }),
    );
  }
  if (hubWithoutAlerts.length > 0 && on.length === 0) {
    return row(t("notifications.background.hubUnsupported"));
  }
  if (on.length === 0) return row(t("notifications.background.onNowhere"));
  return row(t("notifications.background.on", { machines: machineList(on, t) }));
}
