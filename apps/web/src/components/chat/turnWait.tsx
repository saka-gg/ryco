// FILE: turnWait.tsx
// Purpose: The turn's last line while it waits for the reader (an approval, an answer) or for
//          something that shows elsewhere (its agents, images on their way).
// Layer: Chat timeline
// Exports: TurnWaitCtx, TimelineAgentPanelCtx, TurnWaitLine, TurnTail, TailLine

import { ImageIcon, ShieldCheckIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { emptyAgentPanelModel, type AgentPanelModel } from "../../threadWorkspaceViewModel";
import { summarizeAgentSpawn } from "./agentSpawnRow.logic";
import type { ChapterTail } from "./MessagesTimeline.logic";

/** What the running turn waits for the reader to do. */
export type TurnWait = "approval" | "question";

export const TurnWaitCtx = createContext<TurnWait | null>(null);

// The agent fold changes with every activity of a thread with subagents; only spawn rows and the
// line that waits for them read it, so it has its own context instead of re-rendering every row.
export const TimelineAgentPanelCtx = createContext<AgentPanelModel>(emptyAgentPanelModel());

export function TailLine(props: {
  readonly icon?: ReactNode;
  /** Something works: the line shimmers. A line that waits for the reader stays still. */
  readonly working?: boolean;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex w-fit max-w-full items-center gap-1.5 py-0.5 text-[13px] leading-5 text-foreground/46",
        props.working && "timeline-shimmer",
        props.className,
      )}
      data-turn-tail={props.working ? "working" : "waiting"}
    >
      {props.icon ? (
        <span aria-hidden className="grid size-4 shrink-0 place-items-center [&_svg]:size-3.5">
          {props.icon}
        </span>
      ) : null}
      <span className="min-w-0 truncate tabular-nums">{props.children}</span>
    </div>
  );
}

export function TurnWaitLine(props: {
  readonly wait: TurnWait;
  readonly className?: string | undefined;
}) {
  return props.wait === "approval" ? (
    <TailLine icon={<ShieldCheckIcon />} className={props.className}>
      Waiting for your OK
    </TailLine>
  ) : (
    <TailLine className={props.className}>Waiting for your answer</TailLine>
  );
}

/** What the turn does while no call of its own runs. */
export function TurnTail(props: { readonly tail: ChapterTail }) {
  const { tail } = props;
  return tail.type === "agents" ? (
    <WaitsForAgents spawn={tail.spawn} />
  ) : (
    <TailLine working icon={<ImageIcon />}>
      {tail.count === 1 ? "Making an image" : `Making ${tail.count} images`}
    </TailLine>
  );
}

function WaitsForAgents(props: Pick<Extract<ChapterTail, { type: "agents" }>, "spawn">) {
  const { live, workingCount } = summarizeAgentSpawn(props.spawn, use(TimelineAgentPanelCtx));
  return (
    <TailLine working>
      {live && workingCount > 0
        ? `Waiting for ${workingCount} agent${workingCount === 1 ? "" : "s"}`
        : "Thinking"}
    </TailLine>
  );
}
