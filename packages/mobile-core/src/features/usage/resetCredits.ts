import {
  getResetCreditController,
  type ResetCreditController,
  type ResetCreditState,
} from "@ryco/client-runtime/usage";
import type { EnvironmentId } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { ResetCreditsPlace } from "./model/limitsPresentation.ts";
import { createResetCreditApi, type ResetCreditAction } from "./model/resetCreditsPresentation.ts";
import { usageText } from "./texts.ts";

export interface ShownResetCredits {
  readonly allowed: boolean;
  readonly state: ResetCreditState;
}

const keyOf = (environmentId: string, instanceId: string) => `${environmentId}\n${instanceId}`;

/**
 * The banked resets of the Codex accounts on screen, each loaded when it comes into view and
 * whenever this phone may use it again. A reset is spent only through a connected, mutation-ready
 * owner session: every call asks again whether it still is one.
 */
export function createResetCredits(
  core: Pick<PhoneCore, "platform" | "settings">,
  options: { readonly onRefreshed: () => void },
) {
  const { kv, randomUUID } = core.platform;
  const shown = createCell<ReadonlyMap<string, ShownResetCredits>>(new Map());
  const open = new Map<
    string,
    {
      allowed: boolean;
      readonly controller: ResetCreditController;
      readonly api: ReturnType<typeof createResetCreditApi>;
      readonly stop: () => void;
    }
  >();

  const publish = () =>
    shown.write(
      new Map(
        [...open].map(([key, { allowed, controller }]) => [
          key,
          { allowed, state: controller.getSnapshot() },
        ]),
      ),
    );

  const openPlace = (key: string, { environmentId, instanceId }: ResetCreditsPlace) => {
    const controller = getResetCreditController(environmentId, instanceId, randomUUID, kv);
    const entry = {
      allowed: false,
      controller,
      api: createResetCreditApi(
        () => core.settings.clientOf(environmentId),
        options.onRefreshed,
        usageText,
      ),
      stop: controller.subscribe(publish),
    };
    open.set(key, entry);
    return entry;
  };

  return {
    read: shown.read,
    subscribe: shown.subscribe,
    of: (states: ReadonlyMap<string, ShownResetCredits>, place: ResetCreditsPlace) =>
      states.get(keyOf(place.environmentId, place.instanceId)),
    /** Follows exactly these accounts. */
    show: (
      places: ReadonlyArray<ResetCreditsPlace>,
      mayRedeem: (environmentId: EnvironmentId) => boolean,
    ) => {
      const wanted = new Map(
        places.map((place) => [keyOf(place.environmentId, place.instanceId), place]),
      );
      let changed = false;
      for (const [key, entry] of open) {
        if (wanted.has(key)) continue;
        entry.allowed = false;
        entry.stop();
        open.delete(key);
        changed = true;
      }
      for (const [key, place] of wanted) {
        const known = open.get(key);
        const entry = known ?? openPlace(key, place);
        const allowed = mayRedeem(place.environmentId) && place.isAuthenticated;
        if (known !== undefined && known.allowed === allowed) continue;
        entry.allowed = allowed;
        changed = true;
        if (allowed) void entry.controller.load(entry.api, () => entry.allowed);
        else entry.controller.disconnect();
      }
      if (changed) publish();
    },
    run: (environmentId: string, instanceId: string, action: ResetCreditAction) => {
      const entry = open.get(keyOf(environmentId, instanceId));
      if (entry === undefined) return;
      const { controller, api } = entry;
      const ready = () => entry.allowed;
      if (action === "request") controller.requestConfirmation(entry.allowed);
      else if (action === "cancel") controller.cancel();
      else if (action === "confirm") void controller.confirm(api, ready);
      else void controller.load(api, ready);
    },
  };
}
