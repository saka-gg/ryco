import { ProviderInstanceId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { conversationsToDelete, type ProviderConversation } from "./temporaryThreadErase.ts";

const claude = (resume: string, turnCount = 1): ProviderConversation => ({
  instanceId: ProviderInstanceId.make("claudeAgent"),
  resumeCursor: { resume, turnCount },
  cwd: "/work",
});
const codex = (threadId: string): ProviderConversation => ({
  instanceId: ProviderInstanceId.make("codex"),
  resumeCursor: { threadId },
});

describe("conversationsToDelete", () => {
  it("takes every conversation the chat had, each once however far it got", () => {
    expect(conversationsToDelete([claude("a", 1), codex("b"), claude("a", 7)], [])).toEqual([
      claude("a", 7),
      codex("b"),
    ]);
  });

  it("leaves one that another thread continues", () => {
    expect(conversationsToDelete([claude("a"), codex("b")], [claude("a", 3), codex("c")])).toEqual([
      codex("b"),
    ]);
  });
});
