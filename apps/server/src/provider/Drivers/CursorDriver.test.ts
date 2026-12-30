import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@ryco/contracts";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { vi } from "vitest";

import { AgentControlPolicyLive } from "../../agentControl/Layers/AgentControlPolicy.ts";
import { AgentControlSessionRegistryLive } from "../../agentControl/Layers/AgentControlSessionRegistry.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { AgentProcessPriorityOffLive } from "../agentProcessPriority.ts";
import * as CursorAdapter from "../Layers/CursorAdapter.ts";
import { CursorDriver } from "./CursorDriver.ts";

vi.mock("../Layers/CursorAdapter.ts", async (original) => {
  const actual = await original<typeof import("../Layers/CursorAdapter.ts")>();
  return { ...actual, makeCursorAdapter: vi.fn(actual.makeCursorAdapter) };
});

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "cursor-driver-test" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
      ),
    ),
  ),
  Layer.provideMerge(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
  Layer.provideMerge(AgentProcessPriorityOffLive),
  Layer.provideMerge(ServerSettingsService.layerTest()),
);

describe("Grok Build driver", () => {
  it.effect("never updates an unrelated CLI on PATH", () =>
    Effect.gen(function* () {
      const instance = yield* CursorDriver.create({
        instanceId: ProviderInstanceId.make("cursor"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: CursorDriver.defaultConfig(),
      });

      const capabilities = yield* instance.snapshot.maintenanceCapabilities;
      expect(capabilities.update).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("hands the node's Agent Control bridge to the adapter", () =>
    Effect.gen(function* () {
      const makeAdapter = vi.mocked(CursorAdapter.makeCursorAdapter);
      makeAdapter.mockClear();
      yield* CursorDriver.create({
        instanceId: ProviderInstanceId.make("cursor"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: CursorDriver.defaultConfig(),
      });
      expect(makeAdapter).toHaveBeenCalledOnce();
      expect(makeAdapter.mock.calls[0]?.[1]?.agentControl).toBeDefined();
    }).pipe(
      Effect.scoped,
      Effect.provide(
        AgentControlSessionRegistryLive.pipe(
          Layer.provideMerge(AgentControlPolicyLive),
          Layer.provideMerge(testLayer),
        ),
      ),
    ),
  );
});
