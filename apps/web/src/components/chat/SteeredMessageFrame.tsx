// FILE: SteeredMessageFrame.tsx
// Purpose: Lays a user message out in its timeline row. A steered message sits in the turn it
//          joined, over a note of when the agent has it.
// Layer: Chat timeline
// Exports: UserMessageFrame, SteeredMessageNote, EnteringUserMessageIdsCtx,
//          useEnteringUserMessageIds

import { CheckIcon, CornerDownRightIcon, XIcon } from "lucide-react";
import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  formatTurnDuration,
  type MessagesTimelineRow,
  type SteeredMessageJoin,
} from "./MessagesTimeline.logic";
import { takeSendFlight } from "./sendFlight";

/**
 * A little longer than the entrances in index.css (`steer-enter`, `timeline-send`), and no more:
 * the list puts its rows in reading order shortly after, and an element that moves in the
 * document plays its animation again.
 */
const ENTRANCE_MS = 380;

const NONE_ENTERING: ReadonlySet<string> = new Set();

/** User messages that arrived while the timeline was open and still play their entrance. */
export const EnteringUserMessageIdsCtx = createContext<ReadonlySet<string>>(NONE_ENTERING);

/**
 * The user messages that were just sent, or just joined a working turn. A message the timeline
 * opened with never enters, nor does loaded history: only one that arrives after everything
 * shown so far does, once, for the length of the entrance (the list remounts a row scrolled
 * away and back, which must not replay it).
 */
export function useEnteringUserMessageIds(
  rows: ReadonlyArray<MessagesTimelineRow>,
  live: boolean,
): ReadonlySet<string> {
  const seenRef = useRef(new Set<string>());
  const armedRef = useRef(false);
  const timeoutsRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [entering, setEntering] = useState<ReadonlySet<string>>(NONE_ENTERING);

  // Before the new row paints, so it is never seen in place and then sent off to rise in.
  useLayoutEffect(() => {
    const seen = seenRef.current;
    const arrived: string[] = [];
    let isNewest = true;
    for (const row of rows.toReversed()) {
      if (row.kind !== "message") continue;
      if (seen.has(row.id)) {
        isNewest = false;
        continue;
      }
      seen.add(row.id);
      if (row.message.role !== "user" || !armedRef.current) continue;
      if (row.steer ? row.steer.state === "waiting" : isNewest) arrived.push(row.id);
    }
    if (live) armedRef.current = true;
    if (arrived.length === 0) return;
    setEntering((current) => new Set([...current, ...arrived]));
    // Each entrance ends on its own clock, whatever rows arrive meanwhile.
    const timeouts = timeoutsRef.current;
    const timeout = setTimeout(() => {
      timeouts.delete(timeout);
      setEntering((current) => {
        const next = new Set(current);
        for (const id of arrived) next.delete(id);
        return next.size === 0 ? NONE_ENTERING : next;
      });
    }, ENTRANCE_MS);
    timeouts.add(timeout);
  }, [live, rows]);

  useEffect(() => {
    const timeouts = timeoutsRef.current;
    return () => {
      for (const timeout of timeouts) clearTimeout(timeout);
      timeouts.clear();
    };
  }, []);

  return entering;
}

/** Lays a user message out in its row: at the right, a steered one (`join`) over its note. */
export function UserMessageFrame(props: {
  join: SteeredMessageJoin | undefined;
  entering: boolean;
  children: ReactNode;
}) {
  const { join, entering } = props;
  const frame = useRef<HTMLDivElement>(null);
  const breakOff = useRef<(() => void) | undefined>(undefined);
  // Before it paints in place: one that was just typed comes from the prompt.
  useLayoutEffect(() => {
    if (!entering) return;
    const bubble = frame.current?.querySelector<HTMLElement>("[data-user-message-bubble]");
    if (bubble) breakOff.current = takeSendFlight(bubble);
  }, [entering]);
  useLayoutEffect(() => () => breakOff.current?.(), []);
  if (join === undefined) {
    return (
      <div ref={frame} className="flex justify-end">
        {props.children}
      </div>
    );
  }
  return (
    <div ref={frame} className={cn(entering && "steer-enter")} data-steered-message={join.state}>
      <div className="flex justify-end">{props.children}</div>
    </div>
  );
}

/** Under a steered message: when the agent reads it, and then when it did. */
export function SteeredMessageNote(props: { readonly join: SteeredMessageJoin }) {
  const { join } = props;
  // The note a message was first shown with stands still; the next one takes its place.
  const [first] = useState(join.state);
  const Icon =
    join.state === "waiting" ? CornerDownRightIcon : join.state === "joined" ? CheckIcon : XIcon;
  return (
    <p
      role={join.state === "waiting" ? "status" : undefined}
      className="text-muted-foreground/85 text-xs leading-[18px]"
      data-steer-note={join.state}
    >
      <span
        key={join.state}
        className={cn("flex items-center gap-[5px]", first !== join.state && "timeline-swap")}
      >
        <Icon aria-hidden className="size-3 shrink-0" />
        {join.state === "waiting"
          ? "Joins at the next step"
          : join.state === "stopped"
            ? "Stopped before it joined"
            : join.afterMs === null
              ? "Joined"
              : `Joined at ${formatTurnDuration(join.afterMs)}`}
      </span>
    </p>
  );
}
