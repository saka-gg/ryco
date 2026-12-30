import {
  getReportedThreadCapabilitiesSnapshot,
  getShellSettlementRulesSnapshot,
  subscribeReportedThreadCapabilities,
} from "@ryco/client-runtime/rpc";
import { selectCacheHydratedEnvironmentIds, useStore } from "@ryco/client-runtime/state/threads";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import { subscribeMobileNativeE2eeEnrollment } from "../../hostedHub/e2eeEnrollment.ts";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "../../hostedHub/nodeRoster.ts";
import type { PhoneCore } from "../../runtime.ts";
import { hubLaunchFacts } from "../access/hubLaunchFacts.ts";
import { connectionRowsSource } from "../connection/feature.ts";
import { isMachineTrustPending } from "../hub/hubMachines.ts";
import {
  buildHomeEnvironments,
  directHomeEnvironments,
  homeLastSeenClock,
  selectShellCurrentByEnvironmentId,
} from "./model/homeEnvironmentModel.ts";
import { hostedHomeEnvironments } from "./model/hostedHomeEnvironmentsModel.ts";
import type { InboxEnvironment } from "./model/inboxModel.ts";

/** The machines whose work the app lists, paired directly or reached through the Hub, with what each allows. */
export function homeEnvironmentsSource(core: Pick<PhoneCore, "hub" | "platform" | "registry">) {
  const rows = connectionRowsSource(core);
  const { supervisor } = core.registry.driver;
  const launch = hubLaunchFacts(core);
  const hosted = derived(hostedHomeEnvironments);
  /** The Hub's machines this phone kept rows of, while it is open how far they are trusted. */
  const lastSeen = derived(
    (input: { readonly pending: string }): ReadonlySet<string> =>
      new Set(JSON.parse(input.pending) as ReadonlyArray<string>),
  );
  const environments = derived(
    (input: {
      readonly rows: ReturnType<typeof rows.read>;
      readonly hosted: ReturnType<typeof hosted>;
      readonly shellCurrent: Readonly<Record<string, boolean>>;
      readonly connected: ReadonlySet<string>;
      readonly cached: ReturnType<typeof selectCacheHydratedEnvironmentIds>;
      readonly capabilities: ReturnType<typeof getReportedThreadCapabilitiesSnapshot>;
      readonly settlementRules: ReturnType<typeof getShellSettlementRulesSnapshot>;
      readonly lastSeenNow: number | undefined;
    }) =>
      buildHomeEnvironments({
        reportedThreadCapabilities: input.capabilities,
        shellSettlementRules: input.settlementRules,
        direct: directHomeEnvironments(input.rows, {
          shellCurrentByEnvironmentId: input.shellCurrent,
          environmentsWithApi: input.connected,
        }),
        ...input.hosted,
        cacheProvenanceEnvironmentIds: input.cached,
        ...(input.lastSeenNow === undefined ? {} : { now: input.lastSeenNow }),
        // A connection alone allows nothing: what is on screen is still the copy this phone kept.
      }).map((machine) =>
        machine.stale === true && machine.mutationReady
          ? { ...machine, mutationReady: false }
          : machine,
      ),
  );
  return {
    read: (): ReadonlyArray<InboxEnvironment> => {
      const state = useStore.getState();
      const shellCurrent = selectShellCurrentByEnvironmentId(state);
      const connected = new Set(supervisor.list().map((connection) => connection.environmentId));
      const { selectedNodes, deliveryUnknownEnvironmentIds } =
        mobileHostedConnectionsStore.getState();
      const roster = getCachedHubNodeRoster();
      const trust = core.hub.trust.read();
      const retained = launch.read().hostedSessionRetained === true;
      const cached = selectCacheHydratedEnvironmentIds(state);
      return environments({
        rows: rows.read(),
        hosted: hosted({
          roster,
          connections: selectedNodes,
          deliveryUnknownEnvironmentIds,
          trustByEnvironmentId: trust,
          lastSeenEnvironmentIds: lastSeen({
            pending: JSON.stringify(
              cached.filter((id) => isMachineTrustPending(trust, id, retained)),
            ),
          }),
          shellCurrentByEnvironmentId: shellCurrent,
          environmentsWithApi: connected,
        }),
        lastSeenNow: homeLastSeenClock(Date.now(), roster.length),
        shellCurrent,
        connected,
        cached,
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
          subscribeCachedHubNodeRoster,
          (changed) => mobileHostedConnectionsStore.subscribe(changed),
          core.hub.trust.subscribe,
          launch.subscribe,
          subscribeMobileNativeE2eeEnrollment,
        ],
        listener,
      ),
  };
}
