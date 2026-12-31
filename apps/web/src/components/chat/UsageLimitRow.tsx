// FILE: UsageLimitRow.tsx
// Purpose: A turn that its provider's usage limit stopped, said where it stopped: why, when it can
//          go on, and what the reader can do; and the line it leaves once it went on by itself.
// Layer: Chat timeline
// Exports: UsageLimitRow, UsageLimitResumedRow, UsageLimitPauseCtx

import { ClockIcon } from "lucide-react";
import { createContext, use } from "react";

import {
  TIMELINE_MARK_CLASS_NAME,
  TIMELINE_MARK_STRONG_CLASS_NAME,
  TimelineMarkIcon,
} from "./TimelineMark";
import { TimelineButton } from "./timelineButton";
import { TailLine } from "./turnWait";
import { formatPauseReset, type UsageLimitPause } from "./usageLimitBanner";

export const UsageLimitPauseCtx = createContext<UsageLimitPause | null>(null);

function pauseSentence(pause: UsageLimitPause): string {
  if (pause.phase === "reset") return "Nothing is lost. It can go on where it stopped.";
  if (pause.resetAt === null) return "Nobody said when it resets. Nothing is lost.";
  const at = formatPauseReset(pause.resetAt);
  return pause.resumesAtReset
    ? `It resets at ${at} and goes on by itself then.`
    : `It resets at ${at}. Nothing is lost.`;
}

export function UsageLimitRow() {
  const pause = use(UsageLimitPauseCtx);
  if (pause === null) return null;
  return (
    <div className="px-1 pb-[14px]" data-usage-limit={pause.phase}>
      <div className="timeline-send text-sm leading-relaxed">
        <p role="status" className="text-foreground/88">
          {pause.phase === "reset"
            ? `${pause.provider}’s limit has reset.`
            : `${pause.provider} has reached its limit.`}
        </p>
        <p className="text-[13px] text-muted-foreground">{pauseSentence(pause)}</p>
        {pause.error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {pause.error}
          </p>
        ) : null}
        {pause.actions.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {pause.actions.map((action) => (
              <TimelineButton
                key={action.id}
                primary={action.primary}
                disabled={pause.busy}
                title={action.title}
                onClick={action.run}
              >
                {action.timelineLabel ?? action.label}
              </TimelineButton>
            ))}
          </div>
        ) : null}
      </div>
      <TailLine icon={<ClockIcon />} className="mt-[14px]">
        Paused
      </TailLine>
    </div>
  );
}

export function UsageLimitResumedRow(props: { readonly resetAt: string }) {
  return (
    <div className={TIMELINE_MARK_CLASS_NAME} data-usage-limit-resumed="true">
      <TimelineMarkIcon>
        <ClockIcon />
      </TimelineMarkIcon>
      <span className="min-w-0 truncate">
        <b className={TIMELINE_MARK_STRONG_CLASS_NAME}>Waited for the limit</b> until{" "}
        {formatPauseReset(props.resetAt)}
      </span>
    </div>
  );
}
