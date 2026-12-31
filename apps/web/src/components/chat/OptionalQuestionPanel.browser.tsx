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
import { expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import type { OptionalQuestionUploads } from "./OptionalQuestionForm";
import { OptionalQuestionPanel } from "./OptionalQuestionPanel";

function question(id: string, text = "Who is this for?"): PendingUserInput {
  return {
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
  };
}

const input = question("test");

/** The thread's session on each route: the question's turn runs, none does, or a later one. */
const SESSIONS = {
  steer: { orchestrationStatus: "running", activeTurnId: TurnId.make("turn-1") },
  message: { orchestrationStatus: "ready", activeTurnId: undefined },
  wait: { orchestrationStatus: "running", activeTurnId: TurnId.make("turn-2") },
} as const satisfies Record<OptionalAnswerRoute, unknown>;

let threadCount = 0;
/** Each test asks in its own thread: drafts outlive panels, by design. */
function panelProps(route: OptionalAnswerRoute = "steer", inputs = [input]) {
  threadCount += 1;
  return {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make(`thread-${threadCount}`),
    inputs,
    session: SESSIONS[route],
    disabled: false,
    onRespond: vi.fn(async () => {}),
    onSendAsMessage: vi.fn(async () => {}),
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

const toggle = (view: Awaited<ReturnType<typeof render>>) =>
  view.getByRole("button", { name: /optional questions?/iu });
const dismiss = (view: Awaited<ReturnType<typeof render>>) =>
  view.getByRole("button", { name: "Dismiss", exact: true });
const shownQuestion = (view: Awaited<ReturnType<typeof render>>, text: string) =>
  view.getByRole("textbox", { name: `Custom answer: ${text}` });

it("keeps the composer available, preserves drafts on collapse, and requires explicit submission", async () => {
  const props = panelProps();
  const view = await render(
    <>
      <input aria-label="Composer" />
      <OptionalQuestionPanel {...props} />
    </>,
  );
  // Closed, the panel already says what is asked.
  await expect.element(toggle(view)).toMatchTextContent("Who is this for?");
  await toggle(view).click();
  await expect.element(toggle(view)).toMatchTextContent("Agent continues working");
  await expect.element(view.getByRole("button", { name: "Send answer" })).toBeDisabled();
  await view.getByRole("button", { name: "Engineers" }).click();
  expect(props.onRespond).not.toHaveBeenCalled();
  await toggle(view).click();
  await view.getByRole("textbox", { name: "Composer", exact: true }).fill("Independent work");
  await toggle(view).click();
  await expect
    .element(view.getByRole("button", { name: "Engineers" }))
    .toHaveAttribute("aria-pressed", "true");
  await view.getByRole("button", { name: "Send answer" }).click();
  expect(props.onRespond).toHaveBeenCalledExactlyOnceWith(
    input.requestId,
    { "0": "Engineers" },
    input.userInputIdentity,
  );
  // While its turn runs, an answer steers it: no message is sent, and no file can go along.
  expect(props.onSendAsMessage).not.toHaveBeenCalled();
  await expect.element(view.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  await view.unmount();
});

it("keeps a draft when the panel goes away and comes back, as on a thread switch or reconnect", async () => {
  const props = panelProps();
  const first = await render(<OptionalQuestionPanel {...props} />);
  await toggle(first).click();
  await first.getByRole("textbox").fill("Designers and writers");
  await first.unmount();

  const second = await render(<OptionalQuestionPanel {...props} />);
  await toggle(second).click();
  await expect.element(second.getByRole("textbox")).toHaveValue("Designers and writers");
  await second.unmount();
});

it("supports written answers and dismissal without opening it, and locks a disconnected panel", async () => {
  const props = panelProps();
  const view = await render(<OptionalQuestionPanel {...props} />);
  await dismiss(view).click();
  expect(props.onRespond).toHaveBeenLastCalledWith(input.requestId, {}, input.userInputIdentity);
  await toggle(view).click();
  await view.getByRole("textbox").fill("Designers");
  await view.getByRole("button", { name: "Send answer" }).click();
  expect(props.onRespond).toHaveBeenLastCalledWith(
    input.requestId,
    { "0": "Designers" },
    input.userInputIdentity,
  );
  const reason = "Available when Studio Mac is connected";
  await view.rerender(<OptionalQuestionPanel {...props} disabled disabledReason={reason} />);
  await expect.element(view.getByText(reason)).toBeVisible();
  await expect.element(dismiss(view)).toBeDisabled();
  await expect.element(view.getByRole("textbox")).toBeDisabled();
  await view.rerender(<OptionalQuestionPanel {...props} />);
  await expect.element(view.getByText(reason)).not.toBeInTheDocument();
  await view.unmount();
});

it("answers after the turn ended as a new message, with files, once their uploads are ready", async () => {
  const props = panelProps("message");
  const { uploads, finishAll } = fakeUploads();
  const view = await render(<OptionalQuestionPanel {...props} uploads={uploads} />);
  await toggle(view).click();
  await expect.element(toggle(view)).toMatchTextContent("Turn ended");
  await expect
    .element(view.getByText("Your answer is sent as a new message", { exact: false }))
    .toBeVisible();
  await view.getByRole("button", { name: "Engineers" }).click();
  attachFile(new File(["mockup"], "mockup.png", { type: "image/png" }));
  await expect.element(view.getByText("mockup.png", { exact: true })).toBeVisible();
  // Submit waits for the upload, which the composer's queue prepares.
  await expect.element(view.getByRole("button", { name: "Send answer" })).toBeDisabled();
  await expect.element(view.getByText("Uploading 'mockup.png'…")).toBeVisible();
  finishAll();
  await expect.element(view.getByRole("button", { name: "Send answer" })).toBeEnabled();
  await view.getByRole("button", { name: "Send answer" }).click();
  await vi.waitFor(() => expect(props.onSendAsMessage).toHaveBeenCalledTimes(1));
  const [, answers, attachments] = props.onSendAsMessage.mock.calls[0] as unknown as [
    unknown,
    Record<string, unknown>,
    ReadonlyArray<Record<string, unknown>>,
  ];
  expect(answers).toEqual({ "0": "Engineers" });
  expect(attachments).toEqual([
    expect.objectContaining({
      type: "file",
      name: "mockup.png",
      mimeType: "image/png",
      uploadToken: expect.stringMatching(/^token-/),
    }),
  ]);
  expect(props.onRespond).not.toHaveBeenCalled();
  // Sent: the draft and its upload are gone.
  expect(uploads.release).toHaveBeenCalledTimes(1);
  await expect
    .element(view.getByRole("button", { name: "Engineers" }))
    .toHaveAttribute("aria-pressed", "false");
  await view.unmount();
});

it("keeps the draft when the node refuses a late answer or the dismissal", async () => {
  const props = panelProps("message");
  props.onSendAsMessage.mockRejectedValueOnce(new Error("already answered"));
  props.onRespond.mockRejectedValueOnce(new Error("offline"));
  const view = await render(<OptionalQuestionPanel {...props} />);
  await toggle(view).click();
  await view.getByRole("textbox").fill("Designers");
  await view.getByRole("button", { name: "Send answer" }).click();
  await expect.element(view.getByRole("alert")).toMatchTextContent("Could not submit the answer");
  await dismiss(view).click();
  await expect
    .element(view.getByText("Could not dismiss the question", { exact: false }))
    .toBeVisible();
  await expect.element(view.getByRole("textbox")).toHaveValue("Designers");
  await view.unmount();
});

it("waits while another turn runs, and can still be dismissed", async () => {
  const props = panelProps("wait");
  const view = await render(<OptionalQuestionPanel {...props} />);
  await toggle(view).click();
  await expect.element(view.getByText("You can answer once the current turn ends.")).toBeVisible();
  await view.getByRole("textbox").fill("Designers");
  await expect.element(view.getByRole("button", { name: "Send answer" })).toBeDisabled();
  await dismiss(view).click();
  expect(props.onRespond).toHaveBeenCalledExactlyOnceWith(
    input.requestId,
    {},
    input.userInputIdentity,
  );
  expect(props.onSendAsMessage).not.toHaveBeenCalled();
  await view.unmount();
});

it("dismisses a question whose answer was never confirmed, but not one still on its way", async () => {
  const props = panelProps("wait", [{ ...input, responseState: "uncertain" }]);
  const view = await render(<OptionalQuestionPanel {...props} />);
  await toggle(view).click();
  await expect.element(view.getByText("Delivery is unconfirmed", { exact: false })).toBeVisible();
  await expect.element(view.getByRole("textbox")).toBeDisabled();
  await dismiss(view).click();
  expect(props.onRespond).toHaveBeenCalledTimes(1);
  await view.rerender(
    <OptionalQuestionPanel {...props} inputs={[{ ...input, responseState: "submitting" }]} />,
  );
  await expect.element(dismiss(view)).toBeDisabled();
  await view.unmount();
});

it("takes one line however many questions wait, and dismisses them all at once", async () => {
  const inputs = Array.from({ length: 9 }, (_, index) =>
    question(`${index}`, `Question ${index}?`),
  );
  const props = panelProps("wait", inputs);
  props.onRespond.mockRejectedValueOnce(new Error("offline"));
  const view = await render(<OptionalQuestionPanel {...props} />);
  const panel = view.getByTestId("optional-question-panel");
  await expect.element(toggle(view)).toMatchTextContent("9 optional questions");
  // The newest is the one it previews.
  await expect.element(toggle(view)).toMatchTextContent("Question 8?");
  expect(panel.element().getBoundingClientRect().height).toBeLessThan(48);

  await view.getByRole("button", { name: "Dismiss all" }).click();
  expect(props.onRespond).toHaveBeenCalledTimes(9);
  for (const entry of inputs)
    expect(props.onRespond).toHaveBeenCalledWith(entry.requestId, {}, entry.userInputIdentity);
  await expect
    .element(view.getByRole("alert"))
    .toMatchTextContent("Could not dismiss the question");
  await view.unmount();
});

it("shows one question at a time and keeps it in view as others come and go", async () => {
  const [first, second, third, fourth] = ["First?", "Second?", "Third?", "Fourth?"].map((text) =>
    question(text, text),
  ) as [PendingUserInput, PendingUserInput, PendingUserInput, PendingUserInput];
  const props = panelProps("message", [first, second, third]);
  const view = await render(<OptionalQuestionPanel {...props} />);
  await toggle(view).click();
  await expect.element(shownQuestion(view, "Third?")).toBeVisible();
  await expect.element(view.getByText("1 of 3")).toBeVisible();
  await expect.element(view.getByRole("button", { name: "Previous question" })).toBeDisabled();
  await view.getByRole("button", { name: "Next question" }).click();
  await shownQuestion(view, "Second?").fill("Half an answer");

  // A newer question arrives while the user is typing: the panel stays where it is.
  await view.rerender(<OptionalQuestionPanel {...props} inputs={[first, second, third, fourth]} />);
  await expect.element(view.getByText("3 of 4")).toBeVisible();
  await expect.element(shownQuestion(view, "Second?")).toHaveValue("Half an answer");

  // Dismissed on its own, its neighbour takes its place.
  await dismiss(view).click();
  expect(props.onRespond).toHaveBeenCalledExactlyOnceWith(
    second.requestId,
    {},
    second.userInputIdentity,
  );
  await view.rerender(<OptionalQuestionPanel {...props} inputs={[first, third, fourth]} />);
  await expect.element(shownQuestion(view, "First?")).toBeVisible();
  await expect.element(view.getByText("3 of 3")).toBeVisible();
  await expect.element(view.getByRole("button", { name: "Next question" })).toBeDisabled();
  await view.unmount();
});

it("scrolls long questions within the panel, with Send always in view", async () => {
  const long = question("long");
  const props = panelProps("message", [
    {
      ...long,
      questions: Array.from({ length: 12 }, (_, index) => ({
        ...long.questions[0]!,
        id: String(index),
        question: `Question ${index}: ${"a long explanation ".repeat(20)}`,
      })),
    },
  ]);
  const view = await render(<OptionalQuestionPanel {...props} />);
  await toggle(view).click();
  const body = view.getByTestId("optional-question-body");
  await vi.waitFor(() => {
    const { scrollHeight, clientHeight } = body.element();
    expect(clientHeight).toBeGreaterThan(0);
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    expect(clientHeight).toBeLessThanOrEqual(window.innerHeight * 0.34 + 1);
  });
  await expect.element(view.getByRole("button", { name: "Send answer" })).toBeVisible();
  await view.unmount();
});
