import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { startFakeHost } from "../test/support/fakeHost.ts";
import type { chatsContract } from "./features/chats/contract.ts";
import type { connectionContract } from "./features/connection/contract.ts";

type StatusTopic = (typeof connectionContract)["topics"]["status"];
type ChatsTopic = (typeof chatsContract)["topics"]["list"];

let host: ReturnType<typeof startFakeHost> | null = null;
afterEach(() => host?.dispose());

describe("the core on a fake host", () => {
  it("starts without a machine and says so", async () => {
    host = startFakeHost();
    expect(host.received[0]?.kind).toBe("ready");
    const status = host.subscribe("connection.status", {});
    const chats = host.subscribe("chats.list", {
      filter: "all",
      environmentId: null,
      projectKey: null,
    });
    await vi.waitFor(() =>
      expect(host!.value<StatusTopic>(status).state.phase).toBe("no-machines"),
    );
    expect(host.value<ChatsTopic>(chats).state.emptyState?.action).toBe("connect-node");
  });

  it("follows the network the host reports", async () => {
    host = startFakeHost();
    const status = host.subscribe("connection.status", {});
    host.post({ type: "signal", name: "network-path", payload: { online: false, path: null } });
    await vi.waitFor(() => expect(host!.value<StatusTopic>(status).state.online).toBe(false));
    host.post({ type: "signal", name: "network-path", payload: { online: true, path: "wifi" } });
    await vi.waitFor(() => expect(host!.value<StatusTopic>(status).state.online).toBe(true));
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
    const record = {
      environmentId: "environment-1",
      label: "Studio",
      httpBaseUrl: "http://127.0.0.1:9/",
      wsBaseUrl: "ws://127.0.0.1:9/",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastConnectedAt: null,
    };
    host = startFakeHost({
      storage: new Map([["ryco.savedEnvironments.registry", JSON.stringify([record])]]),
    });
    const id = host.subscribe("connection.status", {});
    await vi.waitFor(() =>
      expect(host!.value<StatusTopic>(id)).toMatchObject({
        state: { phase: "ready" },
        lists: { machines: [{ label: "Studio", address: "127.0.0.1:9" }] },
      }),
    );
  });
});
