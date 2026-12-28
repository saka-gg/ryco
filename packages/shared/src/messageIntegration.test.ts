import { describe, expect, it } from "vite-plus/test";

import {
  agentSentMessageId,
  agentSentMessageSenderThreadId,
  isAgentSentMessageId,
} from "./interThreadMessage.ts";
import {
  activityIntegrationOf,
  integrationMessageId,
  messageIntegrationOf,
  type MessageIntegration,
} from "./messageIntegration.ts";

describe("an integration behind a message", () => {
  const sent = (integration: MessageIntegration) =>
    integrationMessageId({ operationSlug: "op-1", integration, step: "send-message" });

  it("keeps the name and brand it had, in ids older clients still fold", () => {
    const chatgpt = { via: "app", name: "ChatGPT", brand: "chatgpt" } as const;
    expect(sent(chatgpt)).toBe("message-agent-control-op-1-app:chatgpt:ChatGPT-send-message");
    expect(isAgentSentMessageId(sent(chatgpt))).toBe(true);
    expect(agentSentMessageSenderThreadId(sent(chatgpt))).toBeNull();
    expect(messageIntegrationOf(sent(chatgpt))).toEqual({ ...chatgpt, action: "sent" });

    const started = integrationMessageId({
      operationSlug: "op-1",
      integration: chatgpt,
      step: "create-0",
    });
    expect(isAgentSentMessageId(started)).toBe(false);
    expect(messageIntegrationOf(started)).toEqual({ ...chatgpt, action: "started" });
  });

  it.each([
    "Work: sam@example.com",
    "a-from:thread-send-message",
    "x-mcp:claude:Claude-create-0",
    "100 % 日本語 🚀",
  ])("reads back the name %s, and never another sender from it", (name) => {
    const id = sent({ via: "mcp", name, brand: null });
    expect(messageIntegrationOf(id)).toEqual({ via: "mcp", name, brand: null, action: "sent" });
    expect(agentSentMessageSenderThreadId(id)).toBeNull();
  });

  it("takes a name cut inside a character, and an unknown brand", () => {
    const cut = sent({ via: "app", name: "Rocket \uD83D", brand: null });
    expect(messageIntegrationOf(cut)?.name).toBe("Rocket \uFFFD");
    expect(
      messageIntegrationOf("message-agent-control-op-1-app:later:New-send-message"),
    ).toMatchObject({ name: "New", brand: null });
  });

  it("reads none from an agent's message, an older node's id or a person's", () => {
    for (const id of [
      agentSentMessageId({ operationSlug: "op-1", senderThreadId: "thread:9b" }),
      "message-agent-control-op-1-create-0",
      "message-agent-control-op-1-send-message",
      "message-agent-control-op-1-app:chatgpt:%E0-send-message",
      "typed-app:chatgpt:ChatGPT-send-message",
    ]) {
      expect(messageIntegrationOf(id)).toBeNull();
    }
  });

  it("reads who acted from an activity, whatever a cut payload lacks", () => {
    const kind = "integration.action";
    const payload = { via: "app", name: "Claude", brand: "claude", action: "stopped" };
    expect(activityIntegrationOf({ kind, payload })).toEqual({
      via: "app",
      name: "Claude",
      brand: "claude",
    });
    expect(activityIntegrationOf({ kind, payload: { name: "Claude" } })).toEqual({
      via: "mcp",
      name: "Claude",
      brand: null,
    });
    expect(activityIntegrationOf({ kind, payload: null })).toBeNull();
    expect(activityIntegrationOf({ kind: "tool.completed", payload })).toBeNull();
  });
});
