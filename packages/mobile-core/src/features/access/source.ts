import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { hubLaunchFacts } from "./hubLaunchFacts.ts";
import { deriveAppAccess, type AppAccess } from "./model/appAccess.ts";
import { watchDirectCredentialAccess } from "./model/directCredentialAccess.ts";

/** Only access decides when the native workspace opens. Chats handles its own loading state. */
export function appAccessSource(core: PhoneCore) {
  const hub = hubLaunchFacts(core);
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
