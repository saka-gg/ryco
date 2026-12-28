/**
 * environmentRouteUpgrader - Moves a connection back to a better route
 * (`docs/environment-routes.md`, "Choosing and upgrading").
 *
 * While a machine is reached over a worse route than it has, its better
 * direct routes are checked every `BETTER_ROUTE_CHECK_INTERVAL_MS`, and at
 * once on a network change, a resume or changed routes; one check runs at a
 * time, and changed routes take the place of a running one. When one answers
 * as the machine, the connection makes a new attempt, which walks the
 * routes itself. This module never opens a socket and never picks the route an
 * attempt takes: it only decides when an attempt is worth making. Readiness
 * and mutation authority stay with the attempt, which waits for a fresh shell
 * snapshot like any reconnect.
 *
 * @module connection/environmentRouteUpgrader
 */
import type { NodeRouteKind } from "@ryco/contracts/node-routes";

import {
  INITIAL_BETTER_ROUTE_STATE,
  RELAY_ROUTE,
  environmentRouteKey,
  planBetterRouteCheck,
  recordCheckWithoutUpgrade,
  recordUpgradeOutcome,
  selectEnvironmentRoute,
  type BetterRouteState,
  type BetterRouteTrigger,
  type EnvironmentRoute,
  type RouteCheckResult,
} from "./environmentRoutes.ts";

export interface EnvironmentRouteUpgrader {
  readonly trigger: (trigger: BetterRouteTrigger) => void;
  /**
   * The connection opened. An upgrade that landed where it aimed succeeded, and
   * a loss of that route before the next check does not make it a failed one.
   */
  readonly landed: () => void;
  readonly dispose: () => void;
}

export function createEnvironmentRouteUpgrader(input: {
  /** The machine's routes now: its direct routes and, when it has one, the relay. */
  readonly readRoutes: () => ReadonlyArray<EnvironmentRoute>;
  /** The route the current attempt took (`environmentRouteKey`), or null before one. */
  readonly readActiveRouteKey: () => string | null;
  readonly checkRoutes: (
    routes: ReadonlyArray<EnvironmentRoute>,
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<string, RouteCheckResult>>;
  /** The person's order now; the default one when absent. */
  readonly readOrder?: () => ReadonlyArray<NodeRouteKind>;
  /**
   * Start a new attempt; it walks the routes and lands where it can. `target`
   * is the better route that answered; `null` when the active one is gone.
   */
  readonly reconnect: (target: EnvironmentRoute | null) => void;
  readonly nowMs: () => number;
}): EnvironmentRouteUpgrader {
  let state: BetterRouteState = INITIAL_BETTER_ROUTE_STATE;
  let disposed = false;
  let checking: AbortController | null = null;
  /** The route the last upgrade aimed at, until it landed there or the next trigger sees where it did. */
  let pendingTarget: EnvironmentRoute | null = null;

  const routeByKey = (key: string | null): EnvironmentRoute | null => {
    if (key === null) return null;
    if (key === environmentRouteKey(RELAY_ROUTE)) return RELAY_ROUTE;
    return input.readRoutes().find((route) => environmentRouteKey(route) === key) ?? null;
  };

  const settlePendingUpgrade = () => {
    if (pendingTarget === null) return;
    state = recordUpgradeOutcome({
      state,
      target: pendingTarget,
      landedOn: routeByKey(input.readActiveRouteKey()),
      nowMs: input.nowMs(),
    });
    pendingTarget = null;
  };

  const trigger = (trigger: BetterRouteTrigger) => {
    if (disposed) return;
    if (trigger === "routes-changed") {
      // What a running check or upgrade was about is no longer what is wanted,
      // and says nothing about the routes there are now.
      checking?.abort();
      checking = null;
      pendingTarget = null;
      state = INITIAL_BETTER_ROUTE_STATE;
    }
    if (checking !== null) return;
    settlePendingUpgrade();
    const routes = input.readRoutes();
    const active = routeByKey(input.readActiveRouteKey());
    // A route that is gone (unlinked, or its link aged out) is not kept: the
    // next attempt walks the routes there are.
    if (active === null) {
      if (input.readActiveRouteKey() !== null) input.reconnect(null);
      return;
    }
    const order = input.readOrder?.();
    const candidates = planBetterRouteCheck({
      routes,
      active,
      state,
      trigger,
      nowMs: input.nowMs(),
      ...(order === undefined ? {} : { order }),
    });
    if (candidates.length === 0) return;
    const controller = new AbortController();
    checking = controller;
    state = { ...state, checking: true };
    void input
      .checkRoutes(candidates, controller.signal)
      .catch(() => new Map<string, RouteCheckResult>())
      .then((results) => {
        if (checking !== controller) return;
        checking = null;
        if (disposed) return;
        // An automatic reconnect may have taken another route during the probe.
        // Its new socket should not be torn down for the old route's upgrade.
        if (input.readActiveRouteKey() !== environmentRouteKey(active)) {
          state = { ...state, checking: false };
          return;
        }
        const better = selectEnvironmentRoute(candidates, results, order);
        if (better === null) {
          state = recordCheckWithoutUpgrade(state, input.nowMs());
          return;
        }
        state = { ...state, checking: false };
        pendingTarget = better;
        input.reconnect(better);
      });
  };

  return {
    trigger,
    landed: () => {
      if (
        pendingTarget !== null &&
        input.readActiveRouteKey() === environmentRouteKey(pendingTarget)
      ) {
        settlePendingUpgrade();
      }
    },
    dispose: () => {
      disposed = true;
      checking?.abort();
      checking = null;
    },
  };
}
