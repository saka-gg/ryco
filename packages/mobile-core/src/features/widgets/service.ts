import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import type { AgentActivitySummary } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";

import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { appAccessSource } from "../access/source.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import {
  agentActivityContentState,
  type AgentActivityLinks,
} from "../notifications/model/agentActivityModel.ts";
import { threadAlertLinkPath } from "../notifications/model/threadAlerts.ts";
import { notificationService } from "../notifications/service.ts";
import { createCliProxyHubReads } from "../usage/cliProxyHubReads.ts";
import { agentGlanceSource } from "./glance.ts";
import { startAgentWidgetRuntime, type AgentWidgetRuntime } from "./model/agentWidgetTimeline.ts";
import { startLiveActivityPush } from "./model/liveActivityPush.ts";
import { startLiveActivityRuntime, type LiveActivityRuntime } from "./model/liveActivityRuntime.ts";
import { AGENT_WIDGET_KIND, SUBSCRIPTION_USAGE_WIDGET_KIND } from "./model/widgetKinds.ts";
import { startWidgetsRuntime } from "./model/widgetsRuntime.ts";

/**
 * Paths of the route table: the extension puts the app's own scheme before them, so nothing on
 * the Lock Screen can lead anywhere else.
 */
const LINKS: AgentActivityLinks = {
  inbox: "",
  thread: (environmentId, threadId) =>
    threadAlertLinkPath({
      environmentId: environmentId as EnvironmentId,
      threadId: threadId as ThreadId,
    }),
  delegatedBy: (title) =>
    i18n.translator(i18n.getSnapshot(), mobileSettingsMessages)("widgets.delegatedBy", { title }),
};
const LIMITS_LINK = "usage?tab=limits";

/** The tasks without a word a person wrote: the extension says "Task" for one without a title. */
const withoutNames = (summary: AgentActivitySummary): AgentActivitySummary => ({
  ...summary,
  rows: summary.rows.map((row) => ({ ...row, title: "", projectName: null, parentTitle: null })),
});

const report = (what: string) => (error: unknown) =>
  console.warn(what, { error: error instanceof Error ? error.message : String(error) });

/**
 * The Live Activity and the widgets. Both belong to the open workspace: when it locks, the cards
 * end and what was written for the widgets is deleted. The card runs once its switch was ever
 * turned on; a widget is fed only while it is on a screen. Neither names a chat when iOS never
 * shows previews of Ryco's alerts, which name the same chats.
 */
function createWidgetService(core: PhoneCore) {
  const { platform, preferences } = core;
  const { appLifecycle, widgets: device } = platform;
  const access = appAccessSource(core);
  const glance = agentGlanceSource(core);
  const appState = {
    isActive: appLifecycle.isForeground,
    subscribe: (listener: (active: boolean) => void) =>
      appLifecycle.subscribe((event) => {
        if (event === "foreground" || event === "background") listener(event === "foreground");
      }),
  };

  // --- The card --------------------------------------------------------------

  let card: {
    readonly runtime: LiveActivityRuntime;
    readonly stop: () => Promise<void>;
  } | null = null;
  const startCard = () => {
    let pushUpdates = false;
    const runtime = startLiveActivityRuntime({
      native: device,
      links: LINKS,
      appState,
      pushUpdates: () => pushUpdates,
      relistsOnReturn: true,
      onError: report("The Live Activity was not updated."),
    });
    const stopPush = startLiveActivityPush({
      native: device,
      preferences,
      loadBackgroundAlerts: async () => notificationService(core).backgroundAlerts,
      setAvailable: (available) => {
        pushUpdates = available;
      },
    });
    return {
      runtime,
      // The cards end first, while their tokens' end is still heard.
      stop: () => runtime.stop().finally(stopPush),
    };
  };

  // --- The widgets -----------------------------------------------------------

  /** Null until the host said it once: nothing is shown before it is known what may be. */
  let surfaces: { readonly kinds: ReadonlySet<string>; readonly hidesPreviews: boolean } | null =
    null;
  let agentWidget: AgentWidgetRuntime | null = null;
  let stopUsage: (() => Promise<void>) | null = null;
  /** One for the core: every caller's reads join. */
  const hubReads = createCliProxyHubReads(core.settings.clientOf);
  const startUsage = () => {
    const environments = homeEnvironmentsSource(core);
    const runtime = startWidgetsRuntime({
      native: device,
      configs: {
        snapshot: getEnvironmentServerConfigsSnapshot,
        subscribe: subscribeEnvironmentServerConfigs,
      },
      hubs: {
        snapshot: () => hubReads.snapshot(),
        subscribe: (listener) => hubReads.subscribe(listener),
        read: (environmentId) => hubReads.read(environmentId),
      },
      appState,
      url: LIMITS_LINK,
      writesEmpty: true,
      keepsOffline: true,
      onError: report("The limits widget was not updated."),
    });
    const follow = () => runtime.setEnvironments(environments.read());
    const stop = environments.subscribe(follow);
    follow();
    return () => {
      stop();
      return runtime.stop();
    };
  };

  /** Kinds without a file: one that left every screen leaves no names for its next time there. */
  const withoutFile = new Set<string>();
  const deleteFile = (kind: string, stopping: Promise<void> | undefined) => {
    if (withoutFile.has(kind)) return;
    withoutFile.add(kind);
    // After the last write that was on its way.
    void Promise.resolve(stopping)
      .then(() => device.clear(kind))
      .catch((error: unknown) => {
        withoutFile.delete(kind);
        report("A widget was not emptied.")(error);
      });
  };

  // --- What runs -------------------------------------------------------------

  /** Whose tasks were last handed over, and whether by their names. */
  let shown: {
    readonly account: string | null;
    readonly named: boolean;
    readonly machines: ReadonlyArray<EnvironmentId>;
  } | null = null;
  let feed: { readonly key: string; readonly stop: () => void } | null = null;
  /** Follows the tasks for whoever shows them now; each of them starts with what is known. */
  const feedGlance = (readers: {
    readonly card: boolean;
    readonly widget: boolean;
    readonly named: boolean;
  }) => {
    const key = JSON.stringify(readers);
    if (feed?.key === key) return;
    feed?.stop();
    feed = null;
    if (!readers.card && !readers.widget) return;
    feed = {
      key,
      stop: glance.follow(({ summary: named, known, account, machines }) => {
        const summary = readers.named ? named : withoutNames(named);
        // While nobody can say what runs, what is shown goes out of date on its own, but not with
        // the names of another account, of a machine that left, or those iOS is not to show any
        // more. At a launch there may still be names that an earlier one wrote.
        const mustForget =
          shown === null
            ? !readers.named
            : (shown.named && !readers.named) ||
              (shown.account !== null && shown.account !== account) ||
              shown.machines.some((id) => !machines.includes(id));
        shown = { account, named: readers.named, machines };
        if (readers.card) {
          card?.runtime.setSummary(summary, known, account);
          if (mustForget) card?.runtime.forget();
        }
        if (!readers.widget) return;
        if (known) agentWidget?.setState(agentActivityContentState(summary, LINKS, Date.now()));
        else if (mustForget) agentWidget?.clear();
      }),
    };
  };

  /** What was shown is deleted; null until this run first knew that it has to be. */
  let isCleared: boolean | null = null;
  let isClearing = false;
  let over = false;

  /** Takes everything off the screens. Nothing starts again before it is done. */
  const clear = async () => {
    isClearing = true;
    feedGlance({ card: false, widget: false, named: false });
    const ending = [
      // Without a card of this run there may be one of an earlier launch.
      card?.stop() ?? device.dismissAgentActivities(false),
      agentWidget?.stop(),
      stopUsage?.(),
    ];
    card = null;
    agentWidget = null;
    stopUsage = null;
    const ended = await Promise.allSettled(ending);
    // After the last write that was on its way.
    const cleared = await Promise.allSettled([device.clearAll()]);
    const failure = [...ended, ...cleared].find((result) => result.status === "rejected");
    if (failure !== undefined) {
      report("The Lock Screen was not cleared at sign-out.")(failure.reason);
    }
    // Tried again with the next return to the app.
    isCleared = failure === undefined;
    isClearing = false;
    if (failure === undefined && !over) follow();
  };

  const follow = () => {
    const status = access.read();
    if (status === "hydrating" || isClearing) return;
    if (status === "locked") {
      // Also at a launch that starts locked: a sign-out while Ryco was closed left them.
      if (isCleared !== true) void clear();
      return;
    }
    isCleared = false;
    if (surfaces === null) return;
    const { liveActivitiesEnabled } = preferences.getPreferencesSnapshot();
    const isAllowed = device.readPermission();
    const isCardOn = liveActivitiesEnabled === true && isAllowed === true;
    // Turned off, it keeps running and ends its card. Until the permission is known it would end
    // one that an earlier launch left.
    if (card === null && liveActivitiesEnabled !== undefined && isAllowed !== null) {
      card = startCard();
      // One that an earlier launch left may still show names.
      if (surfaces.hidesPreviews) card.runtime.forget();
    }
    card?.runtime.setEnabled(isCardOn);

    const hasAgentWidget = surfaces.kinds.has(AGENT_WIDGET_KIND);
    if (hasAgentWidget) {
      withoutFile.delete(AGENT_WIDGET_KIND);
      agentWidget ??= startAgentWidgetRuntime({
        native: device,
        onError: report("The tasks widget was not updated."),
      });
    } else {
      deleteFile(AGENT_WIDGET_KIND, agentWidget?.stop());
      agentWidget = null;
    }
    if (surfaces.kinds.has(SUBSCRIPTION_USAGE_WIDGET_KIND)) {
      withoutFile.delete(SUBSCRIPTION_USAGE_WIDGET_KIND);
      stopUsage ??= startUsage();
    } else {
      deleteFile(SUBSCRIPTION_USAGE_WIDGET_KIND, stopUsage?.());
      stopUsage = null;
    }
    feedGlance({ card: isCardOn, widget: hasAgentWidget, named: !surfaces.hidesPreviews });
  };

  /** A widget is added or removed, and previews are turned off, only outside the app. */
  const readSurfaces = () => {
    void device
      .readSurfaces()
      .then(({ kinds, hidesPreviews }) => {
        if (over) return;
        surfaces = {
          // Unknown is not "none", whose files are deleted: what was known stays, else every kind.
          kinds:
            kinds === null
              ? (surfaces?.kinds ?? new Set([AGENT_WIDGET_KIND, SUBSCRIPTION_USAGE_WIDGET_KIND]))
              : new Set(kinds),
          hidesPreviews,
        };
        follow();
      })
      .catch(report("The widgets on this phone could not be read."));
  };

  return {
    /** Whether the card can show at all: the person may turn Live Activities off in iOS. */
    isCardAllowed: device.activitiesEnabled,
    subscribeCardAllowed: device.subscribePermission,
    start: (): (() => void) => {
      const stop = subscribeAll(
        [access.subscribe, preferences.subscribePreferences, device.subscribePermission],
        follow,
      );
      const stopForeground = appLifecycle.subscribe((event) => {
        if (event === "foreground") readSurfaces();
      });
      follow();
      readSurfaces();
      return () => {
        over = true;
        stop();
        stopForeground();
        feed?.stop();
        feed = null;
        void stopUsage?.();
        void agentWidget?.stop();
      };
    },
  };
}

export type WidgetService = ReturnType<typeof createWidgetService>;

const serviceOf = new WeakMap<PhoneCore, WidgetService>();

/** The core's one widget service. */
export function widgetService(core: PhoneCore): WidgetService {
  const known = serviceOf.get(core);
  if (known !== undefined) return known;
  const service = createWidgetService(core);
  serviceOf.set(core, service);
  return service;
}
