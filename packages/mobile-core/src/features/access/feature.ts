import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { accessContract } from "./contract.ts";
import { createHubLaunchFacts } from "./hubLaunchFacts.ts";
import { deriveAppAccess } from "./model/appAccess.ts";
import { watchDirectCredentialAccess } from "./model/directCredentialAccess.ts";

export function accessFeature({ platform, registry: { catalog } }: PhoneCore): Feature {
  const hub = createHubLaunchFacts(platform.kv);
  return implementFeature(accessContract, {
    topics: {
      gate: () => {
        let direct: { readonly readable: boolean } | null = null;
        return {
          read: () => ({
            state: {
              status: deriveAppAccess({
                ...hub.read(),
                directHydrated: direct !== null,
                directCredentialReadable: direct?.readable === true,
              }).status,
            },
            lists: {},
          }),
          subscribe: (onChange) =>
            subscribeAll(
              [
                hub.subscribe,
                (changed) =>
                  watchDirectCredentialAccess(catalog, (readable) => {
                    direct = { readable };
                    changed();
                  }),
              ],
              onChange,
            ),
        };
      },
    },
    commands: {},
  });
}
