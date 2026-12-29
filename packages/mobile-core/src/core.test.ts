import { afterEach, describe, expect, it } from "vite-plus/test";

import { startFakeHost } from "../test/support/fakeHost.ts";
import { startCore } from "./core.ts";
import type { accessContract } from "./features/access/contract.ts";
import type { chatsContract } from "./features/chats/contract.ts";
import type { connectionContract } from "./features/connection/contract.ts";

type GateTopic = (typeof accessContract)["topics"]["gate"];
type StatusTopic = (typeof connectionContract)["topics"]["status"];
type ChatsTopic = (typeof chatsContract)["topics"]["list"];

const RECORD = {
  environmentId: "environment-1",
  label: "Studio",
  httpBaseUrl: "http://127.0.0.1:9/",
  wsBaseUrl: "ws://127.0.0.1:9/",
  createdAt: "2026-01-01T00:00:00.000Z",
  lastConnectedAt: null,
};

let host: ReturnType<typeof startFakeHost> | null = null;
afterEach(() => host?.dispose());

describe("the core on a fake host", () => {
  it("starts without a machine and says so", async () => {
    host = startFakeHost();
    expect(host.received[0]?.kind).toBe("ready");
    const status = host.subscribe("connection.status", {});
    const chats = host.subscribe("chats.list", {});
    await host.until(() =>
      expect(host!.value<StatusTopic>(status).state.phase).toBe("no-machines"),
    );
    await host.until(() =>
      expect(host!.value<ChatsTopic>(chats).state.emptyState?.action).toBe("connect-node"),
    );
  });

  it("unlocks for a machine whose credential can be read, and locks again without one", async () => {
    const status = (id: number) => host!.value<GateTopic>(id).state.status;
    host = startFakeHost();
    const empty = host.subscribe("access.gate", {});
    expect(status(empty)).toBe("hydrating");
    await host.until(() => expect(status(empty)).toBe("locked"));
    host.dispose();

    const storage = new Map([["ryco.savedEnvironments.registry", JSON.stringify([RECORD])]]);
    host = startFakeHost({ storage });
    const unreadable = host.subscribe("access.gate", {});
    await host.until(() => expect(status(unreadable)).toBe("locked"));
    host.dispose();

    host = startFakeHost({ storage, secrets: new Map([[RECORD.environmentId, "token"]]) });
    const paired = host.subscribe("access.gate", {});
    await host.until(() => expect(status(paired)).toBe("unlocked"));
    await host.run("connection.remove", { environmentId: RECORD.environmentId });
    await host.until(() => expect(status(paired)).toBe("locked"));
  });

  it("resolves a link", async () => {
    host = startFakeHost();
    const { value } = await host.run("navigation.resolveLink", {
      url: "ryco-native://threads/environment-1/thread-1",
    });
    expect(value).toEqual({
      target: {
        kind: "route",
        route: "Thread",
        parameters: { environmentId: "environment-1", threadId: "thread-1" },
      },
      whileLocked: "wait",
    });
  });

  it("follows the network the host reports", async () => {
    host = startFakeHost();
    const status = host.subscribe("connection.status", {});
    host.post({ type: "signal", name: "network-path", payload: { online: false, path: null } });
    await host.until(() => expect(host!.value<StatusTopic>(status).state.online).toBe(false));
    host.post({ type: "signal", name: "network-path", payload: { online: true, path: "wifi" } });
    await host.until(() => expect(host!.value<StatusTopic>(status).state.online).toBe(true));
  });

  it("names why a pairing failed", async () => {
    host = startFakeHost();
    const invalid = await host.run("connection.pair", { link: "hello", label: "" });
    expect(invalid.error?.code).toBe("invalid-link");
    // Port 9 (discard): nothing listens there.
    const unreachable = await host.run("connection.pair", {
      link: "http://127.0.0.1:9/pair#token=ABC",
      label: "",
    });
    expect(unreachable.error?.code).toBe("unreachable");
    expect(host.secrets.size).toBe(0);
  });

  it("lists a machine saved by an earlier run", async () => {
    host = startFakeHost({
      storage: new Map([["ryco.savedEnvironments.registry", JSON.stringify([RECORD])]]),
    });
    const id = host.subscribe("connection.status", {});
    await host.until(() =>
      expect(host!.value<StatusTopic>(id)).toMatchObject({
        state: { phase: "ready" },
        lists: { machines: [{ label: "Studio", address: "127.0.0.1:9" }] },
      }),
    );
  });
});

it("does not quote a configuration it cannot read", () => {
  const start = () =>
    startCore(JSON.stringify({ deviceLabel: ["Ada's phone"] }), {
      host: {
        now: () => 0,
        randomUUID: () => "id",
        send: () => undefined,
        callService: () => undefined,
        cancelService: () => undefined,
        showRemoteFrame: () => undefined,
      },
      contracts: {},
    });
  expect(start).toThrow("The configuration could not be read");
  expect(start).not.toThrow("Ada");
});
