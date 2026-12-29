import * as Schema from "effect/Schema";

import { createCell } from "../bridge/source.ts";
import { wireDecoder } from "../bridge/unreadable.ts";
import type { RycoWidgetsNativeModule } from "../features/widgets/model/widgetsNative.ts";
import type { HostServices } from "./services.ts";

type Services = Pick<HostServices, "live-activity" | "widgets">;

/** What the host says of its Live Activities without being asked (`host/signals.ts`). */
export const WIDGET_SIGNALS = {
  /** Whether this build has the card and the person allows it. First when the core starts. */
  "live-activity-permission": Schema.Struct({ allowed: Schema.Boolean }),
  /** A card's update token, hex; null once the card ended. Never logged. */
  "live-activity-token": Schema.Struct({
    activityId: Schema.String,
    token: Schema.NullOr(Schema.String),
  }),
  /** The token a push starts a card with, hex. Never logged. */
  "live-activity-start-token": Schema.Struct({ token: Schema.String }),
} as const;

const readPermission = wireDecoder(
  WIDGET_SIGNALS["live-activity-permission"],
  "The signal live-activity-permission",
);
const readToken = wireDecoder(
  WIDGET_SIGNALS["live-activity-token"],
  "The signal live-activity-token",
);
const readStartToken = wireDecoder(
  WIDGET_SIGNALS["live-activity-start-token"],
  "The signal live-activity-start-token",
);

/** The phone's widgets and its Live Activity, as the core uses them. */
export interface WidgetDevice extends Omit<
  RycoWidgetsNativeModule,
  "installedWidgetKinds" | "isAvailable" | "clear"
> {
  /** Whether the card can show; null until the host said so. */
  readonly readPermission: () => boolean | null;
  readonly subscribePermission: (listener: () => void) => () => void;
  /** The widget kinds on the Home and Lock Screen (null when iOS did not say), and whether iOS hides previews of alerts. */
  readonly readSurfaces: () => Promise<{
    readonly kinds: ReadonlyArray<string> | null;
    readonly hidesPreviews: boolean;
  }>;
  readonly clear: (kind: string) => Promise<void>;
  /** Removes everything written for the widgets. */
  readonly clearAll: () => Promise<void>;
}

type TokenEvent = { readonly id: string; readonly token: string };
type StartTokenEvent = { readonly token: string };

/** The device over the host's services; `receive` takes its signals and says whether it did. */
export function createWidgetDevice(services: Services): {
  readonly device: WidgetDevice;
  readonly receive: (name: string, payload: unknown) => boolean;
} {
  const { "live-activity": activity, widgets } = services;
  const permission = createCell<boolean | null>(null);
  // The host reports each token once, from its launch on; who listens later hears the last ones.
  const tokens = new Map<string, string>();
  let startToken: string | null = null;
  const tokenListeners = new Set<(event: TokenEvent) => void>();
  const startTokenListeners = new Set<(event: StartTokenEvent) => void>();

  function addListener(
    event: "onAgentActivityPushToken",
    listener: (event: TokenEvent) => void,
  ): { readonly remove: () => void };
  function addListener(
    event: "onAgentActivityPushToStartToken",
    listener: (event: StartTokenEvent) => void,
  ): { readonly remove: () => void };
  function addListener(
    event: "onAgentActivityPushToken" | "onAgentActivityPushToStartToken",
    listener: ((event: TokenEvent) => void) | ((event: StartTokenEvent) => void),
  ) {
    if (event === "onAgentActivityPushToken") {
      const listen = listener as (event: TokenEvent) => void;
      tokenListeners.add(listen);
      for (const [id, token] of tokens) listen({ id, token });
      return { remove: () => void tokenListeners.delete(listen) };
    }
    const listen = listener as (event: StartTokenEvent) => void;
    startTokenListeners.add(listen);
    if (startToken !== null) listen({ token: startToken });
    return { remove: () => void startTokenListeners.delete(listen) };
  }

  return {
    receive: (name, payload) => {
      switch (name) {
        case "live-activity-permission":
          permission.write(readPermission(payload).allowed);
          return true;
        case "live-activity-token": {
          const { activityId, token } = readToken(payload);
          tokens.delete(activityId);
          if (token !== null) tokens.set(activityId, token);
          for (const listen of [...tokenListeners]) listen({ id: activityId, token: token ?? "" });
          return true;
        }
        case "live-activity-start-token": {
          startToken = readStartToken(payload).token;
          for (const listen of [...startTokenListeners]) listen({ token: startToken });
          return true;
        }
        default:
          return false;
      }
    },
    device: {
      activitiesEnabled: () => permission.read() === true,
      readPermission: permission.read,
      subscribePermission: permission.subscribe,
      startAgentActivity: async (state, staleAt, pushUpdates = false) =>
        (await activity.start({ state, staleAt, pushUpdates })).activityId,
      updateAgentActivity: async (activityId, state, staleAt, updatedAt) =>
        void (await activity.update({ activityId, state, staleAt, updatedAt })),
      endAgentActivity: async (activityId, state, dismissAt) =>
        void (await activity.end({ activityId, state, dismissAt })),
      dismissAgentActivities: async (endedOnly) => void (await activity.dismissAll({ endedOnly })),
      listAgentActivities: async () =>
        (await activity.list({})).cards.map(({ activityId, updatedAt, staleAt }) => ({
          id: activityId,
          updatedAt,
          ...(staleAt === null ? {} : { staleAt }),
        })),
      addListener,
      // Every iOS this app runs on can.
      observeAgentActivityPushToStart: () => true,
      readSurfaces: () => widgets.installed({}),
      writeTimeline: async (kind, timeline) =>
        void (await widgets.writeTimeline({ kind, timeline })),
      clear: async (kind) => void (await widgets.clear({ kind })),
      clearAll: async () => void (await widgets.clear({ kind: null })),
    },
  };
}
