import { MessageId, ThreadId, WS_METHODS } from "@ryco/contracts";
import { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type { McpAppCallInput, McpAppCancelInput } from "@ryco/contracts/mcp-app-rpc";
import { hostedRoleAllows, rpcAccessFor, rpcDeliveryEffectFor } from "@ryco/shared/rpcAccessPolicy";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { authorizeRpcPrincipal } from "../auth/wsAuthorization.ts";
import type { McpAppCallsShape } from "../mcpApps/McpAppCallsTag.ts";
import { makeMcpAppHandlers } from "./mcpAppRpc.ts";
import { relayRpcPrincipal, type RpcPrincipalRole } from "./RpcPrincipal.ts";

const threadId = ThreadId.make("thread-1");
const callInput: McpAppCallInput = {
  threadId,
  messageId: MessageId.make("assistant:toolu_1:mcp-app"),
  attachmentId: "thread-1-mcp-app-1",
  callId: "call-1",
  request: { kind: "tool", name: "refresh", arguments: {} },
};
const cancelInput: McpAppCancelInput = { threadId, callIds: ["call-1"] };

function setup(role: RpcPrincipalRole, available = true) {
  const principal = relayRpcPrincipal(role, "test-channel");
  const calls: Array<McpAppCallInput> = [];
  const cancels: Array<McpAppCancelInput> = [];
  const service: McpAppCallsShape = {
    call: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return { result: { content: [] } };
      }),
    cancel: (input) =>
      Effect.sync(() => {
        cancels.push(input);
      }),
  };
  const handlers = makeMcpAppHandlers({
    // Mirrors the context guard: the tier comes from the shared access policy.
    ownerEffect: (method, effect) =>
      authorizeRpcPrincipal(principal, rpcAccessFor(method), method).pipe(Effect.andThen(effect)),
    mcpAppCalls: available ? Option.some(service) : Option.none(),
  });
  return { handlers, calls, cancels };
}

describe("MCP app RPC", () => {
  it("is an operator mutation a reconnect replays at most once", () => {
    for (const method of [WS_METHODS.mcpAppCall, WS_METHODS.mcpAppCancel]) {
      expect(rpcAccessFor(method)).toBe("operator");
      expect(rpcDeliveryEffectFor(method)).toBe("receipted");
      expect(hostedRoleAllows("viewer", method)).toBe(false);
      expect(hostedRoleAllows("operator", method, false)).toBe(false);
      expect(hostedRoleAllows("operator", method)).toBe(true);
    }
  });

  it("refuses a viewer before the call reaches the app's server", async () => {
    const { handlers, calls, cancels } = setup("viewer");
    await expect(
      Effect.runPromise(handlers[WS_METHODS.mcpAppCall](callInput)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      Effect.runPromise(handlers[WS_METHODS.mcpAppCancel](cancelInput)),
    ).rejects.toMatchObject({ status: 403 });
    expect(calls).toEqual([]);
    expect(cancels).toEqual([]);
  });

  it.each(["operator", "owner"] as const)("lets %s call and cancel", async (role) => {
    const { handlers, calls, cancels } = setup(role);
    await expect(Effect.runPromise(handlers[WS_METHODS.mcpAppCall](callInput))).resolves.toEqual({
      result: { content: [] },
    });
    await expect(
      Effect.runPromise(handlers[WS_METHODS.mcpAppCancel](cancelInput)),
    ).resolves.toEqual({});
    expect(calls).toEqual([callInput]);
    expect(cancels).toEqual([cancelInput]);
  });

  it("answers with a typed error on a node without app calls, and cancels nothing", async () => {
    const { handlers } = setup("owner", false);
    await expect(Effect.runPromise(handlers[WS_METHODS.mcpAppCall](callInput))).rejects.toEqual(
      new McpAppCallError({
        reason: "unavailable",
        message: "This node cannot reach an app's MCP server.",
      }),
    );
    await expect(
      Effect.runPromise(handlers[WS_METHODS.mcpAppCancel](cancelInput)),
    ).resolves.toEqual({});
  });
});
