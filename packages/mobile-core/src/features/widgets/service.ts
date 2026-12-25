import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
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
};
const LIMITS_LINK = "usage?tab=limits";

const report = (what: string) => (error: unknown) =>
  console.warn(what, { error: error instanceof Error ? error.message : String(error) });

/**
 * The Live Activity and the widgets. Both belong to the open workspace: when it locks, the cards
 * end and what was written for the widgets is deleted. The card runs once its switch was ever
 * turned on; a widget is fed only while it is on a screen.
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

  let installed: ReadonlySet<string> = new Set();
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

  // --- What runs -------------------------------------------------------------

  let feed: { readonly key: string; readonly stop: () => void } | null = null;
  /** Follows the tasks for whoever shows them now; each of them starts with what is known. */
  const feedGlance = (readers: { readonly card: boolean; readonly widget: boolean }) => {
    const key = JSON.stringify(readers);
    if (feed?.key === key) return;
    feed?.stop();
    feed = null;
    if (!readers.card && !readers.widget) return;
    feed = {
      key,
      stop: glance.follow(({ summary, known, account }) => {
        if (readers.card) card?.runtime.setSummary(summary, known, account);
        // While nobody can say what runs, the last timeline goes out of date on its own.
        if (readers.widget && known) {
          agentWidget?.setState(agentActivityContentState(summary, LINKS, Date.now()));
        }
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
    feedGlance({ card: false, widget: false });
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
    const { liveActivitiesEnabled } = preferences.getPreferencesSnapshot();
    const isAllowed = device.readPermission();
    const isCardOn = liveActivitiesEnabled === true && isAllowed === true;
    // Turned off, it keeps running and ends its card. Until the permission is known it would end
    // one that an earlier launch left.
    if (liveActivitiesEnabled !== undefined && isAllowed !== null) card ??= startCard();
    card?.runtime.setEnabled(isCardOn);

    const hasAgentWidget = installed.has(AGENT_WIDGET_KIND);
    if (hasAgentWidget) {
      agentWidget ??= startAgentWidgetRuntime({
        native: device,
        onError: report("The tasks widget was not updated."),
      });
    } else {
      void agentWidget?.stop();
      agentWidget = null;
    }
    if (installed.has(SUBSCRIPTION_USAGE_WIDGET_KIND)) {
      stopUsage ??= startUsage();
    } else {
      void stopUsage?.();
      stopUsage = null;
    }
    feedGlance({ card: isCardOn, widget: hasAgentWidget });
  };

  /** A widget is added or removed only outside the app. */
  const readInstalled = () => {
    void device
      .installedWidgetKinds()
      .then((kinds) => {
        if (over) return;
        installed = new Set(kinds);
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
        if (event === "foreground") readInstalled();
      });
      follow();
      readInstalled();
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
