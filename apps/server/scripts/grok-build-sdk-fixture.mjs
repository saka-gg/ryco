// Preloaded in the test child only. Exercise the real worker, ACP wire and SDK imports offline.
import { strict as assert } from "node:assert";
import { Agent, Cursor } from "@cursor/sdk";

Cursor.auth.login = async ({ store, openBrowser, onLoginUrl }) => {
  assert.equal(openBrowser, false);
  onLoginUrl("https://example.test/authorize");
  await store.save({
    version: 1,
    apiKey: "test-key",
    backendUrl: "https://example.test",
    createdAtMs: Date.now(),
  });
};

Cursor.models.list = async ({ apiKey }) => {
  assert.equal(apiKey, "test-key");
  return [
    {
      id: "test-model",
      displayName: "Test model",
      parameters: [{ id: "fast", values: [{ value: "true" }, { value: "false" }] }],
    },
  ];
};

function agent(agentId, options) {
  assert.equal(options.apiKey, "test-key");
  assert.equal(options.local.cwd, process.cwd());
  const mode = process.argv[2];
  assert.equal(options.local.sandboxOptions.enabled, mode !== "full");
  assert.equal(options.local.settingSources.includes("project"), mode === "full");
  if (mode === "text") assert.deepEqual(options.tools, []);
  return {
    agentId,
    close() {},
    async send(message, { model, mode: interaction, onDelta }) {
      if (mode === "text") assert.deepEqual(model, { id: "default" });
      if (message.text === "approve") {
        assert.deepEqual(message.images, [{ data: "AQID", mimeType: "image/png" }]);
        assert.equal(interaction, "plan");
        assert.deepEqual(model.params, [{ id: "fast", value: "true" }]);
        const decision = await options.local.onToolApproval(
          { kind: "shell", command: "pwd", workingDirectory: process.cwd() },
          { signal: new AbortController().signal },
        );
        assert.equal(decision.kind, "rejected");
        const toolCall = { type: "shell", args: { command: "git status" } };
        await onDelta({ update: { type: "tool-call-started", callId: "cmd", toolCall } });
        await onDelta({
          update: {
            type: "tool-call-completed",
            callId: "cmd",
            toolCall: {
              ...toolCall,
              result: { status: "success", value: { exitCode: 1, stderr: "failed" } },
            },
          },
        });
      }
      if (message.text === "tools") {
        await onDelta({
          update: {
            type: "tool-call-completed",
            callId: "mcp",
            toolCall: {
              type: "mcp",
              args: { toolName: "list" },
              result: {
                status: "success",
                value: {
                  isError: false,
                  content: [
                    { text: { text: "MCP reply" } },
                    { image: { data: "AQID", mimeType: "image/png" } },
                  ],
                },
              },
            },
          },
        });
        await onDelta({
          update: {
            type: "tool-call-completed",
            callId: "read",
            toolCall: {
              type: "read",
              args: { path: "missing" },
              result: { status: "error", error: { message: "File not found" } },
            },
          },
        });
      }
      if (message.text === "wait") {
        const { promise, resolve } = Promise.withResolvers();
        await onDelta({ update: { type: "text-delta", text: "waiting" } });
        return { cancel: async () => resolve({ status: "cancelled" }), wait: () => promise };
      }
      await onDelta({ update: { type: "thinking-delta", text: "considering" } });
      await onDelta({ update: { type: "text-delta", text: "streamed" } });
      return {
        wait: async () => ({
          status: "finished",
          result: "streamed",
          usage: {
            totalTokens: 12,
            inputTokens: 10,
            outputTokens: 2,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        }),
      };
    },
  };
}

Agent.create = async (options) => agent("sdk-id", options);
Agent.resume = async (id, options) => {
  assert.equal(id, "sdk-id");
  return agent(id, options);
};
