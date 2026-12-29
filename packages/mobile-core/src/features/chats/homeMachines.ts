import type { EnvironmentId } from "@ryco/contracts";

import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { InboxEnvironment } from "./model/inboxModel.ts";
import { machineStateOf, type HomeMachine } from "./model/homeStatusModel.ts";
import { connectionSource, machineFactsSource, type MachineFactsOf } from "./sources.ts";

/** A connection that comes back within this moves nothing in the list. */
const BLINK_MS = 1_500;

export interface HomeMachines {
  readonly all: ReadonlyArray<HomeMachine>;
  readonly byId: ReadonlyMap<string, HomeMachine>;
  /** Not online for longer than a blink: the line over the list says so. */
  readonly lost: ReadonlySet<EnvironmentId>;
  /** What their rows tell is the last this phone heard: lost, or not online since the start. */
  readonly away: ReadonlySet<EnvironmentId>;
}

/** The listed machines and how each is reached. */
export function homeMachinesSource(core: Pick<PhoneCore, "hub" | "platform" | "registry">) {
  const facts = machineFactsSource(core);
  const connection = connectionSource(core);
  const { now } = core.platform;
  const lostSince = new Map<EnvironmentId, number>();
  const seenOnline = new Set<EnvironmentId>();
  const blinks = createCell(0);
  let wake: ReturnType<typeof setTimeout> | null = null;

  const machinesOf = derived(
    (input: {
      readonly environments: ReadonlyArray<InboxEnvironment>;
      readonly reconnecting: ReadonlySet<EnvironmentId>;
      readonly factsOf: MachineFactsOf;
    }): ReadonlyArray<HomeMachine> =>
      input.environments.map((environment) => {
        const { environmentId, label, role } = environment;
        const state = machineStateOf(environment, input.reconnecting);
        return {
          id: environmentId,
          label,
          kind: input.factsOf(environmentId, label).kind,
          state,
          isNew:
            state === "reconnecting" &&
            environment.stale !== true &&
            environment.shellCurrent !== true,
          viewOnly: role === "viewer" || role === "client",
        };
      }),
  );
  const result = derived(
    (input: {
      readonly all: ReadonlyArray<HomeMachine>;
      readonly lost: ReadonlySet<EnvironmentId>;
      readonly away: ReadonlySet<EnvironmentId>;
    }): HomeMachines => ({
      ...input,
      byId: new Map(input.all.map((machine) => [machine.id, machine])),
    }),
  );

  /** Which are down for longer than a blink; looks again when the next one is. */
  const lostOf = (down: ReadonlyArray<HomeMachine>): ReadonlySet<EnvironmentId> => {
    const at = now();
    const ids = new Set(down.map(({ id }) => id));
    for (const id of lostSince.keys()) if (!ids.has(id)) lostSince.delete(id);
    for (const id of ids) if (!lostSince.has(id)) lostSince.set(id, at);
    const waiting = [...lostSince.values()]
      .map((since) => since + BLINK_MS - at)
      .filter((left) => left > 0);
    if (waiting.length > 0 && wake === null) {
      wake = setTimeout(
        () => {
          wake = null;
          blinks.write(blinks.read() + 1);
        },
        Math.min(...waiting) + 1,
      );
    }
    return new Set([...lostSince].flatMap(([id, since]) => (at - since >= BLINK_MS ? [id] : [])));
  };

  return {
    read: (environments: ReadonlyArray<InboxEnvironment>) => {
      const reached = connection.read(environments);
      const all = machinesOf({
        environments,
        reconnecting: reached.reconnecting,
        factsOf: facts.read(),
      });
      for (const { id, state } of all) if (state === "online") seenOnline.add(id);
      const down = all.filter(({ state, isNew }) => state !== "online" && !isNew);
      const lost = lostOf(down);
      const away = new Set(
        down.flatMap(({ id }) => (lost.has(id) || !seenOnline.has(id) ? [id] : [])),
      );
      return {
        machines: result({ all, lost, away }),
        phoneOffline: reached.phoneOffline,
        stopped: reached.stopped,
        // A machine that is down is named by the line itself.
        notice: down.length > 0 ? null : reached.notice,
      };
    },
    subscribe: (listener: () => void) =>
      subscribeAll([facts.subscribe, connection.subscribe, blinks.subscribe], listener),
  };
}
