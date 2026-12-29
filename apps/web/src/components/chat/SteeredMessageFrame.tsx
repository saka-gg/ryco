// FILE: SteeredMessageFrame.tsx
// Purpose: Lays a user message out in its timeline row. A steered message is tied into the
//          turn it joined: the turn's rail runs through the row, a node marks where the
//          message came in, and a line says the agent is picking it up until the turn shows
//          its next output.
// Layer: Chat timeline
// Exports: UserMessageFrame, EnteringSteerIdsCtx, useEnteringSteerIds

import { createContext, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import type { MessagesTimelineRow, SteeredMessageJoin } from "./MessagesTimeline.logic";

/** Keep in sync with the `steer-enter` animations in index.css. */
const STEER_ENTER_MS = 700;

/** Where the join node sits: level with the bubble's first line. */
const JOIN_NODE_CENTER_PX = 19;

const NO_ENTERING_STEERS: ReadonlySet<string> = new Set();

/** Steered messages that arrived while the timeline was open and still play their entrance. */
export const EnteringSteerIdsCtx = createContext<ReadonlySet<string>>(NO_ENTERING_STEERS);

/**
 * The steered messages that just joined a working turn. A message the timeline opened with
 * never enters: only one that arrives while its turn works does, once, for the length of the
 * entrance (the list remounts a row scrolled away and back, which must not replay it).
 */
export function useEnteringSteerIds(rows: ReadonlyArray<MessagesTimelineRow>): ReadonlySet<string> {
  const seenRef = useRef<Set<string> | null>(null);
  const timeoutsRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [entering, setEntering] = useState<ReadonlySet<string>>(NO_ENTERING_STEERS);

  useEffect(() => {
    const firstRows = seenRef.current === null;
    const seen = seenRef.current ?? new Set<string>();
    seenRef.current = seen;
    const arrived: string[] = [];
    for (const row of rows) {
      if (row.kind !== "message" || row.steer === undefined || seen.has(row.id)) continue;
      seen.add(row.id);
      if (!firstRows && row.steer.pickingUp) arrived.push(row.id);
    }
    if (arrived.length === 0) return;
    setEntering((current) => new Set([...current, ...arrived]));
    // Each entrance ends on its own clock, whatever rows arrive meanwhile.
    const timeouts = timeoutsRef.current;
    const timeout = setTimeout(() => {
      timeouts.delete(timeout);
      setEntering((current) => {
        const next = new Set(current);
        for (const id of arrived) next.delete(id);
        return next.size === 0 ? NO_ENTERING_STEERS : next;
      });
    }, STEER_ENTER_MS);
    timeouts.add(timeout);
  }, [rows]);

  useEffect(() => {
    const timeouts = timeoutsRef.current;
    return () => {
      for (const timeout of timeouts) clearTimeout(timeout);
      timeouts.clear();
    };
  }, []);

  return entering;
}

/**
 * Lays a user message out in its row: at the right, and for a steered one (`join`) on the rail
 * of the turn it joined.
 */
export function UserMessageFrame(props: {
  join: SteeredMessageJoin | undefined;
  entering: boolean;
  children: ReactNode;
}) {
  const { join, entering } = props;
  if (join === undefined) return <div className="flex justify-end">{props.children}</div>;
  return (
    <div
      className={cn("relative", entering && "steer-enter")}
      data-steered-message="true"
      data-steer-picking-up={join.pickingUp ? "true" : "false"}
    >
      <SteerRail join={join} />
      <div className="flex items-start justify-end">
        {/* Runs from the rail to the bubble: the message comes into the turn here. */}
        <span
          aria-hidden
          className="steer-connector ml-[15px] mr-2 h-px min-w-6 flex-1 bg-linear-to-r from-muted-foreground/35 to-muted-foreground/8"
          style={{ marginTop: JOIN_NODE_CENTER_PX }}
        />
        {props.children}
      </div>
      <DisclosureRegion open={join.pickingUp}>
        <SteeredMessagePickup />
      </DisclosureRegion>
    </div>
  );
}

function SteerRail(props: { join: SteeredMessageJoin }) {
  const { railAbove, railBelow } = props.join;
  return (
    <>
      {railAbove || railBelow ? (
        <span
          aria-hidden
          // Reaches through the row's bottom padding to the step below.
          className="pointer-events-none absolute left-[7px] w-px bg-muted-foreground/22"
          style={{
            top: railAbove ? 0 : JOIN_NODE_CENTER_PX,
            bottom: railBelow ? "-1rem" : `calc(100% - ${JOIN_NODE_CENTER_PX}px)`,
          }}
        />
      ) : null}
      <span
        aria-hidden
        data-steer-node="true"
        className="steer-node pointer-events-none absolute left-[3.5px] size-2 rounded-full bg-background shadow-[inset_0_0_0_1.5px_color-mix(in_oklab,var(--color-muted-foreground)_70%,transparent)]"
        style={{ top: JOIN_NODE_CENTER_PX - 4 }}
      />
    </>
  );
}

/** The wait between a steer and the turn's next output: nothing else says the agent has it. */
function SteeredMessagePickup() {
  return (
    <div
      className="steer-pickup relative flex h-7 items-center pl-[26px] text-[13px] text-muted-foreground/70"
      role="status"
    >
      <span
        aria-hidden
        className="steer-pickup-dot absolute left-[5px] size-[5px] rounded-full bg-muted-foreground/70"
      />
      <span className="shimmer thinking-status-shimmer">Picking this up at the next step</span>
    </div>
  );
}
