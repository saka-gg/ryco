import type { BackgroundAlerts } from "@ryco/client-runtime/notifications/push";

import type { PreferencesStore } from "../../../preferences/preferences.ts";
import {
  clearLiveActivityPushTokens,
  setLiveActivityPushToken,
  setLiveActivityPushToStartToken,
  setLiveActivityStartOffered,
} from "./liveActivityTokenStore.ts";
import type { RycoWidgetsNativeModule } from "./widgetsNative.ts";

/**
 * Live Activity push updates (`docs/live-activity-push.md`), the app's half: follows the cards'
 * update tokens into the token store, which background alerts register with the Hub, and says
 * whether a new card should ask for one. That holds only while background alerts are on and
 * their Hub takes Live Activity updates; until then every card is local, as before.
 */
export function startLiveActivityPush(input: {
  readonly native: Pick<
    RycoWidgetsNativeModule,
    "addListener" | "observeAgentActivityPushTokens" | "observeAgentActivityPushToStart"
  >;
  readonly preferences: Pick<PreferencesStore, "getPreferencesSnapshot" | "subscribePreferences">;
  /** Asked once background alerts are on. */
  readonly loadBackgroundAlerts: () => Promise<
    Pick<BackgroundAlerts, "getSnapshot" | "subscribe">
  >;
  readonly setAvailable: (available: boolean) => void;
}): () => void {
  const { native, preferences } = input;
  const subscription = native.addListener?.("onAgentActivityPushToken", (event) =>
    setLiveActivityPushToken(event.id, event.token),
  );
  // A card an earlier launch left with a token reports it again.
  native.observeAgentActivityPushTokens?.();
  // Push-to-start (iOS 17.2+): the token is only handed to the Hub while the person turned
  // starting by push on; a card a push started reports its update token like any other.
  const startSubscription = native.addListener?.("onAgentActivityPushToStartToken", (event) =>
    setLiveActivityPushToStartToken(event.token),
  );
  const pushToStartSupported = native.observeAgentActivityPushToStart?.() === true;

  let stopped = false;
  let unsubscribeAlerts: (() => void) | null = null;
  const follow = () => {
    if (stopped || unsubscribeAlerts !== null) return;
    if (preferences.getPreferencesSnapshot().backgroundAlerts !== true) return;
    void input
      .loadBackgroundAlerts()
      .then((alerts) => {
        if (stopped || unsubscribeAlerts !== null) return;
        const read = () => {
          const snapshot = alerts.getSnapshot();
          input.setAvailable(snapshot.liveActivityUpdates);
          setLiveActivityStartOffered(pushToStartSupported && snapshot.liveActivityStart);
        };
        unsubscribeAlerts = alerts.subscribe(read);
        read();
      })
      .catch((error: unknown) => console.warn("Background alerts failed to load.", error));
  };
  const unsubscribePreferences = preferences.subscribePreferences(follow);
  follow();

  return () => {
    stopped = true;
    unsubscribePreferences();
    unsubscribeAlerts?.();
    subscription?.remove();
    startSubscription?.remove();
    // No listener hears a card end from here on: a token kept now would go with a later sign-in.
    clearLiveActivityPushTokens();
    input.setAvailable(false);
  };
}
