import { appAtomRegistry, wsConnectionStatusesForEnvironmentsAtom } from "@ryco/client-runtime/rpc";

import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { deriveConnectionRows, type ConnectionRow } from "./model/connectionRows.ts";

/** The saved machines as rows, and what they are derived from. */
export function connectionRowsSource({ registry: { catalog } }: Pick<PhoneCore, "registry">) {
  const statusesAtom = () =>
    wsConnectionStatusesForEnvironmentsAtom(catalog.list().map((record) => record.environmentId));
  const rows = derived(deriveConnectionRows);
  return {
    read: (): ReadonlyArray<ConnectionRow> =>
      rows({
        records: catalog.registryStore.getState().byId,
        runtimeById: catalog.runtimeStore.getState().byId,
        statuses: appAtomRegistry.get(statusesAtom()),
      }),
    subscribe: (listener: () => void): (() => void) => {
      let atom = statusesAtom();
      let stopStatuses = appAtomRegistry.subscribe(atom, listener);
      const stop = subscribeAll(
        [
          (changed) =>
            catalog.registryStore.subscribe(() => {
              // Another set of machines has other sockets to listen to.
              const next = statusesAtom();
              if (next !== atom) {
                stopStatuses();
                atom = next;
                stopStatuses = appAtomRegistry.subscribe(atom, listener);
              }
              changed();
            }),
          catalog.runtimeStore.subscribe,
        ],
        listener,
      );
      return () => {
        stop();
        stopStatuses();
      };
    },
  };
}
