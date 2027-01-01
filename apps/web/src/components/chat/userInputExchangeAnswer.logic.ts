import type { UserInputExchangeTimelineEntry } from "@ryco/client-runtime/state/session";

type ExchangeQuestion = UserInputExchangeTimelineEntry["questions"][number];

/** The options an answer chose; what it says instead when it is none of them. */
export function readExchangeAnswer(question: Pick<ExchangeQuestion, "options" | "answer">): {
  readonly chosen: ReadonlyArray<string>;
  readonly custom: string | null;
} {
  const { answer, options } = question;
  if (answer === null) return { chosen: [], custom: null };
  if (options.includes(answer)) return { chosen: [answer], custom: null };
  const several = answer.split(", ");
  return several.every((part) => options.includes(part))
    ? { chosen: several, custom: null }
    : { chosen: [], custom: answer };
}
