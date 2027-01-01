import "../../index.css";

import {
  ApprovalRequestId,
  EventId,
  RuntimeSessionId,
  type ProviderApprovalDecision,
} from "@ryco/contracts";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import type { PendingApproval, PendingUserInput } from "../../session-logic";
import { useSelectOption } from "../chat/usePendingQuestion";
import { giveAnswer, readAnswerTarget } from "./answerTarget";
import { makeDeckModel, TestDeck } from "./composerDeckTestFixtures";
import { askSettles } from "./deckTestQueries";
import type { DeckApprovals } from "./composerDeckContext";
import { QuestionAsk } from "./QuestionAsk";

// What the running turn waits for: an approval, or an answer.

let mounted: Awaited<ReturnType<typeof render>> | null = null;
beforeEach(async () => {
  await page.viewport(1_000, 700);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const button = (name: string) => page.getByRole("button", { name, exact: true });

describe("an approval on the deck", () => {
  const approval = (overrides: Partial<PendingApproval> = {}): PendingApproval => ({
    requestId: ApprovalRequestId.make("approval"),
    requestKind: "command",
    createdAt: "2026-07-20T00:00:00.000Z",
    detail: "git push origin release-0.2",
    ...overrides,
  });
  const respond = vi.fn(async (_id: string, _decision: ProviderApprovalDecision) => {});
  const view = (pending: ReadonlyArray<PendingApproval>, patch: Partial<DeckApprovals> = {}) => (
    <TestDeck
      model={{
        approvals: {
          pending,
          respondingIds: [],
          onRespond: respond,
          canRedirect: () => true,
          ...patch,
        },
      }}
    />
  );
  const mountApproval = async (overrides: Partial<PendingApproval> = {}) => {
    mounted = await render(view([approval(overrides)]));
    await askSettles();
    return mounted;
  };
  beforeEach(() => respond.mockClear());

  it("says what would run, and answers as the request on screen", async () => {
    const approvalIdentity = {
      requestEventId: EventId.make("displayed-callback"),
      runtimeSessionId: RuntimeSessionId.make("runtime-1"),
    };
    const { rerender } = await mountApproval({ approvalIdentity });
    await expect.element(page.getByText("Run this command?")).toBeVisible();
    await expect
      .element(page.getByTestId("pending-approval-detail"))
      .toHaveTextContent("git push origin release-0.2");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "Command approval requested",
    );
    await button("Allow once").click();
    expect(respond).toHaveBeenCalledWith("approval", "accept", approvalIdentity);
    await button("Deny").click();
    expect(respond).toHaveBeenLastCalledWith("approval", "decline", approvalIdentity);

    await rerender(view([approval({ approvalIdentity, responseState: "uncertain" })]));
    await expect.element(button("Allow once")).toBeDisabled();
    await expect
      .element(page.getByText("Delivery outcome is unknown", { exact: false }))
      .toBeVisible();
    await rerender(view([approval({ approvalIdentity, responseState: "retryable" })]));
    await expect.element(button("Allow once")).toBeEnabled();
  });

  it("keeps the decisions that go further in a menu", async () => {
    await mountApproval();
    expect(button("Cancel turn").elements()).toHaveLength(0);
    await button("More approval actions").click();
    await expect.element(page.getByRole("menuitem", { name: "Cancel turn" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Always allow this session" }).click();
    expect(respond).toHaveBeenCalledWith("approval", "acceptForSession", undefined);
  });

  it("names the app that asked, and offers it nothing for the whole session", async () => {
    await mountApproval({
      detail: "mcp__weather__refresh",
      acceptForSessionOffered: false,
      originApp: { server: "weather", tool: "show_weather" },
    });
    await expect
      .element(page.getByTestId("pending-approval-origin"))
      .toHaveTextContent("Requested by the app show_weather (weather)");
    await button("More approval actions").click();
    await expect.element(page.getByRole("menuitem", { name: "Cancel turn" })).toBeVisible();
    expect(
      page.getByRole("menuitem", { name: "Always allow this session" }).elements(),
    ).toHaveLength(0);
  });

  it("says why the provider asked, once the reader wants to know", async () => {
    await mountApproval({ reason: "Pushing needs your OK" });
    const why = button("Why am I being asked?");
    await expect.element(why).toHaveAttribute("aria-expanded", "false");
    await why.click();
    await expect.element(why).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("Pushing needs your OK")).toBeVisible();
  });

  it("is replaced by a message only once the reader chose to do something else", async () => {
    const { rerender } = await mountApproval();
    const { threadKey } = makeDeckModel();
    expect(readAnswerTarget(threadKey)).toBeNull();
    await button("Do something else").click();
    expect(readAnswerTarget(threadKey)).toMatchObject({ kind: "approval" });
    expect(respond).not.toHaveBeenCalled();
    // Settled elsewhere: what is typed next is a message again.
    await rerender(view([]));
    await vi.waitFor(() => expect(readAnswerTarget(threadKey)).toBeNull());
    await rerender(view([approval()], { canRedirect: () => false }));
    await expect.element(button("Allow once")).toBeVisible();
    expect(button("Do something else").elements()).toHaveLength(0);
  });

  it("is not answered by a click that was on its way when it slid in", async () => {
    mounted = await render(
      view([approval(), approval({ requestId: ApprovalRequestId.make("second"), detail: "ls" })]),
    );
    await askSettles();
    await mounted.rerender(
      view([approval({ requestId: ApprovalRequestId.make("second"), detail: "ls" })]),
    );
    document
      .querySelector<HTMLElement>(
        '[data-layer="shown"] [data-testid="approval-card-actions"] button',
      )!
      .click();
    expect(respond).not.toHaveBeenCalled();
    await askSettles();
    await button("Allow once").click();
    expect(respond).toHaveBeenCalledExactlyOnceWith("second", "accept", undefined);
  });

  it("closes over the one it showed, so nothing jumps", async () => {
    const { rerender } = await mountApproval();
    const box = () => document.querySelector(".deck-asks")!.getBoundingClientRect().height;
    const full = box();
    await rerender(view([]));
    expect(document.body.textContent).toContain("git push origin release-0.2");
    expect(box()).toBeGreaterThan(full / 2);
    await expect.poll(() => document.body.textContent).not.toContain("git push");
    await expect.poll(box).toBeLessThan(2);
  });
});

describe("a question on the deck", () => {
  const prompt = (questionIds: ReadonlyArray<string>, multiSelect = false): PendingUserInput =>
    ({
      requestId: ApprovalRequestId.make("request"),
      createdAt: "2026-08-10T10:00:00.000Z",
      questions: questionIds.map((id) => ({
        id,
        header: "Cover",
        question: `Which cover for ${id}?`,
        options: ["Meadow", "Paper"].map((label) => ({ label, description: label })),
        multiSelect,
      })),
    }) as PendingUserInput;

  function Asked(props: {
    readonly prompt: PendingUserInput;
    readonly onDone: (answers: Record<string, string[]>) => void;
  }) {
    const [answers, setAnswers] = useState<Record<string, { selectedOptionLabels: string[] }>>({});
    const [index, setIndex] = useState(0);
    return (
      <TestDeck
        model={{
          question: {
            controls: {
              prompt: props.prompt,
              isResponding: false,
              answers,
              questionIndex: index,
              onToggleOption: (id, label) =>
                setAnswers((current) => ({
                  ...current,
                  [id]: {
                    selectedOptionLabels: props.prompt.questions[0]!.multiSelect
                      ? [...(current[id]?.selectedOptionLabels ?? []), label]
                      : [label],
                  },
                })),
              onAdvance: () => {
                if (index < props.prompt.questions.length - 1) setIndex(index + 1);
                else
                  props.onDone(
                    Object.fromEntries(
                      Object.entries(answers).map(([id, answer]) => [
                        id,
                        answer.selectedOptionLabels,
                      ]),
                    ),
                  );
              },
            },
            onAnswer: () => {},
            onPrevious: () => setIndex(index - 1),
          },
        }}
      />
    );
  }

  it("moves on by itself once an option is pressed or its number typed", async () => {
    const onDone = vi.fn();
    mounted = await render(<Asked prompt={prompt(["the page", "the post"])} onDone={onDone} />);
    await askSettles();
    await expect.element(page.getByText("Which cover for the page?")).toBeVisible();
    await expect.element(page.getByText("1 of 2")).toBeVisible();
    await button("Paper").click();
    await expect.element(page.getByText("Which cover for the post?")).toBeVisible();
    await expect.element(page.getByText("2 of 2")).toBeVisible();
    await button("Back").click();
    await expect.element(page.getByText("Which cover for the page?")).toBeVisible();
    await expect.element(button("Paper")).toHaveAttribute("aria-pressed", "true");
    await button("Paper").click();
    await expect.element(page.getByText("Which cover for the post?")).toBeVisible();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await vi.waitFor(() =>
      expect(onDone).toHaveBeenCalledExactlyOnceWith({
        "the page": ["Paper"],
        "the post": ["Meadow"],
      }),
    );
  });

  it("does not take what was meant for the question, or the request, before it", async () => {
    const { threadKey } = makeDeckModel();
    mounted = await render(<Asked prompt={prompt(["the page", "the post"])} onDone={() => {}} />);
    await askSettles();
    await button("Something else").click();
    const page1 = readAnswerTarget(threadKey)!;
    expect(page1.question).toBe("Which cover for the page?");
    await button("Paper").click();
    await expect.element(page.getByText("Which cover for the post?")).toBeVisible();
    await expect.element(button("Something else")).toHaveAttribute("aria-pressed", "false");
    expect(readAnswerTarget(threadKey)).toBeNull();
    expect(giveAnswer(page1, "A photo")).toBe("gone");
    await mounted.unmount();

    // A chat this one started keeps its place on the deck from one request to the next.
    const onAnswer = vi.fn();
    const child = (requestId: string) => (
      <QuestionAsk
        place={{ askId: "child:thread", threadKey, inView: true, onFocusMessage: () => {} }}
        controls={{
          prompt: { ...prompt(["the page"]), requestId: ApprovalRequestId.make(requestId) },
          isResponding: false,
          answers: {},
          questionIndex: 0,
          onToggleOption: () => {},
          onAdvance: () => {},
        }}
        onAnswer={onAnswer}
        icon={null}
        who="Another chat"
        state="is waiting"
      />
    );
    mounted = await render(child("first"));
    await button("Something else").click();
    const first = readAnswerTarget(threadKey)!;
    await mounted.rerender(child("second"));
    await vi.waitFor(() => expect(readAnswerTarget(threadKey)).toBeNull());
    expect(giveAnswer(first, "A photo")).toBe("gone");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("waits for a word when more than one may be chosen", async () => {
    const onDone = vi.fn();
    mounted = await render(<Asked prompt={prompt(["the page"], true)} onDone={onDone} />);
    await askSettles();
    await expect.element(button("Send answer")).toBeDisabled();
    await button("Meadow").click();
    await button("Paper").click();
    await askSettles();
    expect(onDone).not.toHaveBeenCalled();
    await button("Send answer").click();
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ "the page": ["Meadow", "Paper"] });
  });

  it("moves on once however many ways its option was chosen, and ignores a choice held too long", async () => {
    type Choose = ReturnType<typeof useSelectOption>;
    const onToggleOption = vi.fn();
    const onAdvance = vi.fn();
    const asked = prompt(["one", "two", "three"]);
    let choose: { deck: Choose; image: Choose } | null = null;
    // The deck and the timeline's images each choose on their own.
    function TwoWays(props: { questionIndex: number; asked: PendingUserInput }) {
      const controls = {
        prompt: props.asked,
        isResponding: false,
        answers: {},
        questionIndex: props.questionIndex,
        onToggleOption,
        onAdvance: () => {
          onAdvance();
          void mounted?.rerender(
            <TwoWays asked={props.asked} questionIndex={props.questionIndex + 1} />,
          );
        },
      };
      const ways = { deck: useSelectOption(controls), image: useSelectOption(controls) };
      useEffect(() => {
        choose = ways;
      });
      return null;
    }
    mounted = await render(<TwoWays asked={asked} questionIndex={0} />);
    const held = choose!;
    held.deck(asked.questions[0]!, "Paper");
    held.image(asked.questions[0]!, "Meadow");
    expect(onToggleOption).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onAdvance).toHaveBeenCalledTimes(1);

    // Another request took its place while an image of the first stayed open.
    const next = { ...asked, requestId: ApprovalRequestId.make("next-request") };
    await mounted.rerender(<TwoWays asked={next} questionIndex={0} />);
    held.image(asked.questions[0]!, "Meadow");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(onToggleOption).toHaveBeenCalledTimes(2);
    expect(onAdvance).toHaveBeenCalledTimes(1);
  });
});
