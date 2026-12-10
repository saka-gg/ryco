import { EnvironmentId, ThreadId, type ThreadLocalServer } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { disconnectedForwardEnvironments } from "./previewTunnelResolver";
import { departedHolders, threadServerHolder } from "./threadServerForwards";

const server = (port: number, pid: number, startTimeMs = 1_000): ThreadLocalServer =>
  ({ port, pid, startTimeMs }) as ThreadLocalServer;

describe("thread server forwards", () => {
  const environmentId = EnvironmentId.make("env");
  const threadId = ThreadId.make("thread");

  it("holds one forward per server process, so a restart on the same port is another", () => {
    expect(threadServerHolder(environmentId, threadId, server(5173, 10))).not.toBe(
      threadServerHolder(environmentId, threadId, server(5173, 11)),
    );
    expect(threadServerHolder(environmentId, threadId, server(5173, 10))).toBe(
      threadServerHolder(environmentId, threadId, server(5173, 10)),
    );
  });

  it("lets go of the servers that left the thread's list", () => {
    const holders = new Map([
      ["a", server(5173, 10)],
      ["b", server(3000, 20)],
      ["c", server(8080, 30)],
    ]);
    // 5173 still listed; 3000 restarted with a new pid; 8080 is gone.
    expect(departedHolders(holders, [server(5173, 10), server(3000, 21)])).toEqual(["b", "c"]);
    expect(departedHolders(holders, [...holders.values()])).toEqual([]);
  });

  it("stops the forwards of environments that are no longer connected", () => {
    expect(disconnectedForwardEnvironments(["a", "b", "a"], new Set(["a"]))).toEqual(["b"]);
    expect(disconnectedForwardEnvironments([], new Set())).toEqual([]);
  });
});
