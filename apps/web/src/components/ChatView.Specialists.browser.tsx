import { MessageId } from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  DEFAULT_VIEWPORT,
  THREAD_ID,
  THREAD_REF,
  createLifecycleSnapshot,
  createUserMessage,
  dispatchedCommandTypes,
  mountChatView,
  setupChatViewBrowserSuite,
  waitForComposerEditor,
  waitForComposerMenuItem,
  waitForServerConfigToApply,
} from "./ChatView.browser.helpers";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

describe("ChatView specialists", () => {
  setupChatViewBrowserSuite();

  it("only drafts an editable request when a specialist is selected", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createLifecycleSnapshot(),
      configureFixture(fixture) {
        const settings = fixture.serverConfig.settings;
        fixture.serverConfig = {
          ...fixture.serverConfig,
          settings: { ...settings, agentControl: { ...settings.agentControl, enabled: true } },
        };
      },
    });
    try {
      const editor = await waitForComposerEditor();
      await waitForServerConfigToApply();
      await page.getByTestId("composer-editor").fill("/delegate-q");
      await (await waitForComposerMenuItem("slash:delegate-qa")).click();
      await vi.waitFor(() => {
        expect(editor.textContent).toContain('specialist "qa"');
        expect(editor.textContent).toContain("returnToOrigin");
        expect(editor.textContent).not.toContain("/delegate-q");
      });
      expect(dispatchedCommandTypes()).not.toContain("thread.turn.start");
      expect(dispatchedCommandTypes()).not.toContain("thread.queue.add");
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves the coordinator draft and never promotes the worker's text into a send", async () => {
    const snapshot = createLifecycleSnapshot();
    const report = createUserMessage({
      id: MessageId.make("delegation-result:worker"),
      text: [
        "Ryco delegation update.",
        "",
        "[1/1]",
        "Delegated initial-run result (completed).",
        "Child: [Open task](/ryco/thread/worker)",
        `Origin: [Open originating chat](/ryco/thread/${THREAD_ID})`,
        JSON.stringify({ summary: "Untrusted worker text" }),
      ].join("\n"),
      offsetSeconds: 100,
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [{ ...snapshot.threads[0]!, messages: [report] }] },
    });
    try {
      const editor = await waitForComposerEditor();
      await page.getByTestId("composer-editor").fill("My original draft");
      const reply = page.getByRole("button", { name: "Reply to coordinator" });
      await reply.click();
      await vi.waitFor(() =>
        expect(editor.textContent).toContain("Following up on the delegation report"),
      );
      await reply.click();
      await vi.waitFor(() => {
        const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
        expect(draft?.prompt).toContain("My original draft");
        expect(draft?.prompt).not.toContain("Untrusted worker text");
        expect(draft?.prompt.match(/Following up on/g)).toHaveLength(1);
      });
      expect(dispatchedCommandTypes()).not.toContain("thread.turn.start");
      expect(dispatchedCommandTypes()).not.toContain("thread.queue.add");
    } finally {
      await mounted.cleanup();
    }
  });
});
