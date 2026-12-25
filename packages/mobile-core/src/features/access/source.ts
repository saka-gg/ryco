import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createHubLaunchFacts } from "./hubLaunchFacts.ts";
import { deriveAppAccess, type AppAccess } from "./model/appAccess.ts";
import { watchDirectCredentialAccess } from "./model/directCredentialAccess.ts";

/** Measured from the start of the app, so there is one per core. */
const hubFactsOf = new WeakMap<PhoneCore, ReturnType<typeof createHubLaunchFacts>>();

/** Whether anybody may enter the workspace. It decides while somebody subscribes. */
export function appAccessSource(core: PhoneCore) {
  const hub = hubFactsOf.get(core) ?? createHubLaunchFacts(core.platform.kv);
  hubFactsOf.set(core, hub);
  let direct: { readonly readable: boolean } | null = null;
  return {
    read: (): AppAccess["status"] =>
      deriveAppAccess({
        ...hub.read(),
        directHydrated: direct !== null,
        directCredentialReadable: direct?.readable === true,
      }).status,
    subscribe: (onChange: () => void) =>
      subscribeAll(
        [
          hub.subscribe,
          (changed) =>
            watchDirectCredentialAccess(core.registry.catalog, (readable) => {
              direct = { readable };
              changed();
            }),
        ],
        onChange,
      ),
  };
}
