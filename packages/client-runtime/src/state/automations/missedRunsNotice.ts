/**
 * The words of the missed-runs notice: what a device's scheduler caught up
 * on after its server was not running. Pure; times use the dialog's
 * vocabulary (`when`), counts its `plural`.
 */
import type { MissedAutomationRun } from "../agentControl/index.ts";
import { when } from "@ryco/shared/automationSchedule";

import { plural } from "./words.ts";

export interface MissedRunsNoticeView {
  readonly title: string;
  readonly description: string;
  /** One waiting run can be approved from the notice; anything else is reviewed in the dialog. */
  readonly canRunNow: boolean;
}

/** How the notice says things; the English ones by default. */
export interface MissedRunsWords {
  /** Whose server was not running, when it has no name of its own here. */
  readonly thisDevice: string;
  readonly when: (at: string, nowMs: number) => string;
  /** "A" · "A and B" · "A, B and C" · "A, B and 2 more" */
  readonly titles: (shown: readonly string[], rest: number) => string;
  readonly oneTitle: (title: string) => string;
  readonly due: (input: {
    readonly when: string;
    readonly later: number;
    readonly device: string;
  }) => string;
  readonly runItNow: string;
  readonly expired: string;
  readonly severalTitle: (count: number) => string;
  readonly several: (input: { readonly device: string; readonly titles: string }) => string;
  readonly waiting: (count: number) => string;
}

export const ENGLISH_MISSED_RUNS_WORDS: MissedRunsWords = {
  thisDevice: "Ryco",
  when,
  titles: (shown, rest) => {
    const parts = rest > 0 ? [...shown, `${rest} more`] : shown;
    return parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  },
  oneTitle: (title) => `Missed run · ${title}`,
  due: ({ when: due, later, device }) =>
    `Due ${due}${
      later ? ` (and ${plural(later, "later time")}, folded into one run)` : ""
    } while ${device} was offline.`,
  runItNow: "Run it now?",
  expired: "Its catch-up run wasn't approved within 15 min.",
  severalTitle: (count) => `${count} automations missed their runs`,
  several: ({ device, titles }) => `${device} was offline when ${titles} came due.`,
  waiting: (count) => `${plural(count, "catch-up run")} waiting for approval.`,
};

export function missedRunsNoticeView(
  runs: readonly MissedAutomationRun[],
  input: {
    /** The device's name when it is not this app's own server. */
    readonly deviceLabel: string | null;
    readonly nowMs: number;
    readonly words?: MissedRunsWords;
  },
): MissedRunsNoticeView {
  const words = input.words ?? ENGLISH_MISSED_RUNS_WORDS;
  const device = input.deviceLabel ?? words.thisDevice;
  const [only] = runs;
  if (runs.length === 1 && only) {
    const isWaiting = only.state === "waiting";
    const due = words.due({
      when: words.when(only.scheduledFor, input.nowMs),
      later: only.laterOccurrences,
      device,
    });
    return {
      title: words.oneTitle(only.title),
      description: `${due} ${isWaiting ? words.runItNow : words.expired}`,
      canRunNow: isWaiting,
    };
  }
  const waiting = runs.filter((run) => run.state === "waiting").length;
  const titles = runs.map((run) => run.title);
  const shown = titles.length > 3 ? titles.slice(0, 2) : titles;
  return {
    title: words.severalTitle(runs.length),
    description: [
      words.several({ device, titles: words.titles(shown, titles.length - shown.length) }),
      ...(waiting ? [words.waiting(waiting)] : []),
    ].join(" "),
    canRunNow: false,
  };
}
