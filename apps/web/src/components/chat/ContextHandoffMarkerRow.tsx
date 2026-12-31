import { memo } from "react";
import {
  ArrowRightIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  FolderInputIcon,
  GaugeIcon,
  GitForkIcon,
  HistoryIcon,
} from "lucide-react";
import {
  contextHandoffStatusSuffix,
  FORK_HANDOFF_COPY,
  forkHandoffAccessibleLabel,
  forkHandoffEndpointLabels,
  forkHandoffHeadline,
  forkHandoffRetryHint,
  isCwdRelocationHandoff,
  isForkHandoff,
  isUsageLimitHandoff,
  resumeFallbackHandoffAccessibleLabel,
  resumeFallbackHandoffCopy,
  resumeFallbackHandoffHeadline,
  resumeFallbackHandoffRetryHint,
  USAGE_LIMIT_HANDOFF_COPY,
  usageLimitHandoffSentence,
  type ContextHandoffTimelineEntry,
} from "../../session-logic";

import {
  CONTEXT_HANDOFF_ENDPOINT_LABELERS,
  ContextHandoffEndpointLabel,
  contextHandoffEndpointAccessibleLabel,
} from "./ContextHandoffEndpointLabel";
import {
  TIMELINE_MARK_CLASS_NAME,
  TIMELINE_MARK_STRONG_CLASS_NAME,
  TimelineMarkIcon,
} from "./TimelineMark";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Everything the divider says in words, for both kinds of handoff. */
export interface ContextHandoffMarkerPresentation {
  /** Screen-reader label of the whole divider. */
  readonly accessibleLabel: string;
  /** First line of the hover card. */
  readonly tooltipTitle: string;
  /** Why the handoff happened, when that is not obvious from the divider. */
  readonly tooltipDetail: string | null;
  /** What to do after a failure, when the user can act on it. */
  readonly retryHint: string | null;
}

/** What a fork divider names: the shared rule with the web's endpoint labels. */
function forkLabels(marker: ContextHandoffTimelineEntry) {
  return forkHandoffEndpointLabels(marker, CONTEXT_HANDOFF_ENDPOINT_LABELERS);
}

function forkHeadline(marker: ContextHandoffTimelineEntry): string {
  const labels = forkLabels(marker);
  return forkHandoffHeadline(marker.status, labels.target, labels.source);
}

/**
 * A model change reads as `<source> → <target>`. A resume fallback (a moved
 * working directory, or native history the provider no longer had) keeps its
 * model, so it reads as a fresh session and says why; a failed one says how to
 * try again. A fork's handoff reads as its inherited conversation reaching a
 * fresh session. Handoffs recorded before they carried a reason are model
 * changes.
 */
export function describeContextHandoffMarker(
  marker: ContextHandoffTimelineEntry,
): ContextHandoffMarkerPresentation {
  if (isForkHandoff(marker)) {
    const labels = forkLabels(marker);
    return {
      accessibleLabel: forkHandoffAccessibleLabel(marker, labels.target, labels.source),
      tooltipTitle:
        marker.status === "consumed"
          ? "Sent to a fresh session"
          : marker.status === "failed"
            ? "Couldn't send the inherited conversation"
            : "Delivery uncertain",
      tooltipDetail: FORK_HANDOFF_COPY.explanation,
      retryHint: forkHandoffRetryHint(marker),
    };
  }
  const resumeFallback = resumeFallbackHandoffCopy(marker);
  if (resumeFallback) {
    return {
      accessibleLabel: resumeFallbackHandoffAccessibleLabel(resumeFallback, marker),
      tooltipTitle:
        marker.status === "consumed"
          ? "Sent to a fresh session"
          : marker.status === "failed"
            ? resumeFallback.failed
            : "Delivery uncertain",
      tooltipDetail: resumeFallback.explanation,
      retryHint: resumeFallbackHandoffRetryHint(resumeFallback, marker),
    };
  }
  if (isUsageLimitHandoff(marker)) {
    // The account it left is the last source; earlier ones are older endpoints of the thread.
    const source = marker.sources.at(-1);
    const sentence = usageLimitHandoffSentence(
      source ? contextHandoffEndpointAccessibleLabel(source) : "The previous account",
      contextHandoffEndpointAccessibleLabel(marker.target),
    );
    return {
      accessibleLabel: `${sentence} ${contextHandoffStatusSuffix(marker) ?? "Completed"}`,
      tooltipTitle:
        marker.status === "consumed"
          ? USAGE_LIMIT_HANDOFF_COPY.continued
          : marker.status === "failed"
            ? USAGE_LIMIT_HANDOFF_COPY.failed
            : "Delivery uncertain",
      tooltipDetail: `${sentence} ${USAGE_LIMIT_HANDOFF_COPY.explanation}`,
      retryHint: null,
    };
  }
  const transition = `Context handoff from ${marker.sources
    .map(contextHandoffEndpointAccessibleLabel)
    .join(", ")} to ${contextHandoffEndpointAccessibleLabel(marker.target)}`;
  return {
    accessibleLabel: `${transition}. ${contextHandoffStatusSuffix(marker) ?? "Completed"}`,
    tooltipTitle:
      marker.status === "consumed"
        ? "Sent to model"
        : marker.status === "failed"
          ? "Context handoff failed"
          : "Delivery uncertain",
    tooltipDetail: null,
    retryHint: null,
  };
}

function ModelTransition({
  marker,
  settled,
}: {
  readonly marker: ContextHandoffTimelineEntry;
  /** It went through: the two models say it all. */
  readonly settled: boolean;
}) {
  const usageLimit = isUsageLimitHandoff(marker);
  return (
    <>
      <TimelineMarkIcon>
        {usageLimit && !settled ? <GaugeIcon /> : <ArrowRightIcon />}
      </TimelineMarkIcon>
      {settled ? null : (
        <span className="shrink-0 font-medium">
          {usageLimit ? USAGE_LIMIT_HANDOFF_COPY.label : "Context handoff"}
        </span>
      )}
      <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 gap-y-1">
        {marker.sources.map((source, index) => (
          <span
            key={`${source.providerInstanceId}:${source.modelSlug}`}
            className="inline-flex min-w-0 items-center"
          >
            <ContextHandoffEndpointLabel endpoint={source} className="max-w-40 sm:max-w-56" />
            {index < marker.sources.length - 1 ? "," : null}
          </span>
        ))}
        <span className="shrink-0">to</span>
        <span className={settled ? TIMELINE_MARK_STRONG_CLASS_NAME : "font-medium"}>
          <ContextHandoffEndpointLabel endpoint={marker.target} className="max-w-40 sm:max-w-56" />
        </span>
      </span>
    </>
  );
}

/**
 * A resume fallback's icon: a moved folder, or history the provider no longer
 * had. ChatView hands it to the lazy inspection panel, which must not import
 * this module: sharing it would split it into a chunk of its own.
 */
export function ResumeFallbackHandoffIcon({
  marker,
  className,
}: {
  readonly marker: Pick<ContextHandoffTimelineEntry, "reason">;
  readonly className: string;
}) {
  return isCwdRelocationHandoff(marker) ? (
    <FolderInputIcon className={className} />
  ) : (
    <HistoryIcon className={className} />
  );
}

function MarkerContents({
  marker,
  presentation,
  failed,
  uncertain,
}: {
  readonly marker: ContextHandoffTimelineEntry;
  readonly presentation: ContextHandoffMarkerPresentation;
  readonly failed: boolean;
  readonly uncertain: boolean;
}) {
  const resumeFallback = resumeFallbackHandoffCopy(marker);
  const fork = isForkHandoff(marker);
  const settled = !failed && !uncertain;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" aria-hidden>
      {fork ? (
        <>
          <TimelineMarkIcon>
            <GitForkIcon />
          </TimelineMarkIcon>
          <span
            className={cn("min-w-0", settled && TIMELINE_MARK_STRONG_CLASS_NAME)}
            data-context-handoff-headline
          >
            {forkHeadline(marker)}
          </span>
        </>
      ) : resumeFallback ? (
        <>
          <TimelineMarkIcon>
            <ResumeFallbackHandoffIcon marker={marker} className="size-3.5" />
          </TimelineMarkIcon>
          <span
            className={cn("min-w-0", settled && TIMELINE_MARK_STRONG_CLASS_NAME)}
            data-context-handoff-headline
          >
            {resumeFallbackHandoffHeadline(resumeFallback, marker.status)}
          </span>
        </>
      ) : (
        <ModelTransition marker={marker} settled={settled} />
      )}
      {failed ? (
        <span className="inline-flex shrink-0 items-center gap-1 font-medium">
          <CircleAlertIcon className="size-3.5" />
          Failed
        </span>
      ) : uncertain ? (
        <span className="inline-flex shrink-0 items-center gap-1 font-medium">
          <CircleHelpIcon className="size-3.5" />
          Delivery uncertain
        </span>
      ) : null}
      {presentation.retryHint ? (
        <span className="min-w-0 text-muted-foreground" data-context-handoff-retry-hint>
          {presentation.retryHint}
        </span>
      ) : null}
    </span>
  );
}

export const ContextHandoffMarkerRow = memo(function ContextHandoffMarkerRow({
  marker,
  onInspect,
}: {
  marker: ContextHandoffTimelineEntry;
  onInspect?: (marker: ContextHandoffTimelineEntry, trigger: HTMLButtonElement) => void;
}) {
  const presentation = describeContextHandoffMarker(marker);
  const { accessibleLabel } = presentation;
  const failed = marker.status === "failed";
  const uncertain = marker.status === "delivery-uncertain";
  const reason = marker.reason ?? "model-change";
  const className = cn(
    TIMELINE_MARK_CLASS_NAME,
    failed && "text-destructive after:bg-destructive/35",
    uncertain && "text-warning-foreground after:bg-warning/40",
  );

  if (!onInspect) {
    return (
      <div
        role="status"
        aria-label={accessibleLabel}
        title={accessibleLabel}
        className={className}
        data-context-handoff-id={marker.handoffId}
        data-context-handoff-status={marker.status}
        data-context-handoff-reason={reason}
        data-context-handoff-source-count={marker.sources.length}
      >
        <MarkerContents
          marker={marker}
          presentation={presentation}
          failed={failed}
          uncertain={uncertain}
        />
      </div>
    );
  }

  const trigger = (
    <button
      type="button"
      aria-label={accessibleLabel}
      onClick={(event) => onInspect(marker, event.currentTarget)}
      className={cn(
        className,
        "cursor-pointer rounded-sm outline-none transition-colors duration-200 focus-visible:ring-1 focus-visible:ring-ring/60",
        !failed && !uncertain && "hover:text-foreground",
      )}
      data-context-handoff-id={marker.handoffId}
      data-context-handoff-status={marker.status}
      data-context-handoff-reason={reason}
      data-context-handoff-source-count={marker.sources.length}
    >
      <MarkerContents
        marker={marker}
        presentation={presentation}
        failed={failed}
        uncertain={uncertain}
      />
    </button>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipPopup className="max-w-80 px-2 py-1.5" side="top">
        <div className="space-y-1 text-left">
          <p className="font-medium text-foreground">{presentation.tooltipTitle}</p>
          {presentation.tooltipDetail ? <p>{presentation.tooltipDetail}</p> : null}
          {presentation.retryHint ? (
            <p className="text-foreground">{presentation.retryHint}</p>
          ) : null}
          <p>{new Date(marker.createdAt).toLocaleString()}</p>
          {marker.inspection ? (
            <p>
              {marker.inspection.includedEntryCount ?? marker.inspection.completeEntryCount} of{" "}
              {marker.inspection.completeEntryCount} context entries
              {marker.inspection.truncated ? " · trimmed to fit" : ""}
            </p>
          ) : (
            <p>Open to inspect the available context artifact.</p>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
});
