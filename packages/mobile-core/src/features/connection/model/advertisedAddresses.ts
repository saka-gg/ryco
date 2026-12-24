import { isQrShareableEndpoint } from "@ryco/client-runtime/machineAccess/advertisedEndpoints";
import type { AdvertisedEndpoint } from "@ryco/contracts";

export type Reading = "idle" | "loading" | "ready" | "failed";

export interface AdvertisedAddresses {
  readonly status: () => Reading;
  readonly endpoints: () => ReadonlyArray<AdvertisedEndpoint>;
  /** Whether another device can reach the machine. Unknown counts as yes. */
  readonly reachable: () => boolean;
  /** Waits for the addresses, asking again after a failure. Rejects when that fails too. */
  readonly settled: () => Promise<void>;
}

export const NO_ADDRESSES: AdvertisedAddresses = {
  status: () => "idle",
  endpoints: () => [],
  reachable: () => true,
  settled: async () => undefined,
};

/** The addresses one connection to a machine advertises, asked for at once. */
export function readAdvertisedAddresses(
  read: () => Promise<ReadonlyArray<AdvertisedEndpoint>>,
  changed: () => void,
): AdvertisedAddresses {
  let status: Reading = "idle";
  let endpoints: ReadonlyArray<AdvertisedEndpoint> = [];
  let reading: Promise<void>;

  const ask = async () => {
    status = "loading";
    try {
      endpoints = await read();
      status = "ready";
    } catch (error) {
      status = "failed";
      throw error;
    } finally {
      changed();
    }
  };
  const start = () => {
    reading = ask();
    // The status says it; only `settled` passes the failure on.
    reading.catch(() => undefined);
    return reading;
  };
  reading = start();

  return {
    status: () => status,
    endpoints: () => endpoints,
    reachable: () => status !== "ready" || endpoints.some(isQrShareableEndpoint),
    settled: () => (status === "failed" ? start() : reading),
  };
}
