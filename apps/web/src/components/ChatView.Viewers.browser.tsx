import type { MessageId, OrchestrationReadModel } from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  createSnapshotForTargetUser,
  DEFAULT_VIEWPORT,
  mountChatView,
  setupChatViewBrowserSuite,
  THREAD_ID,
  waitForElement,
} from "./ChatView.browser.helpers";

const REPLY = `## Terminal libraries

| Library | Stars | Rendering | What it does well | What to watch out for |
| --- | --- | --- | --- | --- |
| xterm.js | 17.8k | WebGL or DOM | Mature, used by VS Code, with add-ons for search, links and images | Reflow of long wrapped lines is slow and its WebGL add-on loses its context after sleep |
| hterm | 1.1k | DOM | Simple | Hardly maintained |

![Startup times](https://images.invalid/startup.png) ![Memory use](https://images.invalid/memory.png)

[![Linked](https://images.invalid/linked.png)](https://example.com)`;

function snapshotWithReply(text: string): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-viewers" as MessageId,
    targetText: "compare the libraries",
  });
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            messages: thread.messages.map((message, index) =>
              index === thread.messages.length - 1 ? { ...message, text } : message,
            ),
          }
        : thread,
    ),
  };
}

const viewer = (name: string) => page.getByRole("dialog", { name });

describe("ChatView viewers", () => {
  setupChatViewBrowserSuite();

  it("opens a reply's table over the chat and hands the focus back on Escape", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: snapshotWithReply(REPLY),
    });
    try {
      const table = await waitForElement(
        () => document.querySelector<HTMLElement>(".chat-markdown-table"),
        "Unable to find the reply's table.",
      );
      const scroller = table.querySelector<HTMLElement>(".chat-markdown-table-scroll")!;
      // More columns than room: it scrolls instead of splitting the short ones.
      expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
      const [name, stars] = [...table.querySelectorAll<HTMLElement>("tbody td")];
      expect(name!.offsetWidth).toBeLessThan(140);
      expect(getComputedStyle(stars!).textAlign).toBe("end");

      await userEvent.hover(table);
      await page.getByRole("button", { name: "Open table larger" }).click();
      await expect.element(viewer("Terminal libraries")).toBeVisible();
      await expect.element(viewer("Terminal libraries").getByText("2 rows")).toBeVisible();
      const view = document.querySelector<HTMLElement>(".chat-markdown-table-view")!;
      expect(getComputedStyle(view.querySelector("table")!).fontSize).toBe("14px");
      expect(getComputedStyle(view.querySelector("tbody td")!).position).toBe("sticky");

      await userEvent.keyboard("{Escape}");
      await expect.element(viewer("Terminal libraries")).not.toBeInTheDocument();
      expect(document.activeElement).toBe(table);
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens an image written in a reply, with the reply's other images a step away", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: snapshotWithReply(REPLY),
    });
    try {
      await page.getByRole("button", { name: "Preview Startup times" }).click();
      const dialog = viewer("Expanded image preview");
      await expect.element(dialog.getByText("1 of 2")).toBeVisible();
      await dialog.getByRole("button", { name: "Next image" }).click();
      await expect.element(dialog.getByText("Memory use")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(dialog).not.toBeInTheDocument();

      // An image inside a link keeps following the link.
      const linked = await vi.waitFor(() => {
        const image = document.querySelector<HTMLElement>('.chat-markdown a img[alt="Linked"]');
        if (!image) throw new Error("Unable to find the linked image.");
        return image;
      });
      expect(linked.closest("button")).toBeNull();
    } finally {
      await mounted.cleanup();
    }
  });
});
