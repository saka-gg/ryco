import {
  forgetEnvironmentServerConfig,
  writeEnvironmentServerConfig,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import { EnvironmentId, type ServerConfig } from "@ryco/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createCliProxyHubReads } from "./cliProxyHubReads.ts";

const rpc = { server: { readCliProxyHubs: vi.fn() } };

const hubReads = createCliProxyHubReads(() => rpc as unknown as WsRpcClient);
const MAC = EnvironmentId.make("mac");
const config = { environment: { capabilities: { cliProxyHubs: true } } } as unknown as ServerConfig;

beforeEach(() => {
  vi.resetAllMocks();
  hubReads.clear();
});

describe("hub reads", () => {
  it("drops a node's hubs when its config goes", async () => {
    writeEnvironmentServerConfig(MAC, config);
    rpc.server.readCliProxyHubs.mockResolvedValue({ hubs: [{ hubId: "home" }] });
    await hubReads.read(MAC);
    expect(hubReads.snapshot().has(MAC)).toBe(true);

    // Another node's config changing keeps it.
    writeEnvironmentServerConfig(EnvironmentId.make("mini"), config);
    expect(hubReads.snapshot().has(MAC)).toBe(true);

    forgetEnvironmentServerConfig(MAC);
    expect(hubReads.snapshot().has(MAC)).toBe(false);
  });
});
