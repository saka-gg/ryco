import { describe, expect, it } from "vite-plus/test";
import { Schema } from "effect";

import { AGENT_CONTROL_CAPABILITIES, AgentControlActionPlan } from "./agentControl.ts";
import { AgentControlInspectThreadInput } from "./agentControlInspection.ts";
import {
  AgentControlMcpCreateThreadsInput,
  AgentControlMcpListThreadsInput,
  AgentControlMcpSendMessageInput,
} from "./agentControlMcp.ts";
import { AgentControlQueueListInput } from "./agentControlQueue.ts";

const decodePlan = Schema.decodeUnknownSync(AgentControlActionPlan);

const node = {
  environmentId: "env-mac-mini",
  linkId: "link-0123456789abcdef",
  label: "Mac mini",
  agentWrites: "ask",
};

describe("Agent Control on linked nodes", () => {
  it("grants writes on linked nodes with their own capability", () => {
    expect(AGENT_CONTROL_CAPABILITIES.controlNodes).toBe("nodes.control");
    expect(AGENT_CONTROL_CAPABILITIES.readNodes).toBe("nodes.read");
  });

  it("pins the linked node on thread plans, and only its known fields", () => {
    const plan = decodePlan({
      kind: "sendMessage",
      node,
      threadId: "thread-1",
      text: "hello",
      delivery: "queue",
    });
    expect(plan.kind === "sendMessage" ? plan.node : undefined).toEqual(node);
    expect(() =>
      decodePlan({
        kind: "interruptThread",
        node: { ...node, endpoint: "https://example.test" },
        threadId: "thread-1",
      }),
    ).toThrow();
    expect(() =>
      decodePlan({
        kind: "sendMessage",
        node: { ...node, agentWrites: "always" },
        threadId: "t",
        text: "x",
        delivery: "queue",
      }),
    ).toThrow();
  });

  it("takes node on the tools that act on linked nodes", () => {
    expect(
      Schema.decodeUnknownSync(AgentControlMcpListThreadsInput)({ node: "Mac mini" }).node,
    ).toBe("Mac mini");
    expect(
      Schema.decodeUnknownSync(AgentControlMcpSendMessageInput)({
        requestId: "r1",
        node: "env-mac-mini",
        threadId: "thread-1",
        text: "hi",
        delivery: "steer",
      }).node,
    ).toBe("env-mac-mini");
    expect(
      Schema.decodeUnknownSync(AgentControlMcpCreateThreadsInput)({
        requestId: "r2",
        node: "mini",
        entries: [
          {
            projectId: "project-1",
            title: "Task",
            prompt: "Do it",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            runtimeMode: "approval-required",
            envMode: "worktree",
          },
        ],
      }).node,
    ).toBe("mini");
    expect(
      Schema.decodeUnknownSync(AgentControlInspectThreadInput)({
        node: "mini",
        threadId: "thread-1",
        section: "info",
      }).node,
    ).toBe("mini");
    expect(
      Schema.decodeUnknownSync(AgentControlQueueListInput)({ node: "mini", threadId: "t" }).node,
    ).toBe("mini");
    expect(() => Schema.decodeUnknownSync(AgentControlMcpListThreadsInput)({ node: "" })).toThrow();
  });
});
