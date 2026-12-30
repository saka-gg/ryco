// Pure, react-native-free model of the Usage tab: its views and windows, which
// devices a view asks, what the screen shows while they answer, and when coming
// back to Limits asks the providers again.

import type { StatRange } from "@ryco/client-runtime/usage";
import type { EnvironmentId } from "@ryco/contracts";

import type { InboxEnvironment } from "../../chats/model/inboxModel.ts";
import { statisticsTabParam, type StatisticsTab } from "./statisticsRoute.ts";
import { englishUsage, type UsageText } from "../texts.ts";

/** What the Usage tab shows: subscription limits, recorded usage, or work activity. */
export type UsageView = StatisticsTab;

/** The view switch, in order. Limits come first: they are what a glance is for. */
export const usageViews = ({ t }: UsageText) =>
  [
    { value: "limits", label: t("view.limits") },
    { value: "usage", label: t("view.usage") },
    { value: "activity", label: t("view.activity") },
  ] as const;
export const USAGE_VIEW_OPTIONS = usageViews(englishUsage);

export const DEFAULT_USAGE_VIEW: UsageView = "limits";

/** The window switch of Usage and Activity. Limits are current, so they have none. */
export const usageRanges = ({ t }: UsageText) =>
  [
    ...([7, 30, 90] as const).map((count) => ({
      value: `${count}d` as const,
      label: t("range.days", { count }),
      accessibilityLabel: t("range.speakDays", { count }),
    })),
    { value: "all", label: t("range.all"), accessibilityLabel: t("range.speakAll") },
  ] as const;
export const USAGE_RANGE_OPTIONS = usageRanges(englishUsage);

export const DEFAULT_USAGE_RANGE: StatRange = "30d";

/** The device filter's value for every connected device. */
export const ALL_DEVICES = "all";

/** Whether a view filters by date. */
export function usageViewHasRange(view: UsageView): boolean {
  return view !== "limits";
}

function isReadable(environment: InboxEnvironment): boolean {
  return environment.connectionState === "connected" || environment.connectionState === "read-only";
}

export interface UsageScope {
  /** The device filter as it applies: a device that went away falls back to all. */
  readonly device: string;
  /** The devices the filter picks. */
  readonly selected: readonly InboxEnvironment[];
  /** The one device Activity reads; activity snapshots are per device, as on desktop. */
  readonly activityDevice: InboxEnvironment | undefined;
  /** The devices this view asks. */
  readonly scoped: readonly InboxEnvironment[];
}

/**
 * The devices a view asks: every connected device, or the one the filter names.
 * Activity reads a single device, the first connected one of the selection.
 */
export function scopeUsageEnvironments(
  environments: readonly InboxEnvironment[],
  device: string,
  view: UsageView,
): UsageScope {
  const named = environments.filter((environment) => environment.environmentId === device);
  const applied = named.length > 0 ? device : ALL_DEVICES;
  const readable = environments.filter(isReadable);
  // With none readable (a cold start before any device connects, or every one
  // offline) every device is asked: each shows its answer saved on this phone
  // beside why it cannot answer now, instead of an empty screen.
  const selected = named.length > 0 ? named : readable.length > 0 ? readable : environments;
  const activityDevice = selected.find(
    (environment) => environment.connectionState === "connected",
  );
  const activity = activityDevice === undefined ? selected.slice(0, 1) : [activityDevice];
  return {
    device: applied,
    selected,
    activityDevice: activity[0],
    scoped: view === "activity" ? activity : selected,
  };
}

/** What the machine picker at the top left shows for the view. */
export interface UsageMachinePick {
  /** The machine the button shows; null for every connected one. */
  readonly selected: EnvironmentId | null;
  /** Activity reads one device at a time, so its picker leaves "All machines" out. */
  readonly allowAll: boolean;
}

/**
 * The machine picker's state: the picked device, or every connected one; in
 * Activity the one device it reads (the picked one, else the first connected).
 */
export function usageMachinePick(scope: UsageScope, view: UsageView): UsageMachinePick {
  if (view === "activity") {
    return { selected: scope.scoped[0]?.environmentId ?? null, allowAll: false };
  }
  return {
    selected: scope.device === ALL_DEVICES ? null : (scope.device as EnvironmentId),
    allowAll: true,
  };
}

/** How long Limits trust the providers' last answer before coming back asks again. */
export const LIMITS_AUTO_REFRESH_INTERVAL_MS = 5 * 60_000;

/**
 * What coming back to Limits does (the tab in front, the view switched to, the
 * app back in the foreground): the first visit loads on its own, a visit within
 * the interval keeps the numbers on screen, and a later one asks again.
 */
export function limitsFocusRefresh(
  lastAskedAt: number | null,
  now: number,
): "first" | "reload" | "skip" {
  if (lastAskedAt === null) return "first";
  return now - lastAskedAt >= LIMITS_AUTO_REFRESH_INTERVAL_MS ? "reload" : "skip";
}

/** A device that could not answer, said beside what the others did. */
export interface UsageDeviceNotice {
  readonly key: string;
  readonly label: string;
  readonly message: string;
}

export type UsageContentState =
  | { readonly kind: "no-devices"; readonly title: string; readonly detail: string }
  | { readonly kind: "loading"; readonly label: string }
  | { readonly kind: "failed"; readonly notices: readonly UsageDeviceNotice[] }
  | { readonly kind: "empty"; readonly title: string; readonly detail: string }
  | { readonly kind: "ready"; readonly notices: readonly UsageDeviceNotice[] };

/**
 * What the view shows: an empty state without devices, a loading line until
 * the first answer, every device's error when none could answer, an empty
 * state when they answered with nothing, else the content with a notice for
 * each device that failed.
 */
export function usageContentState(
  input: {
    readonly view: UsageView;
    /** Devices the app knows at all. */
    readonly environmentCount: number;
    /** Devices this view asks. */
    readonly scopedCount: number;
    readonly loading: boolean;
    /** Whether anything readable is on screen for this view. */
    readonly hasContent: boolean;
    readonly nodes: ReadonlyArray<{
      readonly environmentId: string;
      readonly label: string;
      readonly error?: string | undefined;
    }>;
  },
  { t }: UsageText = englishUsage,
): UsageContentState {
  if (input.scopedCount === 0) {
    return {
      kind: "no-devices",
      title: t(input.environmentCount === 0 ? "empty.noDevices" : "empty.noneConnected"),
      detail: t(`connect.${input.view}`),
    };
  }
  const notices = input.nodes.flatMap((node) =>
    node.error === undefined || node.error === ""
      ? []
      : [{ key: node.environmentId, label: node.label, message: node.error }],
  );
  if (input.hasContent) return { kind: "ready", notices };
  if (input.loading) return { kind: "loading", label: t(`loading.${input.view}`) };
  if (notices.length > 0) return { kind: "failed", notices };
  return { kind: "empty", title: t(`empty.${input.view}`), detail: t(`detail.${input.view}`) };
}

export const USAGE_MACHINES_TITLE = englishUsage.t("tab.machines");
export const UPDATING_USAGE_LABEL = englishUsage.t("tab.updating");
export const RETRY_USAGE_LABEL = englishUsage.stats("common.tryAgain");

/** The empty state in place of a view no device could answer. */
export function failedUsageState(
  view: UsageView,
  notices: readonly UsageDeviceNotice[],
  { t }: UsageText = englishUsage,
): { readonly title: string; readonly detail: string } {
  const [only] = notices;
  return {
    title: t(view === "limits" ? "error.limits" : "error.usage"),
    detail:
      notices.length === 1 && only !== undefined
        ? only.message
        : notices
            .map((notice) => t("error.machine", { machine: notice.label, message: notice.message }))
            .join("\n"),
  };
}

/** Route params a link gives the Usage tab (`usage?tab=limits`). */
export type UsageLinkParams = { readonly tab?: string | string[] } | undefined;

/**
 * The view a link asks to open now, or null. Each link navigation hands the tab a new params
 * object, so a link is followed once per navigation: the same `usage?tab=limits` link opens Limits
 * again after the person switched to another view by hand. Re-renders keep the params object.
 */
export function linkedUsageViewToOpen(
  followedParams: UsageLinkParams,
  params: UsageLinkParams,
): UsageView | null {
  if (params === followedParams) return null;
  return statisticsTabParam(params?.tab);
}
