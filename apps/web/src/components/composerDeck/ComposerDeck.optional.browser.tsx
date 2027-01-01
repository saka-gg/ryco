import "../../index.css";

import type { ChatFileUploadRecord } from "@ryco/client-runtime/state/composer";
import type { PendingUserInput } from "@ryco/client-runtime/state/session";
import type { OptionalAnswerRoute } from "@ryco/client-runtime/state/user-input";
import {
  ApprovalRequestId,
  EnvironmentId,
  EventId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import type { OptionalQuestionUploads } from "../chat/optionalQuestionAnswer";
import { giveAnswer, readAnswerTarget } from "./answerTarget";
import { makeDeckModel, TestDeck } from "./composerDeckTestFixtures";
import { askSettles } from "./deckTestQueries";
import type { DeckOptionalQuestions } from "./composerDeckContext";

// A question the agent goes on without: it can wait, and it outlives its turn.

const question = (id: string, text = "Who is this for?"): PendingUserInput => ({
  requestId: ApprovalRequestId.make(`optional:${id}`),
  userInputIdentity: {
    requestEventId: EventId.make(`event-${id}`),
    runtimeSessionId: RuntimeSessionId.make("runtime"),
  },
  nonBlocking: true,
  turnId: TurnId.make("turn-1"),
  itemId: `item-${id}`,
  createdAt: "2026-09-27T10:00:00.000Z",
  questions: [
    {
      id: "0",
      header: "Audience",
      question: text,
      options: [{ label: "Engineers", description: "Engineers" }],
      multiSelect: false,
    },
  ],
});

const input = question("test");

/** The thread's session on each route: the question's turn runs, none does, or a later one. */
const SESSIONS = {
  steer: { orchestrationStatus: "running", activeTurnId: TurnId.make("turn-1") },
  message: { orchestrationStatus: "ready", activeTurnId: undefined },
  wait: { orchestrationStatus: "running", activeTurnId: TurnId.make("turn-2") },
} as const satisfies Record<OptionalAnswerRoute, unknown>;

let threadCount = 0;
/** Each test asks in its own thread: drafts outlive what shows them, by design. */
function asked(route: OptionalAnswerRoute, inputs = [input]) {
  threadCount += 1;
  const environmentId = EnvironmentId.make("optional-env");
  const threadId = ThreadId.make(`optional-${threadCount}`);
  const onRespond = vi.fn(async () => {});
  const onSendAsMessage = vi.fn<DeckOptionalQuestions["onSendAsMessage"]>(async () => {});
  const view = (patch: Partial<DeckOptionalQuestions> = {}) => (
    <TestDeck
      model={{
        environmentId,
        threadId,
        optional: {
          inputs,
          session: SESSIONS[route],
          disabledReason: null,
          onRespond,
          onSendAsMessage,
          uploads: null,
          ...patch,
        },
      }}
    />
  );
  return {
    view,
    onRespond,
    onSendAsMessage,
    threadKey: makeDeckModel({ environmentId, threadId }).threadKey,
  };
}

/** The composer's upload queue, in memory: a file stays "uploading" until the test settles it. */
function fakeUploads() {
  let records: ReadonlyMap<string, ChatFileUploadRecord> = new Map();
  const listeners = new Set<() => void>();
  const put = (id: string, record: ChatFileUploadRecord | null) => {
    const next = new Map(records);
    if (record) next.set(id, record);
    else next.delete(id);
    records = next;
    for (const listener of listeners) listener();
  };
  const uploads: OptionalQuestionUploads = {
    maxBytes: 1024 * 1024,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => records,
    enqueue: (attachmentId, file) =>
      put(attachmentId, {
        attachmentId,
        threadId: "thread" as never,
        environmentId: "environment" as never,
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        readBytes: () => new Uint8Array(),
        status: { kind: "uploading", progress: 0.5 },
      }),
    release: vi.fn((attachmentId: string) => put(attachmentId, null)),
    usableToken: (attachmentId) => {
      const status = records.get(attachmentId)?.status;
      return status?.kind === "uploaded" ? status.uploadToken : null;
    },
  };
  const finishAll = () => {
    for (const [id, record] of records)
      put(id, {
        ...record,
        status: { kind: "uploaded", uploadToken: `token-${id}`, expiresAt: "2999-01-01T00:00:00Z" },
      });
  };
  return { uploads, finishAll };
}

function attachFile(file: File) {
  const field = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  field.files = transfer.files;
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

let mounted: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

async function mountAsked(view: React.ReactElement) {
  mounted = await render(view);
  await askSettles();
  return mounted;
}
const option = (name: string) => page.getByRole("button", { name, exact: true });
const inView = () => document.querySelector('.deck-layer[data-layer="shown"] [data-ask]')!;

it("sends a choice into the running turn, and never as a message", async () => {
  const { view, onRespond, onSendAsMessage } = asked("steer");
  await mountAsked(view());
  await expect.element(page.getByText("can wait")).toBeVisible();
  await option("Engineers").click();
  await vi.waitFor(() =>
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(
      input.requestId,
      { "0": "Engineers" },
      input.userInputIdentity,
    ),
  );
  expect(onSendAsMessage).not.toHaveBeenCalled();
  // No file can go into a running turn.
  await expect.element(option("Attach files")).not.toBeInTheDocument();
});

it("takes an answer in the reader's own words from the composer, once they chose to write one", async () => {
  const { view, onRespond, threadKey } = asked("steer");
  await mountAsked(view());
  expect(readAnswerTarget(threadKey)).toBeNull();
  await option("Something else").click();
  const target = readAnswerTarget(threadKey)!;
  expect(target.question).toBe("Who is this for?");
  await expect.element(option("Something else")).toHaveAttribute("aria-pressed", "true");
  expect(giveAnswer(target, "Designers")).toBe("taken");
  await vi.waitFor(() =>
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(
      input.requestId,
      { "0": "Designers" },
      input.userInputIdentity,
    ),
  );
});

it("can be dismissed, and takes nothing while the connection is gone", async () => {
  const { view, onRespond } = asked("steer");
  const { rerender } = await mountAsked(view());
  await option("Dismiss").click();
  expect(onRespond).toHaveBeenLastCalledWith(input.requestId, {}, input.userInputIdentity);
  const reason = "Available when Studio Mac is connected";
  await rerender(view({ disabledReason: reason }));
  await expect.element(page.getByText(reason)).toBeVisible();
  await expect.element(option("Dismiss")).toBeDisabled();
  await expect.element(option("Engineers")).toBeDisabled();
  await rerender(view());
  await expect.element(page.getByText(reason)).not.toBeInTheDocument();
});

it("is answered by a new message after its turn, with files once they are uploaded", async () => {
  const { view, onRespond, onSendAsMessage } = asked("message");
  const { uploads, finishAll } = fakeUploads();
  await mountAsked(view({ uploads }));
  await expect
    .element(page.getByText("Your answer is sent as a new message", { exact: false }))
    .toBeVisible();
  attachFile(new File(["mockup"], "mockup.png", { type: "image/png" }));
  await expect.element(option("Remove mockup.png")).toMatchTextContent("Uploading…");
  await option("Engineers").click();
  // The choice stands, and waits for the upload.
  await expect.element(option("Send answer")).toBeDisabled();
  await expect.element(page.getByText("Uploading 'mockup.png'…")).toBeVisible();
  await askSettles();
  expect(onSendAsMessage).not.toHaveBeenCalled();
  finishAll();
  await option("Send answer").click();
  await vi.waitFor(() => expect(onSendAsMessage).toHaveBeenCalledTimes(1));
  const [, answers, attachments] = onSendAsMessage.mock.calls[0]!;
  expect(answers).toEqual({ "0": "Engineers" });
  expect(attachments).toEqual([
    expect.objectContaining({
      type: "file",
      name: "mockup.png",
      mimeType: "image/png",
      uploadToken: expect.stringMatching(/^token-/),
    }),
  ]);
  expect(onRespond).not.toHaveBeenCalled();
  // Sent: the draft and its upload are gone.
  expect(uploads.release).toHaveBeenCalledTimes(1);
  await expect.element(option("Remove mockup.png")).not.toBeInTheDocument();
});

it("keeps the answer when the node refuses it or the dismissal", async () => {
  const { view, onRespond, onSendAsMessage } = asked("message");
  onSendAsMessage.mockRejectedValueOnce(new Error("already answered"));
  onRespond.mockRejectedValueOnce(new Error("offline"));
  await mountAsked(view());
  await option("Engineers").click();
  await expect.element(page.getByRole("alert")).toMatchTextContent("Could not submit the answer");
  await option("Dismiss").click();
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent("Could not dismiss the question");
  await expect.element(option("Engineers")).toHaveAttribute("aria-pressed", "true");
  await option("Send answer").click();
  await vi.waitFor(() => expect(onSendAsMessage).toHaveBeenCalledTimes(2));
});

it("holds the answer while another turn runs, and can still be dismissed", async () => {
  const { view, onRespond, onSendAsMessage } = asked("wait");
  await mountAsked(view());
  await expect.element(page.getByText("You can answer once the current turn ends.")).toBeVisible();
  await option("Engineers").click();
  await expect.element(option("Send answer")).toBeDisabled();
  await option("Dismiss").click();
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(input.requestId, {}, input.userInputIdentity);
  expect(onSendAsMessage).not.toHaveBeenCalled();
});

it("takes own words and several choices only once they can be sent", async () => {
  const several = {
    ...input,
    questions: [{ ...input.questions[0]!, multiSelect: true }],
  };
  const { view, onSendAsMessage, threadKey } = asked("wait", [several]);
  const { rerender } = await mountAsked(view());
  await option("Engineers").click();
  await expect.element(option("Send answer")).toBeDisabled();
  await option("Something else").click();
  const target = readAnswerTarget(threadKey)!;
  expect(giveAnswer(target, "Designers")).toBe("held");
  expect(readAnswerTarget(threadKey)).toBe(target);

  await rerender(view({ session: SESSIONS.message }));
  await expect.element(option("Send answer")).toBeEnabled();
  expect(giveAnswer(target, "Designers")).toBe("taken");
  await vi.waitFor(() => expect(onSendAsMessage).toHaveBeenCalledTimes(1));
});

it("can be dismissed when its answer was never confirmed, but not while that is on its way", async () => {
  const { view, onRespond } = asked("wait", [{ ...input, responseState: "uncertain" }]);
  const { rerender } = await mountAsked(view());
  await expect.element(page.getByText("Delivery is unconfirmed", { exact: false })).toBeVisible();
  await expect.element(option("Engineers")).toBeDisabled();
  await option("Dismiss").click();
  expect(onRespond).toHaveBeenCalledTimes(1);
  await rerender(view({ inputs: [{ ...input, responseState: "submitting" }] }));
  await expect.element(option("Dismiss")).toBeDisabled();
});

it("takes one place however many wait, newest first, and dismisses them all at once", async () => {
  const inputs = Array.from({ length: 9 }, (_, index) =>
    question(`${index}`, `Question ${index}?`),
  );
  const { view, onRespond } = asked("wait", inputs);
  onRespond.mockRejectedValueOnce(new Error("offline"));
  await mountAsked(view());
  await expect.element(page.getByText("1 of 9")).toBeVisible();
  expect(inView().textContent).toContain("Question 8?");
  await option("Dismiss all").click();
  await vi.waitFor(() => expect(onRespond).toHaveBeenCalledTimes(9));
  for (const entry of inputs)
    expect(onRespond).toHaveBeenCalledWith(entry.requestId, {}, entry.userInputIdentity);
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent("Could not dismiss the question");
});

it("stays on the one in view as others come and go, and its neighbour takes its place", async () => {
  const [first, second, third, fourth] = ["First?", "Second?", "Third?", "Fourth?"].map((text) =>
    question(text, text),
  ) as [PendingUserInput, PendingUserInput, PendingUserInput, PendingUserInput];
  const { view } = asked("message", [first, second, third]);
  const { rerender } = await mountAsked(view());
  expect(inView().textContent).toContain("Third?");
  await option("Next").click();
  expect(inView().textContent).toContain("Second?");

  await rerender(view({ inputs: [first, second, third, fourth] }));
  await expect.element(page.getByText("2 of 4")).toBeVisible();
  expect(inView().textContent).toContain("Second?");

  await rerender(view({ inputs: [first, third, fourth] }));
  await expect.element(page.getByText("2 of 3")).toBeVisible();
  expect(inView().textContent).toContain("First?");
});

it("scrolls long questions within the deck", async () => {
  const long = question("long");
  const { view } = asked("message", [
    {
      ...long,
      questions: [
        { ...long.questions[0]!, question: `Which? ${"a long explanation ".repeat(200)}` },
      ],
    },
  ]);
  await mountAsked(view());
  const ask = inView();
  expect(ask.scrollHeight).toBeGreaterThan(ask.clientHeight);
  expect(ask.clientHeight).toBeLessThanOrEqual(window.innerHeight * 0.6);
});
