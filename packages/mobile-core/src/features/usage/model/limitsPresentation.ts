import {
  availablePercent,
  describeRateLimitWindow,
  nextLimitResetAtMs,
  rateLimitPace,
  rateLimitsObservedAt,
  type DirectAccountLocation,
} from "@ryco/client-runtime/usage";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderRateLimitWindow,
} from "@ryco/contracts";

import type {
  HubAccountRow,
  ProviderLimitsGroup,
  ProviderLimitsNotice,
  ProviderLimitsView,
} from "./providerLimitsModel.ts";
import { statisticsFormat } from "./statisticsFormat.ts";
import { englishUsage, type UsageText } from "../texts.ts";

/** One allowance: how much of it is left, how fast it goes and when it comes back. */
export interface LimitWindowPresentation {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  /** Percent left; null when the provider did not say. */
  readonly remaining: number | null;
  readonly level: "low" | "medium" | "high";
  readonly notes: ReadonlyArray<string>;
}

/** A Codex instance whose banked resets are shown with its account. */
export interface ResetCreditsPlace {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** Which of the account's instances; null when it has one. */
  readonly heading: string | null;
  readonly isAuthenticated: boolean;
}

/** One account or instance: icon, plan or status, devices, last check or read, its limits. */
export interface LimitsPanelPresentation {
  readonly id: string;
  readonly title: string;
  readonly driver: string;
  readonly detail: string;
  readonly checked: string;
  readonly resetCredits: ReadonlyArray<ResetCreditsPlace>;
  readonly windows: ReadonlyArray<LimitWindowPresentation>;
  readonly notes: ReadonlyArray<string>;
  /** The value of its "Credits" line. */
  readonly credits: string | null;
  readonly reached: string | null;
}

export interface LimitsGroupPresentation {
  readonly id: string;
  readonly label: string;
  /** Windows several hub accounts share: their mean use, and the soonest reset among them. */
  readonly pooled: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly reset: string | null;
  }>;
  readonly panels: ReadonlyArray<LimitsPanelPresentation>;
  readonly notes: ReadonlyArray<string>;
}

export interface LimitsPresentation {
  readonly intro: string;
  readonly notices: ReadonlyArray<ProviderLimitsNotice>;
  readonly empty: string | null;
  readonly groups: ReadonlyArray<LimitsGroupPresentation>;
  readonly notes: ReadonlyArray<string>;
}

export const LIMITS_INTRO = englishUsage.t("limits.intro");
export const POOLED_LIMITS_TITLE = englishUsage.t("limits.pooled");
export const POOLED_LIMITS_NOTE = englishUsage.stats("limits.pool.title");
export const LIMIT_CREDITS_LABEL = englishUsage.t("limits.credits");

const present = (lines: ReadonlyArray<string | null | undefined>) =>
  lines.filter((line): line is string => Boolean(line));

function resetNote(
  text: UsageText,
  key: "limits.reset" | "limits.next",
  resetsAt: number | null | undefined,
): string | null {
  if (!resetsAt) return null;
  const reset = new Date(resetsAt * 1000);
  return Number.isFinite(reset.getTime())
    ? text.t(key, {
        time: statisticsFormat(text).instant(reset),
      })
    : null;
}

/** Preserve the provider's scope and the original row id when translating a shared cadence. */
function windowLabel(
  label: string,
  window: { readonly usedPercent: number; readonly windowDurationMins?: number | undefined },
  { t }: UsageText,
): string {
  if (window.windowDurationMins === undefined || window.windowDurationMins <= 0) {
    // Older servers only sent the slot. Keep any name a provider supplied instead.
    if ("scope" in window && window.scope) return label;
    for (const key of ["limits.window", "limits.short", "limits.week", "limits.month"] as const) {
      if (label === englishUsage.t(key)) return t(key);
    }
    return label;
  }
  const { bucket, label: cadence } = describeRateLimitWindow({
    usedPercent: window.usedPercent,
    windowDurationMins: window.windowDurationMins,
  });
  if ((bucket === "week" || bucket === "month") && label.startsWith(cadence))
    return t(`limits.${bucket}`) + label.slice(cadence.length);
  return label;
}

function describeWindow(
  id: string,
  label: string,
  window: ServerProviderRateLimitWindow,
  checkedAt: string,
  available: boolean,
  now: number,
  text: UsageText,
): LimitWindowPresentation {
  const { t, stats, format } = text;
  const pace = rateLimitPace(window, checkedAt, now, available);
  const remaining = availablePercent(window.usedPercent);
  return {
    id,
    label: windowLabel(label, window, text),
    value:
      remaining === null
        ? stats("format.unavailable")
        : stats("limits.pool.left", { percent: format.percent(remaining / 100) }),
    remaining,
    level: remaining === null || remaining > 25 ? "high" : remaining > 10 ? "medium" : "low",
    notes: present([
      pace.status === "quiet"
        ? null
        : pace.status === "unavailable"
          ? t("limits.pace")
          : t(`limits.${pace.status}`, { points: pace.points }),
      resetNote(text, "limits.reset", window.resetsAt),
    ]),
  };
}

function creditsValue(snapshot: ServerProvider, { t }: UsageText): string | null {
  const credits = snapshot.rateLimits?.credits;
  if (!credits) return null;
  if (credits.unlimited) return t("limits.unlimited");
  return credits.balance ?? (credits.hasCredits ? t("limits.available") : t("limits.none"));
}

function snapshotPanel(
  snapshot: ServerProvider,
  plan: string | null | undefined,
  where: string | null,
  text: UsageText,
) {
  const { t } = text;
  const limits = snapshot.rateLimits;
  const { instant } = statisticsFormat(text);
  return {
    driver: snapshot.driver,
    detail: present([plan ?? t(`status.${snapshot.status}`), where]).join(" · "),
    checked: limits?.stale
      ? t(limits.staleReason === "rateLimited" ? "limits.staleLimited" : "limits.staleFailed", {
          time: instant(rateLimitsObservedAt(snapshot)),
        })
      : t("limits.checked", { time: instant(snapshot.checkedAt) }),
    credits: creditsValue(snapshot, text),
    reached: limits?.rateLimitReachedType
      ? t("limits.reached", { type: limits.rateLimitReachedType })
      : null,
  };
}

function hubAccountPanel(
  row: HubAccountRow,
  now: number,
  text: UsageText,
): LimitsPanelPresentation {
  return {
    id: row.key,
    title: row.name,
    driver: row.driver,
    detail: row.detail,
    checked: text.t("limits.checked", {
      time: statisticsFormat(text).instant(row.checkedAt),
    }),
    resetCredits: [],
    windows: row.windows.map(({ id, label, window }) =>
      describeWindow(id, label, window, row.checkedAt, row.available, now, text),
    ),
    notes: row.notes,
    credits: null,
    reached: null,
  };
}

/** The Limits view across `nodeCount` devices, in the order it reads. */
export function describeProviderLimits(
  view: ProviderLimitsView,
  nodeCount: number,
  now: number,
  text: UsageText = englishUsage,
): LimitsPresentation {
  const { t, stats, format } = text;
  // With several devices in view, every account names the devices it was seen on.
  const where = (locations: ReadonlyArray<DirectAccountLocation>) =>
    nodeCount > 1
      ? t("limits.on", {
          machines: [...new Set(locations.map((location) => location.environmentLabel))].join(
            " · ",
          ),
        })
      : null;
  const resetCredits = (locations: ReadonlyArray<DirectAccountLocation>) =>
    locations.flatMap((location): ResetCreditsPlace[] => {
      const environmentId = view.environmentIds.get(location.environmentId);
      if (location.driver !== "codex" || environmentId === undefined) return [];
      return [
        {
          environmentId,
          instanceId: location.instanceId,
          heading:
            locations.length > 1
              ? t("limits.where", {
                  name: location.displayName,
                  machine: location.environmentLabel,
                })
              : null,
          isAuthenticated: location.authenticated,
        },
      ];
    });

  const describeGroup = (group: ProviderLimitsGroup): LimitsGroupPresentation => {
    const average =
      group.directAccounts.length > 0 ? "limits.pool.averageHub" : "limits.pool.average";
    return {
      id: group.provider,
      label: group.label,
      pooled: group.pooled.map((window) => ({
        id: window.id,
        // Direct accounts share the group; the pool averages hub accounts only, so it says so.
        label: `${windowLabel(window.label, window, text)} · ${stats(average, { count: window.accountCount })}`,
        value: stats("limits.pool.left", {
          percent: format.percent((100 - window.usedPercent) / 100),
        }),
        reset: resetNote(text, "limits.next", window.nextResetsAt),
      })),
      panels: [
        ...group.directAccounts.map((account): LimitsPanelPresentation => ({
          ...snapshotPanel(account.snapshot, account.plan, where(account.locations), text),
          id: account.key,
          title: [...new Set(account.locations.map((location) => location.displayName))].join(", "),
          resetCredits: resetCredits(account.locations),
          windows: account.windows.map(({ label, window }) =>
            describeWindow(
              label,
              label,
              window,
              rateLimitsObservedAt(account.snapshot),
              account.available,
              now,
              text,
            ),
          ),
          notes: present([view.alsoInHubs.get(account.key)]),
        })),
        ...group.hubAccounts.map((row) => hubAccountPanel(row, now, text)),
        ...group.withoutLimits.map((instance): LimitsPanelPresentation => ({
          ...snapshotPanel(instance.snapshot, instance.plan, where([instance]), text),
          id: `${instance.environmentId}\n${instance.instanceId}`,
          title: instance.displayName,
          resetCredits: resetCredits([instance]),
          windows: [],
          notes: [instance.reason ?? t("limits.missing")],
        })),
      ],
      notes: group.routed,
    };
  };

  return {
    intro: t("limits.intro"),
    notices: view.notices,
    empty: view.empty ? t("limits.empty", { count: nodeCount }) : null,
    groups: view.groups.map(describeGroup),
    notes: present([
      ...view.routed,
      view.limitless.length > 0
        ? t("limits.unreported", { providers: view.limitless.join(", ") })
        : null,
    ]),
  };
}

/** Milliseconds until the next window on screen resets, as a timer takes it; null without one. */
export function nextLimitResetDelay(
  windows: ProviderLimitsView["windows"],
  shownAt: number,
  now: number,
): number | null {
  const next = nextLimitResetAtMs(windows, Math.max(shownAt, now));
  return next === null ? null : Math.min(Math.max(0, next - now), 2_147_483_647);
}
