// First, and alone: the modules below use the globals it installs while they load.
import { hostCallbacks, nativeHost } from "./host/installGlobals.ts";
import { startCore } from "./core.ts";
import type { HostedCore } from "./host/native.ts";
import { installNativeCrypto } from "./host/nativeCrypto.ts";

/** Feature name to the fingerprint of its generated Swift, filled in by the build. */
declare const __RYCO_CONTRACT_FINGERPRINTS__: Readonly<Record<string, string>>;

let receive: ((message: string) => void) | null = null;

const hosted: HostedCore = {
  callbacks: hostCallbacks,
  start: (config) => {
    if (receive !== null) throw new Error("The core is already running.");
    installNativeCrypto(nativeHost.crypto);
    receive = startCore(config, {
      host: nativeHost,
      contracts: __RYCO_CONTRACT_FINGERPRINTS__,
    }).receive;
  },
  receive: (message) => receive?.(message),
};
(globalThis as unknown as { __rycoCore: HostedCore }).__rycoCore = hosted;
