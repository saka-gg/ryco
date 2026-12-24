import {
  getReportedThreadCapabilitiesSnapshot,
  getShellSettlementRulesSnapshot,
  subscribeReportedThreadCapabilities,
} from "@ryco/client-runtime/rpc";
import { selectCacheHydratedEnvironmentIds, useStore } from "@ryco/client-runtime/state/threads";

import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { connectionRowsSource } from "../connection/feature.ts";
import {
  buildHomeEnvironments,
  directHomeEnvironments,
  selectShellCurrentByEnvironmentId,
} from "./model/homeEnvironmentModel.ts";
import type { InboxEnvironment } from "./model/inboxModel.ts";

/**
 * The machines whose work the app lists, with what each allows. Only machines
 * paired directly for now; the Hub's nodes join `hosted` and `cachedHubNodes`
 * with the hosted runtime.
 */
export function homeEnvironmentsSource(core: Pick<PhoneCore, "registry">) {
  const rows = connectionRowsSource(core);
  const { supervisor } = core.registry.driver;
  const environments = derived(
    (input: {
      readonly rows: ReturnType<typeof rows.read>;
      readonly shellCurrent: Readonly<Record<string, boolean>>;
      readonly connected: ReadonlySet<string>;
      readonly cached: ReturnType<typeof selectCacheHydratedEnvironmentIds>;
      readonly capabilities: ReturnType<typeof getReportedThreadCapabilitiesSnapshot>;
      readonly settlementRules: ReturnType<typeof getShellSettlementRulesSnapshot>;
    }) =>
      buildHomeEnvironments({
        reportedThreadCapabilities: input.capabilities,
        shellSettlementRules: input.settlementRules,
        direct: directHomeEnvironments(input.rows, {
          shellCurrentByEnvironmentId: input.shellCurrent,
          environmentsWithApi: input.connected,
        }),
        hosted: [],
        cacheProvenanceEnvironmentIds: input.cached,
      }),
  );
  return {
    read: (): ReadonlyArray<InboxEnvironment> => {
      const state = useStore.getState();
      return environments({
        rows: rows.read(),
        shellCurrent: selectShellCurrentByEnvironmentId(state),
        connected: new Set(supervisor.list().map((connection) => connection.environmentId)),
        cached: selectCacheHydratedEnvironmentIds(state),
        capabilities: getReportedThreadCapabilitiesSnapshot(),
        settlementRules: getShellSettlementRulesSnapshot(),
      });
    },
    /** Without the threads store, which every caller listens to for its own rows. */
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          rows.subscribe,
          (changed) => supervisor.subscribe(changed),
          subscribeReportedThreadCapabilities,
        ],
        listener,
      ),
  };
}
