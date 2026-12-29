// What is wrong with a form, in the person's language and in the order of its fields. The shared
// rules decide that something is; their own sentences are English.
import {
  scheduleDraftMessages,
  type ScheduleDraft,
  type ScheduleDraftMessage,
} from "@ryco/client-runtime/state/agentControl";
import { modelMissing } from "@ryco/client-runtime/state/automations/editor";
import { AUTOMATION_LIMITS, type ScheduleErrors } from "@ryco/shared/automationSchedule";

import type { AutomationWords } from "./words.ts";

export interface DraftProblem {
  readonly field: "title" | "prompt" | "interval" | "start" | "end" | "model";
  readonly text: string;
  readonly fix: ScheduleDraftMessage["fix"];
}

const ORDER = ["title", "prompt", "interval", "start", "end", "model"] as const;

export function draftProblems(
  draft: ScheduleDraft,
  errors: ScheduleErrors,
  options: {
    readonly nowMs: number;
    /** Save was tapped: what is still empty counts now. */
    readonly attempted: boolean;
    readonly titleTouched: boolean;
    readonly modelLabel: string;
  },
  { t, own, time }: AutomationWords,
): DraftProblem[] {
  const count = (value: number) => value.toLocaleString(t.locale);
  const found: DraftProblem[] = [];
  const say = (field: DraftProblem["field"], text: string) =>
    found.push({ field, text, fix: null });

  if (errors.title && (options.attempted || options.titleTouched))
    say(
      "title",
      draft.title.trim() === ""
        ? own("problem.title")
        : own("problem.titleLong", { max: AUTOMATION_LIMITS.titleMax }),
    );
  if (errors.prompt) {
    const length = draft.prompt.trim().length;
    if (length > 0)
      say(
        "prompt",
        own("problem.promptLong", {
          length: count(length),
          max: count(AUTOMATION_LIMITS.promptMax),
        }),
      );
    else if (options.attempted) say("prompt", own("problem.prompt"));
  }
  // The shared words know an interval that is too short only, and would turn the days into one.
  if (errors.interval && draft.kind === "calendar") say("interval", own("problem.noRun"));
  if (errors.model && (options.attempted || !modelMissing(draft.modelSelection)))
    say(
      "model",
      modelMissing(draft.modelSelection)
        ? own("problem.model")
        : own("problem.modelGone", { model: options.modelLabel }),
    );
  for (const { key, text, fix } of scheduleDraftMessages(draft, errors, options, t, time)) {
    if (key === "title" || (key === "interval" && draft.kind === "calendar")) continue;
    found.push({ field: key, text, fix });
  }
  return found.toSorted((a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field));
}
