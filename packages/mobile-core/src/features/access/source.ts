import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { hubLaunchFacts } from "./hubLaunchFacts.ts";
import { deriveAppAccess, type AppAccess } from "./model/appAccess.ts";
import { watchDirectCredentialAccess } from "./model/directCredentialAccess.ts";

/** Whether anybody may enter the workspace. It decides while somebody subscribes. */
export function appAccessSource(core: PhoneCore) {
  const hub = hubLaunchFacts(core);
  const { launched } = core.savedContent;
  let direct: { readonly readable: boolean } | null = null;
  return {
    read: (): AppAccess["status"] =>
      deriveAppAccess({
        ...hub.read(),
        directHydrated: direct !== null,
        directCredentialReadable: direct?.readable === true,
        savedWorkspaceRead: launched.read() && hub.savedRowsDecided(),
      }).status,
    subscribe: (onChange: () => void) =>
      subscribeAll(
        [
          hub.subscribe,
          launched.subscribe,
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
