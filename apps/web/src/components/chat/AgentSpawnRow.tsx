/**
 * The chat's line per spawn batch (a workflow run or a turn's direct spawns): the agents'
 * initials and how many work. While they do it stays open and lists what each one is at; when
 * the last one is through it closes over them. A row opens that agent in the Agents panel, which
 * stays the full roster.
 */
import { CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { memo, useEffect, useId, useState, type CSSProperties } from "react";

import { cn } from "~/lib/utils";
import {
  agentActivityText,
  formatSubagentTokenCount,
  isActiveSubagentStatus,
  settledDuration,
  subagentMonogramInitials,
  SUBAGENT_STATUS_TEXT,
  type AgentPanelModel,
  type RuntimeSubagent,
} from "../../threadWorkspaceViewModel";
import { AgentElapsed, AgentRosterProvider, useAgentRowIdentity } from "../agents/agentRoster";
import { subagentAvatarColor } from "../sidebar/SubagentAvatar";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { summarizeAgentSpawn, type AgentSpawnRef } from "./agentSpawnRow.logic";
import { TIMELINE_MONOGRAM_CLASS_NAME } from "./TimelineMark";
import { STEP_LINE_CLASS_NAME } from "./workStepParts";

/** A batch that just finished stays open this long, so its last agent is seen to finish. */
const CLOSES_AFTER_MS = 700;
/** Initials the line shows before it counts the rest. */
const STACKED_MONOGRAMS = 4;

export const AgentSpawnRow = memo(function AgentSpawnRow(props: {
  spawn: AgentSpawnRef;
  model: AgentPanelModel;
  /** What the reader chose; undefined leaves the row to open while its agents work. */
  expanded: boolean | undefined;
  onExpandedChange: (expanded: boolean) => void;
  onOpenAgents: () => void;
  onOpenAgent: (agentId: string) => void;
}) {
  const { model, onExpandedChange, onOpenAgents, onOpenAgent } = props;
  const summary = summarizeAgentSpawn(props.spawn, model);
  const { members, visibleMembers, agentCount, live, failedCount, workflowName } = summary;
  const listId = useId();
  const lingering = useLingering(live, CLOSES_AFTER_MS);
  const open = props.expanded ?? (live || lingering);
  const noun = `agent${agentCount === 1 ? "" : "s"}`;
  const hidden = Math.max(agentCount, members.length) - visibleMembers.length;
  return (
    <AgentRosterProvider model={model} onOpenAgent={onOpenAgent}>
      <div data-agent-spawn-row={live ? "live" : "finished"}>
        <button
          type="button"
          onClick={() => onExpandedChange(!open)}
          aria-expanded={open}
          aria-controls={listId}
          title={
            !live && summary.totalTokens > 0
              ? `${formatSubagentTokenCount(summary.totalTokens)} tokens`
              : undefined
          }
          className={cn(STEP_LINE_CLASS_NAME, "py-0.5")}
        >
          <span aria-hidden className="flex shrink-0 items-center gap-0.5">
            {visibleMembers.slice(0, STACKED_MONOGRAMS).map((agent) => (
              <AgentMono key={agent.id} agent={agent} />
            ))}
            {agentCount > STACKED_MONOGRAMS && visibleMembers.length > 0 ? (
              <span className="ml-0.5 text-[11px] tabular-nums">
                +{agentCount - Math.min(visibleMembers.length, STACKED_MONOGRAMS)}
              </span>
            ) : null}
          </span>
          <span className="min-w-0 truncate">
            {agentCount} {noun} {live ? "at work" : "finished"}
            {workflowName ? ` · ${workflowName}` : null}
            {live && summary.livePhase ? ` · ${summary.livePhase.title}` : null}
            {failedCount > 0 ? (
              <>
                {", "}
                <span className="text-destructive">{failedCount} failed</span>
              </>
            ) : null}
          </span>
          <DisclosureChevron open={open} />
        </button>
        <DisclosureRegion open={open} still>
          <div id={listId} className="step-branches flex flex-col gap-[14px] pt-[14px] pl-5">
            {visibleMembers.map((agent) => (
              <AgentLine key={agent.id} agent={agent} onOpen={onOpenAgent} />
            ))}
            {hidden > 0 ? (
              <div>
                <button type="button" onClick={onOpenAgents} className={STEP_LINE_CLASS_NAME}>
                  {hidden} more in the Agents panel
                </button>
              </div>
            ) : null}
          </div>
        </DisclosureRegion>
      </div>
    </AgentRosterProvider>
  );
});

/** True for `ms` after `active` ends, when it was seen to end. */
function useLingering(active: boolean, ms: number): boolean {
  const [lingering, setLingering] = useState(active);
  if (active && !lingering) setLingering(true);
  useEffect(() => {
    if (active || !lingering) return;
    const timeout = window.setTimeout(() => setLingering(false), ms);
    return () => window.clearTimeout(timeout);
  }, [active, lingering, ms]);
  return lingering;
}

function AgentMono(props: { readonly agent: RuntimeSubagent }) {
  const { agent } = props;
  const { label } = useAgentRowIdentity(agent);
  return (
    <span
      className={TIMELINE_MONOGRAM_CLASS_NAME}
      style={{ "--mono": subagentAvatarColor(agent.title || agent.id) } as CSSProperties}
    >
      {subagentMonogramInitials(label)}
    </span>
  );
}

/** One agent: what it is at, and then what it came to. */
function AgentLine(props: {
  readonly agent: RuntimeSubagent;
  readonly onOpen: (agentId: string) => void;
}) {
  const { agent } = props;
  const { label, role } = useAgentRowIdentity(agent);
  const works = isActiveSubagentStatus(agent.status);
  // An agent the row showed at work: its mark changes in front of the reader.
  const [worked, setWorked] = useState(works);
  if (works && !worked) setWorked(true);
  const status = SUBAGENT_STATUS_TEXT[agent.status];
  const activity = agentActivityText(agent) ?? (works ? status.label : null);
  const failed = agent.status === "failed";
  const elapsed = works ? null : settledDuration(agent);
  return (
    <div>
      <button
        type="button"
        data-agent-row
        data-agent-id={agent.id}
        onClick={() => props.onOpen(agent.id)}
        aria-label={`Open ${label}${role ? `, ${role}` : ""} transcript. ${status.label}.`}
        className={STEP_LINE_CLASS_NAME}
      >
        {works ? (
          <AgentMono agent={agent} />
        ) : (
          <span
            aria-hidden
            className={cn(
              "grid size-4 shrink-0 place-items-center",
              failed
                ? "text-destructive"
                : agent.status === "completed" || agent.status === "idle"
                  ? "text-success"
                  : "text-muted-foreground",
              worked && "timeline-rise",
            )}
          >
            {failed || agent.status === "cancelled" || agent.status === "interrupted" ? (
              <XIcon className="size-3.5" />
            ) : (
              <CheckIcon className="size-3.5" />
            )}
          </span>
        )}
        <span className="max-w-[45%] shrink-0 truncate text-foreground/78">{label}</span>
        <span className={cn("min-w-0 truncate tabular-nums", works && "timeline-shimmer")}>
          {activity}
          {elapsed ? `${activity ? " · " : ""}${elapsed}` : null}
          {works ? (
            <>
              {activity ? " · " : null}
              <AgentElapsed agent={agent} />
            </>
          ) : null}
        </span>
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
      </button>
    </div>
  );
}
