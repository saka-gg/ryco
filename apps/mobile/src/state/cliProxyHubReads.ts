import { createCliProxyHubReads } from "@ryco/mobile-core/features/usage/cliProxyHubReads";

import { readRpcClient } from "../connection/environmentApi";

/** This app's CLIProxyAPI hub reads: the Limits tab asks through them, the widgets follow them. */
export const mobileCliProxyHubReads = createCliProxyHubReads(readRpcClient);
