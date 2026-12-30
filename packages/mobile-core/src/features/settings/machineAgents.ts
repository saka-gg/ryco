import { createCell, createShared, subscribeAll } from "../../bridge/source.ts";
import { machineSettings, type MachineSettings } from "./machineSettings.ts";
import {
  createMachineAgentsController,
  type AgentsActionResult,
  type MachineAgentsController,
} from "./model/machineAgentsController.ts";
import type { PageReference, SettingsCore } from "./page.ts";

/** A machine's agents for every page about them: one controller, held while a page shows it. */
export interface MachineAgents {
  readonly machine: MachineSettings;
  /** One per connection: a new one asks anew, and the old one stops publishing. */
  readonly controller: () => MachineAgentsController;
  readonly subscribe: (changed: () => void) => () => void;
}

export function createMachineAgents(core: SettingsCore) {
  const known = new Map<string, MachineAgents>();

  const create = (reference: PageReference): MachineAgents => {
    const machine = machineSettings(core, reference);
    const { environmentId } = machine;
    const controller = createCell<MachineAgentsController>(
      createMachineAgentsController(undefined),
    );
    return {
      machine,
      controller: controller.read,
      subscribe: createShared((changed) => {
        let connection: ReturnType<typeof core.settings.apiOf> | undefined;
        let stopController: (() => void) | undefined;
        const follow = () => {
          const next = machine.read().connected ? core.settings.apiOf(environmentId) : undefined;
          if (next === connection && stopController !== undefined) return;
          connection = next;
          stopController?.();
          const current = createMachineAgentsController(next ?? undefined);
          const stop = current.subscribe(changed);
          stopController = () => {
            stop();
            current.dispose();
          };
          controller.write(current);
          void current.load();
        };
        follow();
        const stop = subscribeAll(
          [
            controller.subscribe,
            machine.subscribe,
            () => machine.subscribe(follow),
            () => core.settings.subscribeConnections(follow),
          ],
          changed,
        );
        return () => {
          stop();
          stopController?.();
        };
      }),
    };
  };

  return (reference: PageReference): MachineAgents => {
    const key = reference.environmentId ?? "";
    const agents = known.get(key) ?? create(reference);
    known.set(key, agents);
    return agents;
  };
}

/** For a page, whose failures are what it throws. */
export async function mustWork(action: Promise<AgentsActionResult>): Promise<void> {
  const result = await action;
  if (!result.ok) throw new Error(result.error);
}
