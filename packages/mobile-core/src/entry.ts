// First, and alone: the modules below use the globals it installs while they load.
import { hostCallbacks, nativeHost } from "./host/installGlobals.ts";
import { startCore } from "./core.ts";
import { createHostInflater } from "./host/inflate.ts";
import type { HostedCore } from "./host/native.ts";

/** Feature name to the fingerprint of its generated Swift, filled in by the build. */
declare const __RYCO_CONTRACT_FINGERPRINTS__: Readonly<Record<string, string>>;

let receive: ((message: string) => void) | null = null;

const inflater = createHostInflater(nativeHost);

const hosted: HostedCore = {
  callbacks: { ...hostCallbacks, ...inflater.callbacks },
  start: (config) => {
    if (receive !== null) throw new Error("The core is already running.");
    receive = startCore(config, {
      host: nativeHost,
      inflateRaw: inflater.inflateRaw,
      contracts: __RYCO_CONTRACT_FINGERPRINTS__,
    }).receive;
  },
  receive: (message) => receive?.(message),
};
(globalThis as unknown as { __rycoCore: HostedCore }).__rycoCore = hosted;
