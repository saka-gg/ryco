/** A connected app's request from the Hub's frame to the node's answer, as the server wires it. */
import { EnvironmentId } from "@ryco/contracts";
import type { HubAppCallResultInput } from "@ryco/contracts/hub-app-calls";
import {
  RELAY_INITIAL_LIMITS,
  type RelayFrame,
  type RelayNodeAuthHandshake,
} from "@ryco/contracts/relay";
import { decodeRelayFrame } from "@ryco/shared/relayCodec";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_HUB_CONNECTOR_CONFIG,
  DEFAULT_NODE_E2EE_POLICY_CONFIG,
  ServerConfig,
  type ServerConfigShape,
} from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import {
  createHubAppsHarness,
  FULL_ACCESS,
  type HubAppsHarness,
} from "../hubApps/hubApps.fixtures.ts";
import { HubConnectorService, makeHubConnectorLive } from "./HubConnectorLive.ts";
import { encoded, FakeSocket, identity } from "./testUtils/relayFakes.ts";

const HUB_ORIGIN = "https://relay.example";

let node: HubAppsHarness;
let dispose: () => Promise<void> = async () => undefined;
afterEach(async () => {
  await dispose();
  await node.dispose();
  vi.unstubAllGlobals();
});

async function connectToHub(acknowledges: boolean) {
  node = await createHubAppsHarness();
  await node.addProject("ryco", "Ryco", { repository: false });
  const sockets: Array<FakeSocket> = [];
  const answers: Array<{ readonly url: string; readonly result: HubAppCallResultInput }> = [];
  vi.stubGlobal(
    "WebSocket",
    class extends FakeSocket {
      constructor() {
        super();
        sockets.push(this);
      }
    },
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    answers.push({ url, result: JSON.parse(init.body as string) as HubAppCallResultInput });
    return new Response(null, { status: 204 });
  });

  const proof = identity().createRelayAuthenticationFrame;
  const connector = ManagedRuntime.make(
    makeHubConnectorLive({
      makeProcessLock: () => ({ acquire: async () => "acquired", release: async () => undefined }),
      makeIdentityRuntime: async () =>
        identity({
          createRelayAuthenticationFrame: async (origin, protocol) =>
            ({ ...(await proof(origin, protocol)), protocolMinor: 3 }) as RelayNodeAuthHandshake,
        }),
    }).pipe(
      Layer.provide(
        Layer.succeed(ServerConfig, {
          hubIdentityStatePath: "/nonexistent/ryco-hub-apps/userdata/hub-identity.json",
          secretsDir: "/nonexistent/ryco-hub-apps/secrets",
          hubConnector: { ...DEFAULT_HUB_CONNECTOR_CONFIG, enabled: true, origin: HUB_ORIGIN },
          hubE2eePolicy: DEFAULT_NODE_E2EE_POLICY_CONFIG,
        } as ServerConfigShape),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("environment-test"),
            label: "Test node",
            platform: { os: "darwin" as const, arch: "arm64" as const },
            serverVersion: "0.0.0-test",
            capabilities: { repositoryIdentity: false, threadSettlement: false },
          }),
        }),
      ),
      Layer.provide(Layer.succeedContext(await node.context())),
    ),
  );
  dispose = () => connector.dispose();
  const service = await connector.runPromise(Effect.service(HubConnectorService));

  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  const frames = () =>
    socket.sent.flatMap((sent) => {
      const decoded = decodeRelayFrame(sent);
      return decoded.ok ? [decoded.value] : [];
    });
  const say = (frame: unknown) =>
    socket.emit("message", { data: encoded(frame as RelayFrame) } as MessageEvent);
  socket.readyState = 1;
  socket.emit("open", {} as Event);
  await vi.waitFor(() => expect(frames()).toHaveLength(1));
  const [auth] = frames();
  expect(auth).toMatchObject({ type: "auth", features: expect.arrayContaining(["hub-apps"]) });
  say({
    type: "ready",
    protocolMajor: 1,
    protocolMinor: 3,
    limits: RELAY_INITIAL_LIMITS,
    ...(acknowledges ? { features: ["hub-apps"] } : {}),
  });
  await vi.waitFor(() => expect(service.status().state).toBe("online"));
  return {
    service,
    answers,
    policies: () => frames().filter((frame) => frame.type === "node.hub-apps.policy"),
    ask: (callId: string, operation: string, input: unknown) =>
      say({
        type: "node.hub-apps.call",
        protocolMajor: 1,
        protocolMinor: 3,
        call: new TextEncoder().encode(
          JSON.stringify({
            version: 1,
            callId: `hcl_${callId.padEnd(22, "_")}`,
            replyToken: "t".repeat(43),
            expiresAt: Date.now() + 55_000,
            connection: { connectionId: `hac_${"c".repeat(22)}`, name: "ChatGPT" },
            access: FULL_ACCESS,
            operation,
            input,
          }),
        ),
      }),
  };
}

describe("connected apps through the Hub connector", () => {
  it("tells the Hub its policy, does what an app asks and answers over HTTPS", async () => {
    const hub = await connectToHub(true);
    await vi.waitFor(() => expect(hub.policies()).toHaveLength(1));
    expect(hub.policies()[0]).toMatchObject({
      enabled: true,
      maxRuntimeMode: "full-access",
      approvals: "none",
    });

    hub.ask("start", "threads.start", { requestId: "r1", project: "ryco", prompt: "Fix it" });
    await vi.waitFor(() => expect(hub.answers).toHaveLength(1));
    expect(hub.answers[0]).toMatchObject({
      url: `${HUB_ORIGIN}/api/node/hub-apps/results`,
      result: {
        replyToken: "t".repeat(43),
        outcome: { kind: "ok", value: { state: "done", thread: { title: "Fix it" } } },
      },
    });

    await node.run(node.settings.updateSettings({ hubApps: { maxRuntimeMode: "auto" } }));
    await vi.waitFor(() => expect(hub.policies()).toHaveLength(2));
    expect(hub.policies()[1]).toMatchObject({ enabled: true, maxRuntimeMode: "auto" });
    // Another setting is not the Hub's business.
    await node.run(node.settings.updateSettings({ runSetupScript: false }));
    await node.run(node.settings.updateSettings({ hubApps: { enabled: false } }));
    await vi.waitFor(() => expect(hub.policies()).toHaveLength(3));
    expect(hub.policies()[2]).toMatchObject({ enabled: false });

    hub.ask("off", "projects.list", {});
    await vi.waitFor(() => expect(hub.answers).toHaveLength(2));
    expect(hub.answers[1]?.result.outcome).toMatchObject({ kind: "error", code: "off" });
  });

  it("stops what an app waits for when the server stops", async () => {
    const hub = await connectToHub(true);
    const thread = await node.addThread("busy", "ryco");
    await node.setSession(thread, "running", "turn-1");
    hub.ask("wait", "threads.wait", { threadIds: [thread] });
    await node.admitted("threads.wait");
    const stopping = Date.now();
    await dispose();
    expect(Date.now() - stopping).toBeLessThan(5_000);
    expect(hub.answers).toEqual([]);
  });

  it("says nothing to a Hub that does not serve apps", async () => {
    const hub = await connectToHub(false);
    await node.run(node.settings.updateSettings({ hubApps: { maxRuntimeMode: "auto" } }));
    expect(hub.policies()).toEqual([]);
    expect(hub.service.status().state).toBe("online");
  });
});
