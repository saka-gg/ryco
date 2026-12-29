import { GitBranchIcon, GitForkIcon, ShieldAlertIcon } from "lucide-react";

import { formatElapsedClockLabel, formatRelativeTimeLabel } from "../../timestampFormat";
import { PROVIDER_ICON_BY_PROVIDER } from "../chat/providerIconUtils";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { DeviceIcon } from "../DeviceIcon";
import { InboxGroupPreview, type InboxGroupPreviewPayload } from "./InboxGroupPreview";
import { InboxProjectIcon } from "./InboxProjectIcon";
import { InboxContextHandoffPreview } from "./InboxContextHandoffPreview";
import { InboxPullRequestBadges } from "./InboxPullRequestBadges";
import { InboxChangeStatsLine } from "./InboxChangeStats";
import type { InboxChangeStats, resolveInboxPullRequests } from "./inboxPullRequests";
import {
  formatInboxDayTime,
  inboxAttentionDetail,
  inboxGlyphLabel,
  resolveInboxGlyph,
  resolveInboxStateLine,
} from "./inboxRowPresentation";
import type { InboxSidebarRow } from "./inboxSidebarModel";
import { InboxStatusGlyph } from "./InboxStatusGlyph";
import { useInboxClock } from "./useInboxListMotion";

export { InboxPullRequestList } from "./InboxPullRequestList";

/** What a row hands the shared preview card when it becomes the hovered trigger. */
export interface InboxRowPreviewPayload {
  readonly row: InboxSidebarRow;
  readonly unseen: boolean;
  /** Woke from its snooze and not opened since; wins over `unseen`. */
  readonly woke: boolean;
  readonly timestamp: string;
  readonly pullRequests: ReturnType<typeof resolveInboxPullRequests>;
  readonly changeRequestShortName: string;
  readonly sourceControlName: string;
  readonly changeStats: InboxChangeStats | null;
}

/** The shared card shows a row or a whole work group. */
export type InboxPreviewPayload = InboxRowPreviewPayload | InboxGroupPreviewPayload;

export function InboxPreview({ payload }: { readonly payload: InboxPreviewPayload }) {
  return "group" in payload ? (
    <InboxGroupPreview payload={payload} />
  ) : (
    <InboxRowPreview payload={payload} />
  );
}

/** Who started the thread, when, and who it talks to. */
function OriginLines({ row }: { readonly row: InboxSidebarRow }) {
  const { origin } = row;
  if (!origin || (origin.startedBy === null && origin.messagesWith.length === 0)) return null;
  const { startedBy, messagesWith } = origin;
  const machine = startedBy?.otherMachine ? ` on ${startedBy.machineLabel}` : "";
  return (
    <dl
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1"
      data-testid="inbox-preview-origin"
    >
      {startedBy ? (
        <>
          <dt>Started by</dt>
          <dd className="truncate text-popover-foreground/90">
            {`${startedBy.title ?? "A thread"}${machine}`}
          </dd>
        </>
      ) : null}
      <dt>Started</dt>
      <dd className="text-popover-foreground/90">{formatRelativeTimeLabel(origin.startedAt)}</dd>
      {messagesWith.length > 0 ? (
        <>
          <dt>Messages</dt>
          <dd className="line-clamp-2 text-popover-foreground/90">{messagesWith.join(", ")}</dd>
        </>
      ) : null}
    </dl>
  );
}

const STATUS_TONE = {
  "needs-input": "text-warning-foreground",
  completed: "text-success-foreground",
  woke: "text-warning-foreground",
  limited: "text-warning-foreground",
  error: "text-destructive-foreground",
  working: "text-foreground",
  connecting: "text-muted-foreground",
  offline: "text-muted-foreground",
  idle: "text-muted-foreground",
  draft: "text-muted-foreground",
} as const;

function RunningClock(props: { readonly since: string }) {
  const now = useInboxClock();
  return <>{formatElapsedClockLabel(props.since, now)}</>;
}

/**
 * The hover card: state, title, the one actionable fact, then where the work
 * lives. No tool calls, no reasoning; the transcript owns those.
 */
export function InboxRowPreview({ payload }: { readonly payload: InboxRowPreviewPayload }) {
  const { row, unseen, woke } = payload;
  const glyph = resolveInboxGlyph(row, unseen, woke);
  const line = resolveInboxStateLine(row, woke);
  const ProviderIcon = row.providerDriver
    ? (PROVIDER_ICON_BY_PROVIDER[row.providerDriver] ?? null)
    : null;
  const WorkspaceIcon = row.isWorktree ? GitForkIcon : GitBranchIcon;
  // The workspace's other pull requests, past those the line above already
  // shows; the frozen phone tier keeps its card as it was.
  const isPhone = usePresentationTier() === "phone";
  const shownNumbers = new Set(payload.pullRequests.requests.map((pr) => pr.number));
  const alsoLinked = isPhone
    ? []
    : row.otherPullRequests.filter((pr) => !shownNumbers.has(pr.number));
  return (
    <div className="w-[18.875rem] space-y-2 py-1.5 text-left" data-testid="inbox-preview">
      <div className="flex min-w-0 items-center gap-3 text-[11px] leading-4">
        <span
          className={`inline-flex min-w-0 items-center gap-1.5 font-medium ${STATUS_TONE[glyph]}`}
          data-testid="inbox-preview-status"
        >
          <InboxStatusGlyph key={glyph} kind={glyph} />
          <span className="truncate">{inboxGlyphLabel(row, unseen, woke)}</span>
        </span>
        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground/75">
          {row.runningSince ? (
            <RunningClock since={row.runningSince} />
          ) : (
            formatRelativeTimeLabel(payload.timestamp)
          )}
        </span>
      </div>
      <p
        className="line-clamp-2 text-[13px] font-semibold leading-[18px] text-popover-foreground"
        data-testid="inbox-preview-title"
      >
        {row.title}
      </p>
      {line.kind === "error" ? (
        <p className="rounded-md bg-destructive/8 px-2 py-1.5 font-mono text-[10.5px] leading-4 break-words text-destructive-foreground">
          {line.text}
        </p>
      ) : line.kind === "attention" ? (
        <p className="text-[11.5px] leading-4 text-warning-foreground">
          {inboxAttentionDetail(row)}
        </p>
      ) : line.kind === "woke" && row.wokeAt ? (
        <p className="text-[11.5px] leading-4 text-warning-foreground">
          {`Woke from snooze ${formatInboxDayTime(row.wokeAt)}.`}
        </p>
      ) : row.draftId !== undefined ? (
        // The header already says "Draft".
        <p className="text-[11.5px] leading-4 text-muted-foreground">
          Not sent yet. Open it to keep writing.
        </p>
      ) : line.kind === "status" ? (
        <p className="text-[11.5px] leading-4 text-muted-foreground">{line.text}</p>
      ) : null}
      <div className="space-y-1.5 border-t border-border/60 pt-2 text-[11px] leading-4 text-muted-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <InboxProjectIcon row={row} />
          <span className="shrink-0 font-medium text-popover-foreground/90">
            {row.projectLabel}
          </span>
          <span aria-hidden className="text-muted-foreground/40">
            /
          </span>
          <WorkspaceIcon
            aria-label={row.isWorktree ? "Worktree" : "Original directory"}
            role="img"
            className="size-3 shrink-0"
          />
          <span className="truncate font-mono text-[10.5px]">
            {row.branchLabel ?? row.workspaceLabel}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <DeviceIcon
              environmentId={row.environmentId}
              label={row.machineLabel}
              className="size-3 shrink-0"
            />
            <span className="truncate">{row.machineLabel}</span>
          </span>
          {row.providerLabel ? (
            <>
              <span aria-hidden className="text-muted-foreground/40">
                ·
              </span>
              {/* The provider logo names the agent; the text names the model. */}
              <span className="flex min-w-0 items-center gap-1.5">
                {ProviderIcon ? (
                  <ProviderIcon
                    aria-label={row.providerLabel}
                    className="size-3 shrink-0"
                    role="img"
                  />
                ) : null}
                <span className="truncate">{row.modelLabel ?? row.providerLabel}</span>
              </span>
            </>
          ) : null}
        </div>
        {payload.pullRequests.requests.length > 0 || payload.changeStats ? (
          // Change request, checks and diff share one line, wrapping for stacks.
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {payload.pullRequests.requests.length > 0 ? (
              <InboxPullRequestBadges
                {...payload.pullRequests}
                providerName={payload.sourceControlName}
                shortName={payload.changeRequestShortName}
              />
            ) : null}
            {payload.changeStats ? <InboxChangeStatsLine stats={payload.changeStats} /> : null}
          </div>
        ) : null}
        {alsoLinked.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-muted-foreground/75">Also linked</span>
            <InboxPullRequestBadges
              variant="badges"
              requests={alsoLinked}
              stack={null}
              providerName={payload.sourceControlName}
              shortName={payload.changeRequestShortName}
            />
          </div>
        ) : null}
        <OriginLines row={row} />
        {row.trustLabel || row.roleLabel ? (
          <div className="flex flex-wrap items-center gap-1">
            {row.trustLabel ? (
              <span className="inline-flex items-center gap-1 rounded bg-muted px-1 py-0.5 text-[10px]">
                {row.trustLabel !== "Encrypted · Account trusted" ? (
                  <ShieldAlertIcon aria-hidden className="size-3 text-warning-foreground" />
                ) : null}
                {row.trustLabel}
              </span>
            ) : null}
            {row.roleLabel ? (
              <span className="rounded bg-muted px-1 py-0.5 text-[10px]">{row.roleLabel}</span>
            ) : null}
          </div>
        ) : null}
        {row.modelSelection ? (
          <InboxContextHandoffPreview
            key={`${row.key}:${row.modelSelection.instanceId}:${row.modelSelection.model}:${row.updatedAt}`}
            environmentId={row.environmentId}
            threadId={row.threadId}
            selection={row.modelSelection}
          />
        ) : null}
      </div>
    </div>
  );
}
