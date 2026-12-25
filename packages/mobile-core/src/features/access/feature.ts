import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { accessContract } from "./contract.ts";
import { appAccessSource } from "./source.ts";

export function accessFeature(core: PhoneCore): Feature {
  // From the start: what it measures runs from there, however late a view asks.
  appAccessSource(core);
  return implementFeature(accessContract, {
    topics: {
      gate: () => {
        const access = appAccessSource(core);
        return {
          read: () => ({ state: { status: access.read() }, lists: {} }),
          subscribe: access.subscribe,
        };
      },
    },
    commands: {},
  });
}
