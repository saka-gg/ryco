// FILE: QuestionBlock.tsx
// Purpose: An agent's answered question in the timeline: its words over the options as pills.
// Layer: Chat timeline
// Exports: QuestionText, QuestionPill

import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function QuestionText(props: { readonly children: string; readonly title?: string }) {
  return (
    <p
      className="max-w-[72ch] whitespace-pre-wrap wrap-anywhere text-[0.90625rem] leading-[1.62] text-foreground/88 phone:text-sm phone:leading-relaxed"
      title={props.title}
    >
      {props.children}
    </p>
  );
}

const PILL_CLASS_NAME =
  "inline-flex min-h-8 max-w-full shrink-0 items-center gap-[7px] rounded-2xl px-[13px] py-1 text-left text-[13px] leading-[18px] text-foreground/88 phone:text-foreground ring-1 ring-inset ring-foreground/18";

export function QuestionPill(props: { readonly children: ReactNode; readonly chosen: boolean }) {
  const { chosen } = props;
  return (
    <span
      className={cn(PILL_CLASS_NAME, chosen ? "bg-foreground/9 ring-transparent" : "opacity-40")}
      data-question-option={chosen ? "chosen" : "passed"}
    >
      {chosen ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="min-w-0 wrap-anywhere">{props.children}</span>
    </span>
  );
}
