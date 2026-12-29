import { EventId, MessageId, type OrchestrationReadModel } from "@ryco/contracts";
import { INTEGRATION_ACTION_ACTIVITY_KIND } from "@ryco/contracts/orchestration";
import { integrationMessageId } from "@ryco/shared/messageIntegration";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_VIEWPORT,
  createSnapshotForTargetUser,
  mountChatView,
  setupChatViewBrowserSuite,
} from "./ChatView.browser.helpers";

// Hoisted per suite: a mock registered from the shared helpers runs after this file's static imports.
vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

const integration = { via: "app", name: "ChatGPT", brand: "chatgpt" } as const;
const idOf = (step: "send-message" | "create-0") =>
  MessageId.make(integrationMessageId({ operationSlug: "op-1", integration, step }));
const at = (minute: number) => `2026-12-27T10:0${minute}:00.000Z`;

/** A chat ChatGPT started, wrote into and renamed. */
function snapshotWithChatGpt(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: MessageId.make("unused"),
    targetText: "unused",
  });
  const thread = snapshot.threads[0]!;
  const message = (id: string, role: "user" | "assistant", text: string, minute: number) => ({
    ...thread.messages[0]!,
    id: MessageId.make(id),
    role,
    text,
    createdAt: at(minute),
    updatedAt: at(minute),
  });
  return {
    ...snapshot,
    threads: [
      {
        ...thread,
        messages: [
          message(idOf("create-0"), "user", "Checkout loses the cart after sign-in. Fix it.", 0),
          message("reply-1", "assistant", "Fixed: the cart now follows the session.", 1),
          message(idOf("send-message"), "user", "Please also add a test for an empty cart.", 3),
          message("reply-2", "assistant", "Added a test for the empty cart.", 4),
        ],
        activities: [
          {
            id: EventId.make("integration-action:1"),
            tone: "info",
            kind: INTEGRATION_ACTION_ACTIVITY_KIND,
            summary: "ChatGPT renamed this thread to “Cart after sign-in”",
            payload: { ...integration, action: "renamed" },
            turnId: null,
            createdAt: at(2),
          },
        ],
      },
    ],
  };
}

describe("ChatView integrations (full app)", () => {
  setupChatViewBrowserSuite();

  it("says which connected app started the chat, wrote into it and renamed it", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: snapshotWithChatGpt(),
    });
    try {
      const started = page.getByText("Started by");
      await expect.element(started).toBeVisible();
      expect(started.element().closest("[data-started-by-integration]")?.textContent).toBe(
        "Started byChatGPT",
      );
      // The first message is still the chat's own prompt, in its bubble.
      await expect
        .element(page.getByText("Checkout loses the cart after sign-in. Fix it."))
        .toBeVisible();

      const sent = page.getByRole("group", { name: "ChatGPT sent a message" });
      await expect
        .element(sent.getByText("Please also add a test for an empty cart."))
        .toBeVisible();
      await expect.element(sent.getByText("connected app")).toBeVisible();

      const renamed = page.getByRole("note", {
        name: "ChatGPT renamed this thread to “Cart after sign-in”",
      });
      await expect.element(renamed).toBeVisible();
      expect(document.body.textContent).not.toContain("Work log");
      expect(document.body.textContent).not.toContain("Another agent");
    } finally {
      await mounted.cleanup();
    }
  });
});
