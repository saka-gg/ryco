import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { accessContract } from "./contract.ts";
import { deriveAppAccess } from "./model/appAccess.ts";
import { watchDirectCredentialAccess } from "./model/directCredentialAccess.ts";

export function accessFeature({ registry: { catalog } }: PhoneCore): Feature {
  return implementFeature(accessContract, {
    topics: {
      gate: () => {
        let direct: { readonly readable: boolean } | null = null;
        return {
          read: () => ({
            state: {
              status: deriveAppAccess({
                // This core has no Hub plane yet. Hub sign-in supplies these facts
                // the way the Expo app's AppAccessGate does.
                hostedHydrated: true,
                hostedSessionRevalidated: false,
                directHydrated: direct !== null,
                directCredentialReadable: direct?.readable === true,
              }).status,
            },
            lists: {},
          }),
          subscribe: (onChange) =>
            watchDirectCredentialAccess(catalog, (readable) => {
              direct = { readable };
              onChange();
            }),
        };
      },
    },
    commands: {},
  });
}
