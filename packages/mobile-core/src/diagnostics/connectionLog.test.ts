import { describe, expect, it } from "vite-plus/test";

import { createConnectionLog, knownCloseReason, watchSocket } from "./connectionLog.ts";

describe("the connection log", () => {
  it("keeps the newest events and says how many are gone", () => {
    const log = createConnectionLog(() => 0, 2);
    for (const phase of ["active", "background", "active"]) log.note("phase", { phase });
    expect(log.text()).toBe(
      [
        "(1 older events are gone)",
        "1970-01-01T00:00:00.000Z phase phase=background",
        "1970-01-01T00:00:00.000Z phase phase=active",
        "",
      ].join("\n"),
    );
  });

  it("names machines by number, always the same one", () => {
    const log = createConnectionLog();
    expect([log.machine("a"), log.machine("b"), log.machine("a")]).toEqual(["m1", "m2", "m1"]);
  });

  it("never repeats where a socket leads or what its other side wrote", () => {
    const log = createConnectionLog();
    const listeners = new Map<string, (event: never) => void>();
    const socket = {
      addEventListener: (type: string, listener: (event: never) => void) =>
        void listeners.set(type, listener),
    };
    const report = (type: string, event: object) =>
      Reflect.apply(listeners.get(type)!, null, [event]);
    watchSocket("wss://secret.example/v1/relay/client?ticket=secret", socket, log);
    report("open", {});
    report("close", { code: 1008, reason: "secret for you" });
    expect(log.text()).not.toContain("secret");
    expect(log.text()).toMatch(/socket-opening socket=\d+ for=relay\n/);
    expect(log.text()).toMatch(/socket-closed socket=\d+ for=relay code=1008 reason=other\n/);
  });

  it("keeps the protocol's own reasons", () => {
    expect(knownCloseReason("protocol_invalid")).toBe("protocol_invalid");
    expect(knownCloseReason("")).toBeUndefined();
  });
});
