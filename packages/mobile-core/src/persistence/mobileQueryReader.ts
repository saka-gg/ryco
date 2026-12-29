import type {
  EnvironmentConnection,
  EnvironmentConnectionSupervisor,
} from "@ryco/client-runtime/connection";
import { appAtomRegistry } from "@ryco/client-runtime/rpc";
import type { EnvironmentId } from "@ryco/contracts";

import {
  isCurrentMobileAnswer,
  type MobileQuery,
  type MobileQueryResult,
} from "./mobileQueryCache.ts";
import { createReconnectRefetchGate } from "./reconnectRefetchGate.ts";

export interface MobileQueryReaderDeps {
  readonly supervisor: Pick<EnvironmentConnectionSupervisor, "read" | "subscribe">;
  /** Whether the screen that reads is in front of its stack. */
  readonly isFocused: () => boolean;
  readonly onChange: () => void;
}

/**
 * One screen's reader of a mobile query, for a screen that is not a React
 * component: the entry it shows is watched (its saved copy first, then the live
 * read), and after a reconnect a screen in front reads again at once, one
 * further down the stack when it comes back (`reconnectRefetchGate.ts`).
 * `useMobileQuery` in apps/mobile is the same as a hook.
 */
export function createMobileQueryReader<TInput, TData>(
  query: MobileQuery<TInput, TData>,
  deps: MobileQueryReaderDeps,
) {
  const { supervisor, isFocused, onChange } = deps;
  let shown: { readonly key: string | null; readonly environmentId: EnvironmentId | null } | null =
    null;
  let connection: EnvironmentConnection | null = null;
  let gate = createReconnectRefetchGate<object>();
  let stopEntry: () => void = () => undefined;
  let stopSession: () => void = () => undefined;

  const readSession = () =>
    query.sessionBound ? (connection?.shellSnapshotReadiness.read() ?? null) : null;
  const identity = () => (query.sessionBound ? readSession() : connection);

  const settle = () => {
    if (shown !== null) gate.onConnection(identity(), isFocused(), query, shown.key);
  };
  const follow = () => {
    const next =
      shown === null || shown.environmentId === null ? null : supervisor.read(shown.environmentId);
    if (next === connection) return;
    connection = next;
    stopSession();
    stopSession =
      query.sessionBound && next
        ? next.shellSnapshotReadiness.subscribe(() => {
            settle();
            onChange();
          })
        : () => undefined;
    settle();
    onChange();
  };
  const stopSupervisor = supervisor.subscribe(follow);

  return {
    /** The entry to read from now on; the same one again changes nothing. */
    show: (input: TInput, environmentId: EnvironmentId | null): void => {
      const key = query.keyOf(input);
      if (shown !== null && shown.key === key && shown.environmentId === environmentId) {
        follow();
        return;
      }
      // Another machine's connection is no reconnect of the last one's.
      if (shown?.environmentId !== environmentId) gate = createReconnectRefetchGate<object>();
      shown = { key, environmentId };
      stopEntry();
      const stopWatch = query.watch(input);
      const stopAtom = appAtomRegistry.subscribe(query.getAtom(key), onChange);
      stopEntry = () => {
        stopAtom();
        stopWatch();
      };
      follow();
      settle();
    },
    read: (): MobileQueryResult<TData> => {
      const key = shown?.key ?? null;
      const state = query.getSnapshot(key);
      const session = readSession();
      return {
        ...state,
        isCurrent: isCurrentMobileAnswer(state, session),
        fromCurrentSession: session !== null && state.liveSession === session,
        refetch: async () => ({ data: (await query.refreshAsync(key)).data }),
      };
    },
    /** The screen is in front again. */
    onFocus: (): void => {
      if (shown !== null) gate.onFocus(identity() !== null, query, shown.key);
    },
    stop: (): void => {
      stopSupervisor();
      stopSession();
      stopEntry();
      shown = null;
    },
  };
}

export type MobileQueryReader<TInput, TData> = ReturnType<
  typeof createMobileQueryReader<TInput, TData>
>;
