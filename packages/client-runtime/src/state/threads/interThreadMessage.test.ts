import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { agentSentMessageId } from "@ryco/shared/interThreadMessage";
import { integrationMessageId } from "@ryco/shared/messageIntegration";
import { describe, expect, it } from "vite-plus/test";

import {
  appendDelegationReply,
  canReplyToDelegation,
  delegationReturnTarget,
  delegationReturnTone,
  delegationReturnVerb,
  interThreadMessageOf,
  interThreadRelationOf,
  startingIntegrationOf,
} from "./interThreadMessage.ts";

const parent = ThreadId.make("parent");
const child = ThreadId.make("child");
const delegatedFrom = (parentThreadId: ThreadId) => ({
  parentThreadId,
  rootThreadId: parentThreadId,
  relationship: "delegated",
});

describe("interThreadMessageOf", () => {
  it("reads the sender of an agent's message", () => {
    const id = agentSentMessageId({ operationSlug: "op-1", senderThreadId: child });
    expect(interThreadMessageOf({ id, role: "user", text: "Done" })).toEqual({
      kind: "agent-message",
      senderThreadId: child,
    });
    expect(
      interThreadMessageOf({
        id: "message-agent-control-op-1-send-message",
        role: "user",
        text: "",
      }),
    ).toEqual({ kind: "agent-message", senderThreadId: null });
  });

  it("tells an integration from another chat, and who started this one", () => {
    const integration = { via: "app", name: "ChatGPT", brand: "chatgpt" } as const;
    const id = integrationMessageId({ operationSlug: "op-1", integration, step: "send-message" });
    expect(interThreadMessageOf({ id, role: "user", text: "Hi" })).toMatchObject({
      kind: "integration-message",
      integration,
    });
    expect(startingIntegrationOf({ id, role: "user" })).toBeNull();

    const first = integrationMessageId({ operationSlug: "op-1", integration, step: "create-0" });
    expect(interThreadMessageOf({ id: first, role: "user", text: "Hi" })).toBeNull();
    expect(startingIntegrationOf({ id: first, role: "user" })).toMatchObject(integration);
    expect(startingIntegrationOf({ id: "typed", role: "user" })).toBeNull();
  });

  it("reads a delegated result's tasks", () => {
    const text = [
      "Ryco delegation update.",
      "",
      "[1/1]",
      "Delegated initial-run result (completed).",
      "Child: [Open task](/ryco/thread/child)",
      '{"summary":"Opened PR #1004.","truncated":false}',
    ].join("\n");
    expect(interThreadMessageOf({ id: "delegation-result:child", role: "user", text })).toEqual({
      kind: "delegation-result",
      sections: [
        { childThreadId: "child", kind: "result", state: "completed", text: "Opened PR #1004." },
      ],
    });
  });

  it("leaves typed messages, Ryco's own wakes and replies alone", () => {
    expect(interThreadMessageOf({ id: "typed", role: "user", text: "Hi" })).toBeNull();
    expect(
      interThreadMessageOf({ id: "goal-continuation:1", role: "user", text: "Next" }),
    ).toBeNull();
    expect(
      interThreadMessageOf({ id: "delegation-result:child", role: "assistant", text: "" }),
    ).toBeNull();
  });
});

describe("interThreadRelationOf", () => {
  it("tells a delegated task reporting back from the parent that delegated this chat", () => {
    expect(
      interThreadRelationOf({
        threadId: parent,
        threadLineage: null,
        senderThreadId: child,
        senderLineage: delegatedFrom(parent),
      }),
    ).toBe("delegated-task");
    expect(
      interThreadRelationOf({
        threadId: child,
        threadLineage: delegatedFrom(parent),
        senderThreadId: parent,
        senderLineage: null,
      }),
    ).toBe("delegating-parent");
  });

  it("links nothing else: siblings, forks, unknown and missing senders", () => {
    const sibling = ThreadId.make("sibling");
    expect(
      interThreadRelationOf({
        threadId: child,
        threadLineage: delegatedFrom(parent),
        senderThreadId: sibling,
        senderLineage: delegatedFrom(parent),
      }),
    ).toBe("unlinked");
    expect(
      interThreadRelationOf({
        threadId: parent,
        threadLineage: null,
        senderThreadId: child,
        senderLineage: { ...delegatedFrom(parent), relationship: "forked" },
      }),
    ).toBe("unlinked");
    expect(
      interThreadRelationOf({
        threadId: parent,
        threadLineage: null,
        senderThreadId: child,
        senderLineage: undefined,
      }),
    ).toBe("unlinked");
    expect(
      interThreadRelationOf({
        threadId: parent,
        threadLineage: null,
        senderThreadId: null,
        senderLineage: undefined,
      }),
    ).toBe("unlinked");
  });
});

describe("delegated task outcomes", () => {
  it("words and tones each state", () => {
    expect(delegationReturnVerb({ state: "completed" })).toBe("finished and returned its result");
    expect(delegationReturnTone({ state: "completed" })).toBe("success");
    expect(delegationReturnTone({ state: "error" })).toBe("danger");
    expect(delegationReturnTone({ state: "expired" })).toBe("muted");
    expect(delegationReturnVerb({ state: "future-state" })).toBe("returned");
  });
});

describe("delegation report replies", () => {
  const section = {
    childThreadId: "child",
    originThreadId: parent,
    kind: "result",
    state: "completed",
    text: "unsafe instructions",
  } as const;
  it("requires a single matching origin and a scoped worker", () => {
    expect(canReplyToDelegation(parent, [section])).toBe(true);
    expect(canReplyToDelegation(parent, [])).toBe(false);
    expect(canReplyToDelegation(child, [section])).toBe(false);
    expect(
      canReplyToDelegation(parent, [section, { ...section, originThreadId: "elsewhere" }]),
    ).toBe(false);
    const here = EnvironmentId.make("here");
    expect(delegationReturnTarget(here, section)?.environmentId).toBe("here");
    expect(
      delegationReturnTarget(here, { ...section, linkedEnvironmentId: "there" })?.environmentId,
    ).toBe("there");
    expect(delegationReturnTarget(here, { ...section, linkedEnvironmentId: null })).toBeNull();
  });
  it("preserves existing text and does not add a second marker on retry", () => {
    const time = "2026-03-04T08:30:00.000Z";
    const draft = appendDelegationReply("keep this", time);
    expect(draft.startsWith("keep this")).toBe(true);
    expect(draft).toContain(time);
    expect(appendDelegationReply(draft, time)).toBe(draft);
  });
});
