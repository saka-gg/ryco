/**
 * The CLIProxyAPI hub service's tag and shape. The service (`CliProxyService.ts`: the management
 * API client, the per-provider quota reads and their parsers) loads on first use
 * (`CliProxyServiceDeferred.ts`).
 *
 * @module CliProxyServiceTag
 */
import {
  CliProxyHubError,
  type CliProxyAccountQuota,
  type CliProxyReadHubsInput,
  type CliProxyReadHubsResult,
  type CliProxyTestHubInput,
  type CliProxyTestHubResult,
  type ProviderInstanceId,
} from "@ryco/contracts";
import { Context, Effect } from "effect";

export interface CliProxyServiceShape {
  readonly readHubs: (
    input: CliProxyReadHubsInput,
  ) => Effect.Effect<CliProxyReadHubsResult, CliProxyHubError>;
  readonly testHub: (
    input: CliProxyTestHubInput,
  ) => Effect.Effect<CliProxyTestHubResult, CliProxyHubError>;
  /** What earlier reads left in the cache, per enabled hub. Sends nothing and refreshes nothing. */
  readonly cachedQuotas: Effect.Effect<ReadonlyArray<CliProxyCachedHub>, CliProxyHubError>;
}

/** One enabled hub as the cache holds it, without account identities. */
export interface CliProxyCachedHub {
  /** The hub's own label, else its host. */
  readonly label: string;
  readonly routedInstanceIds: ReadonlyArray<ProviderInstanceId>;
  /** The last account list a read returned, in the hub's order; absent before the first. */
  readonly listed?: {
    readonly fetchedAtMs: number;
    readonly accounts: ReadonlyArray<{
      readonly provider: string;
      readonly disabled: boolean;
      readonly quota: CliProxyAccountQuota;
    }>;
  };
  /** The latest read failed, so `listed` is from an earlier one. */
  readonly failed: boolean;
}

export class CliProxyService extends Context.Service<CliProxyService, CliProxyServiceShape>()(
  "ryco/cliProxy/CliProxyService",
) {}

/** Route tests that do not provide the live service read no hubs. */
export const CliProxyServiceUnavailable = CliProxyService.of({
  readHubs: () => Effect.succeed({ hubs: [] }),
  cachedQuotas: Effect.succeed([]),
  testHub: () =>
    Effect.fail(
      new CliProxyHubError({ message: "CLIProxyAPI hubs are unavailable on this node." }),
    ),
});
