import "../../index.css";
import { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import { createQuoteCitation } from "@ryco/shared/quoteCitations";
import { DEFAULT_CLIENT_SETTINGS } from "@ryco/contracts/settings";
import { useRef } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { pinMediaQueryMatches } from "../../../test/browserPointer";
import { replaceClientSettingsSnapshot } from "../../hooks/clientSettingsStore";
import { isMacPlatform } from "../../lib/utils";
import { TranscriptSelectionActions, readTranscriptSelection } from "./TranscriptSelectionActions";
import { FINE_POINTER_MEDIA_QUERY } from "./useSendShortcut";

const source = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("source") };
const text = "Keep the draft until the turn is accepted.";
// The whole message selected: no context around it, offsets from its start.
const citation = createQuoteCitation({
  source,
  messageId: MessageId.make("assistant"),
  selector: { exact: text, prefix: "", suffix: "", start: 0, end: text.length },
});
const current = vi.fn();
const side = vi.fn();
const create = vi.fn(async () => {});
function Harness({ loaded = true }: { loaded?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className="relative min-h-screen bg-background p-12 text-foreground">
      <h1 className="mb-8 text-xl">Selection actions</h1>
      <p data-selection-message-id="assistant" tabIndex={0}>
        {text}
      </p>
      <p data-selection-message-id="other">Another message.</p>
      <p data-testid="streaming">Streaming text is excluded.</p>
      <button type="button" className="fixed bottom-4 right-4">
        Outside
      </button>
      {loaded ? (
        <TranscriptSelectionActions
          containerRef={ref}
          source={source}
          canCreate
          canUseSide
          canUseWorktree
          onCurrent={current}
          onSide={side}
          onNew={create}
        />
      ) : null}
    </div>
  );
}
let mounted: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = "";
  vi.clearAllMocks();
  create.mockResolvedValue(undefined);
});
async function select({ waitForPointerToolbar = false } = {}) {
  const node = document.querySelector<HTMLElement>('[data-selection-message-id="assistant"]')!;
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  if (waitForPointerToolbar) {
    await expect.element(page.getByRole("toolbar", { name: "Selection actions" })).toBeVisible();
  }
  // The keyboard path must work while browser focus remains in the transcript.
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.element(page.getByRole("toolbar", { name: "Selection actions" })).toBeVisible();
}
describe("TranscriptSelectionActions", () => {
  it("captures only a single completed message and supports keyboard current/Side actions", async () => {
    mounted = await render(<Harness />);
    await select();
    await expect
      .element(page.getByRole("button", { name: "Add to chat", exact: true }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(current).toHaveBeenCalledWith(citation);
    await select();
    await userEvent.keyboard("{Tab}{Enter}");
    expect(side).toHaveBeenCalledWith(citation);
    const range = document.createRange();
    range.setStart(
      document.querySelector('[data-selection-message-id="assistant"]')!.firstChild!,
      0,
    );
    range.setEnd(document.querySelector('[data-selection-message-id="other"]')!.firstChild!, 4);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(readTranscriptSelection(document.body, source)).toBeNull();
    range.selectNodeContents(document.querySelector('[data-testid="streaming"]')!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(readTranscriptSelection(document.body, source)).toBeNull();
  });
  it("offers its actions for text that was selected before it loaded", async () => {
    mounted = await render(<Harness loaded={false} />);
    const node = document.querySelector<HTMLElement>('[data-selection-message-id="assistant"]')!;
    window.getSelection()!.selectAllChildren(node);
    await mounted.rerender(<Harness />);
    await expect.element(page.getByRole("toolbar", { name: "Selection actions" })).toBeVisible();
  });

  it("quotes a partial selection with the context around it, for finding it again", async () => {
    mounted = await render(<Harness />);
    const node = document.querySelector('[data-selection-message-id="assistant"]')!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 15);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(readTranscriptSelection(document.body, source)?.citation.selector).toEqual({
      exact: "the draft",
      prefix: "Keep ",
      suffix: " until the turn is accepted.",
      start: 5,
      end: 14,
    });
  });
  it("keeps keyboard actions open when a scroll arrives before toolbar focus", async () => {
    mounted = await render(<Harness />);
    // A transcript/composer scroll may already be queued when Alt+Enter opens
    // the toolbar. Deliver it in the same event, before React commits focus.
    const scrollBeforeFocus = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "Enter") window.dispatchEvent(new Event("scroll"));
    };
    document.addEventListener("keydown", scrollBeforeFocus, true);
    try {
      await select({ waitForPointerToolbar: true });
      await expect
        .element(page.getByRole("button", { name: "Add to chat", exact: true }))
        .toHaveFocus();
      await userEvent.keyboard("{Enter}");
      expect(current).toHaveBeenCalledWith(citation);
      await select({ waitForPointerToolbar: true });
      await expect
        .element(page.getByRole("button", { name: "Add to chat", exact: true }))
        .toHaveFocus();
      await userEvent.keyboard("{Tab}{Enter}");
      expect(side).toHaveBeenCalledWith(citation);
      expect(create).not.toHaveBeenCalled();
      await select({ waitForPointerToolbar: true });
      await userEvent.keyboard("{Escape}");
      await expect
        .element(page.getByRole("toolbar", { name: "Selection actions" }))
        .not.toBeInTheDocument();
    } finally {
      document.removeEventListener("keydown", scrollBeforeFocus, true);
    }
  });
  it("retains quote, prompt and location on failure, dismissal and explicit retry", async () => {
    create.mockRejectedValueOnce(new Error("File save failed"));
    mounted = await render(<Harness />);
    await select();
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message for new chat" }).fill("Explain recovery");
    await page.getByLabelText("Work location").selectOptions("worktree");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.element(page.getByRole("alert")).toMatchTextContent("File save failed");
    await expect
      .element(page.getByRole("textbox", { name: "Message for new chat" }))
      .toMatchTextContent("Explain recovery");
    await page.getByRole("textbox", { name: "Message for new chat" }).click();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "Resume new chat draft" }).click();
    await expect.element(page.getByLabelText("Work location")).toHaveValue("worktree");
    await expect.element(page.getByRole("blockquote")).toHaveTextContent(text);
    await page.getByRole("button", { name: "Outside", exact: true }).click();
    await page.getByRole("button", { name: "Resume new chat draft" }).click();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
  it("adds a line with Enter and sends with Mod+Enter under the Always ⌘↵ send shortcut", async () => {
    // The runner's default viewport is the phone tier, where only a fine pointer keeps the
    // setting. Pin it: device-less Linux CI reports none, which would keep Enter sending.
    const restorePointer = pinMediaQueryMatches(FINE_POINTER_MEDIA_QUERY, true);
    replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, sendShortcut: "mod-enter" });
    try {
      mounted = await render(<Harness />);
      await select();
      await page.getByRole("button", { name: "New chat", exact: true }).click();
      const message = page.getByRole("textbox", { name: "Message for new chat" });
      await message.click();
      await userEvent.keyboard("First line{Enter}Second line");
      await expect.element(message).toMatchTextContent(/First line\s*Second line/);
      expect(create).not.toHaveBeenCalled();

      const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
      await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
      await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "First line\nSecond line", intent: "send" }),
      );
    } finally {
      replaceClientSettingsSnapshot(DEFAULT_CLIENT_SETTINGS);
      restorePointer();
    }
  });
  it("allows empty-prompt Open in chat and blocks duplicate submits and dismissal while pending", async () => {
    let finish!: () => void;
    create.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    mounted = await render(<Harness />);
    await select();
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Open in chat" }).click();
    await userEvent.keyboard("{Escape}{Enter}");
    await page.getByRole("button", { name: "Outside", exact: true }).click();
    expect(create).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "",
        intent: "compose",
        citation,
      }),
    );
    finish();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});
