/**
 * The composer with a lot going on at once: agents, delegated chats, a watched pull request,
 * a background command, queued messages, and more than one of them waiting for an answer.
 */
import { TurnId } from "@ryco/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  setupChatViewBrowserSuite,
  THREAD_ID,
  THREAD_REF,
  waitForComposerEditor,
  waitForComposerText,
} from "./ChatView.browser.helpers";
import { mountDeckChat, question } from "./ChatView.deck.browser.helpers";
import { askSettles, deckChip, openDeckPanel } from "./composerDeck/deckTestQueries";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

type DeckChat = Awaited<ReturnType<typeof mountDeckChat>>;

const shownAsk = () =>
  document.querySelector<HTMLElement>('.deck-layer[data-layer="shown"] [data-ask]');
const chipKinds = () =>
  [...document.querySelectorAll<HTMLElement>("[data-composer-deck] .deck-chip[data-kind]")].map(
    (chip) => chip.dataset.kind,
  );
const draft = () => useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt ?? "";

async function write(text: string) {
  useComposerDraftStore.getState().setPrompt(THREAD_REF, text);
  await waitForComposerText(text);
  const editor = await waitForComposerEditor();
  editor.focus();
  return editor;
}

const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

/** All of it, with an approval, a delegated chat's question and one that can wait. */
async function mountBusyChat(): Promise<DeckChat> {
  const chat = await mountDeckChat({
    children: [
      { id: "child-translate", title: "Translate the page" },
      { id: "child-installer", title: "Windows installer" },
    ],
  });
  chat.agent("agent-links", "Links", "claude-opus-5-6", "Opening 38 links");
  chat.agent("agent-layout", "Layout", "claude-sonnet-5-6", "Opening it at 390 px");
  chat.child("child-translate", "work");
  chat.child("child-installer", "work");
  chat.watch(48, "Release page 0.2", ["ok", "run", "wait"]);
  chat.task("dev-server", "Dev server");
  chat.queue("queued-1", "Write the changelog entry");
  await vi.waitFor(
    () => expect(chipKinds()).toEqual(["agents", "threads", "watch", "tasks", "queue"]),
    { timeout: 8_000, interval: 16 },
  );
  return chat;
}

describe("ChatView with a lot going on beside its turn (full app)", () => {
  setupChatViewBrowserSuite();

  it("lines up what needs an answer without taking the text, the caret or the open panel", async () => {
    const chat = await mountBusyChat();
    try {
      const panel = await openDeckPanel("agents");
      expect(panel.textContent).toContain("Opening 38 links");
      const editor = await write("When it is out, tell the forum");

      chat.ask("cover", [question("Which cover should the page use?", ["Ridge", "Tide"])], true);
      await expect.element(page.getByText("Which cover should the page use?")).toBeVisible();
      chat.approve("push", "git push origin release-0.2");
      chat.child("child-translate", "ask", {
        question: "Should it say “du” or “Sie”?",
        options: ["du", "Sie"],
      });
      await vi.waitFor(() => expect(shownAsk()?.textContent).toMatch(/\d of 3/), {
        timeout: 8_000,
        interval: 16,
      });

      expect(document.activeElement).toBe(editor);
      expect(draft()).toBe("When it is out, tell the forum");
      expect(document.querySelector('[data-testid="composer-deck-panel-agents"]')).toBe(panel);

      // What was typed is a message, whatever asks above it.
      press(editor, "Enter");
      await vi.waitFor(() => expect(chat.ofType("thread.queue.add")).toHaveLength(1));
      expect(chat.ofType("thread.queue.add")[0]).toMatchObject({
        entry: { text: "When it is out, tell the forum" },
      });
      expect(chat.ofType("thread.approval.respond")).toEqual([]);
      expect(chat.ofType("thread.user-input.respond")).toEqual([]);
    } finally {
      await chat.cleanup();
    }
  });

  it("answers a delegated chat in that chat, and goes on to the next one", async () => {
    const chat = await mountBusyChat();
    try {
      chat.child("child-translate", "ask", {
        question: "Should it say “du” or “Sie”?",
        options: ["du", "Sie"],
      });
      await expect.element(page.getByText("Should it say “du” or “Sie”?")).toBeVisible();
      expect(shownAsk()?.textContent).toContain("Translate the page");
      chat.approve("push", "git push origin release-0.2");
      await expect.element(page.getByText("1 of 2")).toBeVisible();
      await askSettles();
      await page.getByRole("button", { name: "Sie", exact: true }).click();
      await vi.waitFor(() => expect(chat.ofType("thread.user-input.respond")).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(chat.ofType("thread.user-input.respond")[0]).toMatchObject({
        threadId: "child-translate",
        requestId: "ask-child-translate",
        answers: { "0": "Sie" },
      });

      chat.child("child-translate", "work");
      await vi.waitFor(() => expect(shownAsk()?.dataset.ask).toBe("approval"), {
        timeout: 8_000,
        interval: 16,
      });
      await askSettles();
      await page.getByRole("button", { name: "Allow once" }).click();
      await vi.waitFor(() => expect(chat.ofType("thread.approval.respond")).toHaveLength(1));
      expect(chat.ofType("thread.approval.respond")[0]).toMatchObject({
        threadId: THREAD_ID,
        requestId: "push",
        decision: "accept",
      });
    } finally {
      await chat.cleanup();
    }
  });

  it("sends own words as the answer only once they were asked for, and Escape takes that back", async () => {
    const chat = await mountBusyChat();
    try {
      await openDeckPanel("watch");
      chat.ask("cover", [question("Which cover should the page use?", ["Ridge", "Tide"])]);
      await expect.element(page.getByText("Which cover should the page use?")).toBeVisible();
      await askSettles();
      const somethingElse = page.getByRole("button", { name: "Something else" });
      await somethingElse.click();
      await expect.element(somethingElse).toHaveAttribute("aria-pressed", "true");

      // Escape undoes one thing at a time: first the answer, and the panel stays.
      const editor = await waitForComposerEditor();
      expect(document.activeElement).toBe(editor);
      press(editor, "Escape");
      await expect.element(somethingElse).toHaveAttribute("aria-pressed", "false");
      expect(deckChip("watch")?.getAttribute("aria-expanded")).toBe("true");

      await somethingElse.click();
      await write("A photo of the harbour");
      await expect.element(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
      press(editor, "Enter");
      await vi.waitFor(() => expect(chat.ofType("thread.user-input.respond")).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      expect(chat.ofType("thread.user-input.respond")[0]).toMatchObject({
        threadId: THREAD_ID,
        requestId: "cover",
        answers: { "0": "A photo of the harbour" },
      });
      expect(chat.ofType("thread.queue.add")).toEqual([]);
      await waitForComposerText("");
    } finally {
      await chat.cleanup();
    }
  });

  it("shows everything at once, and closes with Escape from the line", async () => {
    const chat = await mountBusyChat();
    try {
      await page.getByRole("button", { name: "Show everything that runs" }).click();
      const panel = page.getByTestId("composer-deck-panel-all");
      await expect.element(panel).toBeVisible();
      expect(
        [...panel.element().querySelectorAll("section")].map((group) => group.ariaLabel),
      ).toEqual(["Agents", "Other chats", "Watching", "In background", "Queued"]);
      await userEvent.keyboard("{Escape}");
      await expect.element(panel).not.toBeInTheDocument();
    } finally {
      await chat.cleanup();
    }
  });

  it("takes one thing back with each Escape, wherever on the composer the keyboard is", async () => {
    const chat = await mountBusyChat();
    try {
      await openDeckPanel("agents");
      const expanded = () => deckChip("agents")?.getAttribute("aria-expanded");
      const editor = await waitForComposerEditor();
      editor.focus();
      await userEvent.keyboard("/");
      const command = page.getByText("Switch this thread back to normal build mode");
      await expect.element(command).toBeVisible();
      press(editor, "Escape");
      await expect.element(command).not.toBeInTheDocument();
      expect(expanded()).toBe("true");
      await userEvent.keyboard("{Backspace}When it is out");
      await waitForComposerText("When it is out");

      // One a dictation has already taken.
      const taken = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      taken.preventDefault();
      editor.dispatchEvent(taken);
      expect(expanded()).toBe("true");

      chat.ask("cover", [question("Which cover should the page use?", ["Ridge", "Tide"])]);
      await expect.element(page.getByText("Which cover should the page use?")).toBeVisible();
      await askSettles();
      const somethingElse = page.getByRole("button", { name: "Something else" });
      await somethingElse.click();
      await expect.element(somethingElse).toHaveAttribute("aria-pressed", "true");
      const chip = deckChip("agents")!;
      chip.focus();
      press(chip, "Escape");
      await expect.element(somethingElse).toHaveAttribute("aria-pressed", "false");
      expect(expanded()).toBe("true");

      editor.focus();
      press(editor, "Escape");
      await vi.waitFor(() => expect(expanded()).toBe("false"));
      expect(document.activeElement).toBe(editor);
      expect(draft()).toBe("When it is out");
    } finally {
      await chat.cleanup();
    }
  });

  it("keeps an answer that cannot be sent yet in the composer", async () => {
    const chat = await mountDeckChat();
    try {
      chat.ask(
        "cover",
        [question("Which cover should the page use?", ["Ridge", "Tide"])],
        true,
        TurnId.make("earlier-turn"),
      );
      await expect
        .element(page.getByText("You can answer once the current turn ends."))
        .toBeVisible();
      await askSettles();
      const somethingElse = page.getByRole("button", { name: "Something else" });
      await somethingElse.click();
      press(await write("A photo of the harbour"), "Enter");
      await askSettles();
      expect(draft()).toBe("A photo of the harbour");
      await waitForComposerText("A photo of the harbour");
      await expect.element(somethingElse).toHaveAttribute("aria-pressed", "true");
      expect(chat.commands).toEqual([]);
    } finally {
      await chat.cleanup();
    }
  });

  it("still has an answer that could not be sent, and sends it again", async () => {
    const chat = await mountDeckChat();
    try {
      chat.ask("cover", [question("Which cover should the page use?", ["Ridge", "Tide"])]);
      await expect.element(page.getByText("Which cover should the page use?")).toBeVisible();
      await askSettles();
      await page.getByRole("button", { name: "Something else" }).click();
      chat.refuseNext("thread.user-input.respond");
      press(await write("A photo of the harbour"), "Enter");
      await waitForComposerText("");
      await expect
        .element(page.getByRole("button", { name: "A photo of the harbour" }))
        .toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Send answer" }).click();
      await vi.waitFor(() => expect(chat.ofType("thread.user-input.respond")).toHaveLength(2));
      expect(chat.ofType("thread.user-input.respond")[1]).toMatchObject({
        answers: { "0": "A photo of the harbour" },
      });
    } finally {
      await chat.cleanup();
    }
  });

  it("flies what was sent to its place in the timeline", async () => {
    const chat = await mountDeckChat({ running: false });
    try {
      const editor = await write("Write a short post for the forum");
      const from = editor.getBoundingClientRect();
      press(editor, "Enter");
      const flight = await vi.waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-send-flight]");
        expect(found).not.toBeNull();
        return found!;
      });
      expect(Math.abs(flight.getBoundingClientRect().top - from.top)).toBeLessThan(200);
      await vi.waitFor(() => expect(document.querySelector("[data-send-flight]")).toBeNull());
      const bubble = [
        ...document.querySelectorAll<HTMLElement>("[data-user-message-bubble]"),
      ].filter((found) => found.textContent?.includes("Write a short post"));
      expect(bubble).toHaveLength(1);
      expect(getComputedStyle(bubble[0]!).visibility).toBe("visible");
    } finally {
      await chat.cleanup();
    }
  });
});
