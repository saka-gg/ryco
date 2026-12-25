import {
  getHostedEnvironmentSessions,
  hostedHubStore,
  type HostedEnvironmentSessionRecord,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import { subscribeAll } from "../bridge/source.ts";
import { readMobileHostedConnectionCoordinator } from "../connection/hostedConnectionCoordinator.ts";
import { mobileHostedConnectionScopes } from "../connection/hostedConnectionScopes.ts";
import type { PhoneCore } from "../runtime.ts";
import { connectionLog, type ConnectionLogValue, type ConnectionLog } from "./connectionLog.ts";

type Values = Readonly<Record<string, ConnectionLogValue>>;

const hub = (): Values => {
  const state = hostedHubStore.getState();
  return {
    account: state.accountStatus,
    browser: state.browserStatus,
    directory: state.directoryStatus,
    machines: state.nodes.length,
    online: state.nodes.filter((node) => node.presence.online).length,
  };
};

const session = (record: HostedEnvironmentSessionRecord): Values => ({
  attempt: record.generation,
  transport: record.transportStatus,
  session: record.sessionStatus,
  established: record.sessionEstablished,
  suspended: record.suspended,
  failure: record.failure?.kind,
  retryable: record.failure?.retryable,
  reason: record.failure?.closeReason,
  outage: record.outageFailure,
  syncFailed: record.syncFailed || undefined,
});

/** Writes down each change of the account's and the machines' connections until stopped. */
export function watchConnections(
  core: Pick<PhoneCore, "registry">,
  log: ConnectionLog = connectionLog,
): () => void {
  const { runtimeStore } = core.registry.catalog;
  /** What was last written about each subject, so only changes are. */
  const said = new Map<string, string>();
  const note = (event: string, subject: string, values: Values) => {
    const text = JSON.stringify(values);
    if (said.get(event + subject) === text) return;
    said.set(event + subject, text);
    log.note(event, subject === "" ? values : { machine: subject, ...values });
  };
  const look = () => {
    note("hub", "", hub());
    const sessions = getHostedEnvironmentSessions().getSnapshot().records;
    for (const [id, record] of sessions) note("hub-machine", log.machine(id), session(record));
    for (const [id, runtime] of Object.entries(runtimeStore.getState().byId)) {
      note("paired-machine", log.machine(id), {
        connection: runtime.connectionState,
        access: runtime.authState,
      });
    }
  };
  look();
  return subscribeAll(
    [
      (changed) => hostedHubStore.subscribe(changed),
      (changed) => getHostedEnvironmentSessions().subscribe(changed),
      (changed) => runtimeStore.subscribe(changed),
    ],
    look,
  );
}

/** The log, and under it what the connection plan is waiting for right now. */
export function readConnectionLog(log: ConnectionLog = connectionLog): string {
  const plan = readMobileHostedConnectionCoordinator()?.demand();
  const names = (ids: ReadonlyArray<EnvironmentId>) => ids.map(log.machine).join(",") || "none";
  const scopes = mobileHostedConnectionScopes.list().map((entry) => entry.scope.type);
  return [
    log.text() + "Now",
    ...Object.entries(hub()).map(([name, value]) => `${name}=${String(value)}`),
    `wanted by=${[...new Set(scopes)].join(",") || "nobody"}`,
    ...(plan === undefined
      ? []
      : [
          `in background=${plan.demand.backgrounded}`,
          `connecting=${names(plan.connectingEnvironmentIds)}`,
          `releasing=${names(plan.releasingEnvironmentIds)}`,
          `waiting for a slot=${names(plan.queuedEnvironmentIds)}`,
          `refused=${names(plan.parkedEnvironmentIds)}`,
        ]),
    "",
  ].join("\n");
}
