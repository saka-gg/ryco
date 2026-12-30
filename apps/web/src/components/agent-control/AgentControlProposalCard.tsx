import { memo, useState } from "react";
import {
  ORCHESTRATION_WS_METHODS,
  type AgentControlProposalView,
  type EnvironmentId,
  type ThreadId,
} from "@ryco/contracts";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  agentControlCardDecisions,
  type AgentControlProposalCardModel,
  type AgentControlStatusTone,
} from "@ryco/client-runtime/state/agentControl";
import { threadTitleWhileSharing } from "@ryco/client-runtime/state/threads";

import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { useWsConnectionStatusForEnvironment } from "../../rpc/wsConnectionState";
import { useSharingPrivacy } from "../../sharingMode";
import { useStore } from "../../store";
import { buildThreadRouteHref } from "../../threadRoutes";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { formatExpiresInLabel } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  AgentControlClientExecutionPreview,
  AgentControlPlanFacts,
} from "./AgentControlClientExecutionPreview";
import { useAgentControlClientExecutor } from "./agentControlClientExecutor";

const TONE_BADGE_VARIANT: Record<
  AgentControlStatusTone,
  "warning" | "info" | "success" | "error" | "secondary"
> = {
  pending: "warning",
  info: "info",
  success: "success",
  danger: "error",
  muted: "secondary",
};

/** Reads already-visible state only. The origin may have a completely unrelated thread with the same id. */
function LinkedChildLink({
  node,
  threadId,
  className,
}: {
  readonly node: NonNullable<AgentControlProposalCardModel["completionChildNode"]>;
  readonly threadId: ThreadId;
  readonly className: string;
}) {
  const phase = useWsConnectionStatusForEnvironment(node.environmentId).phase;
  const access = useHostedRpcCapability(
    ORCHESTRATION_WS_METHODS.getThreadWindow,
    node.environmentId,
    {
      requireSnapshot: true,
    },
  );
  const privacy = useSharingPrivacy();
  const title = useStore((state) => {
    const child = state.environmentStateById[node.environmentId]?.threadShellById[threadId];
    return child && threadTitleWhileSharing(child, privacy);
  });
  if (phase !== "connected" || !access.allowed || title === undefined) return null;
  return (
    <a
      className={className}
      href={buildThreadRouteHref(scopeThreadRef(node.environmentId, threadId))}
    >
      Open {title || "child task"} on {node.label}
    </a>
  );
}

export interface AgentControlProposalCardProps {
  readonly model: AgentControlProposalCardModel;
  /**
   * The proposal the model was built from. A pending client-executed one then
   * shows what approving does on its target (the executor's preview).
   */
  readonly proposal?: AgentControlProposalView | undefined;
  readonly environmentId: EnvironmentId;
  readonly getThreadTitle?: (threadId: ThreadId) => string | undefined;
  readonly isSubmitting: boolean;
  readonly decisionError: string | null;
  /** Non-null when decisions are unavailable (e.g. hosted role too low). */
  readonly disabledReason: string | null;
  readonly onAccept: () => void;
  readonly onReject: () => void;
  /** False when the decision buttons live elsewhere (the delegation dock's approval row). */
  readonly showDecisions?: boolean | undefined;
}

/**
 * One Agent Control proposal: origin, exact action and target, risk,
 * runtime conditions, expiry, and terminal outcome. Shows the audit-safe
 * summary by default; the full plan (including prompt text) renders only
 * after deliberate expansion. Decisions are explicit buttons that disable
 * while a decision is in flight. A plan this build cannot read, or one this
 * client cannot run, offers Reject only and says why
 * (`agentControlCardDecisions`).
 */
export const AgentControlProposalCard = memo(function AgentControlProposalCard({
  model,
  proposal,
  environmentId,
  getThreadTitle,
  isSubmitting,
  decisionError,
  disabledReason,
  onAccept,
  onReject,
  showDecisions = true,
}: AgentControlProposalCardProps) {
  const [expanded, setExpanded] = useState(false);
  const decisionsDisabled = isSubmitting || disabledReason !== null;
  const executor = useAgentControlClientExecutor();
  const cardDecisions = agentControlCardDecisions(model, executor?.canExecute ?? null);

  return (
    <div
      data-testid="agent-control-proposal-card"
      className={`mb-2 rounded-lg border bg-muted/20 ${
        model.isDestructive || model.warningLabel !== null
          ? "border-destructive/70"
          : "border-border/60"
      }`}
    >
      <div className="px-3 pt-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {model.fromConnectedApp ? "Connected app" : "Agent Control"}
          </span>
          <Badge size="sm" variant={TONE_BADGE_VARIANT[model.statusTone]}>
            {model.statusLabel}
          </Badge>
          {model.isPending ? (
            <span className="text-xs text-muted-foreground">
              {formatExpiresInLabel(model.expiresAt)}
            </span>
          ) : null}
          {model.isDestructive ? (
            <Badge size="sm" variant="error">
              Destructive · Ryco records only
            </Badge>
          ) : null}
          {model.warningLabel !== null ? (
            <Badge size="sm" variant="error">
              {model.warningLabel}
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-sm font-medium text-foreground">
          {model.actionLabel} · {model.targetLabel}
        </p>
        <p className="text-xs text-muted-foreground">
          {model.originLabel}
          {model.runtimeLabel !== null ? ` · ${model.runtimeLabel}` : null}
        </p>
        {model.summary !== null ? (
          <p className="mt-1 text-sm text-muted-foreground">{model.summary}</p>
        ) : null}
        {/* What it runs and carries, next to where it lands, without expanding the plan. */}
        {proposal !== undefined && model.requiresClientExecutor ? (
          <AgentControlClientExecutionPreview
            executor={executor}
            environmentId={environmentId}
            proposal={proposal}
            enabled={model.isPending && cardDecisions.canApprove}
            variant="card"
            facts={model.keyFacts}
          />
        ) : (
          <AgentControlPlanFacts facts={model.keyFacts} variant="card" />
        )}
        {model.riskLabels.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {model.riskLabels.map((risk) => (
              <Badge key={risk} size="sm" variant="outline">
                {risk}
              </Badge>
            ))}
          </div>
        ) : null}
        {model.outcomeLabel !== null ? (
          <p className="mt-1 text-xs text-muted-foreground">{model.outcomeLabel}</p>
        ) : null}
        {model.executionLabel !== null ? (
          <p className="mt-1 text-xs text-muted-foreground">{model.executionLabel}</p>
        ) : null}
        {model.completionReturns?.map((result) => (
          <div
            key={result.childThreadId}
            className="mt-2 border-l-2 border-border pl-2 text-xs"
            data-testid="completion-return-status"
          >
            <p className="font-medium">Completion return · {result.status}</p>
            <p className="text-muted-foreground">{result.detail}</p>
            {model.completionChildNode ? (
              <LinkedChildLink
                node={model.completionChildNode}
                threadId={result.childThreadId}
                className="mr-2 underline"
              />
            ) : model.completionChildNode === null ? (
              <a
                className="mr-2 underline"
                href={buildThreadRouteHref(scopeThreadRef(environmentId, result.childThreadId))}
              >
                {getThreadTitle?.(result.childThreadId)
                  ? `Open ${getThreadTitle(result.childThreadId)}`
                  : "Open child task"}
              </a>
            ) : null}
            <a
              className="underline"
              href={`/${encodeURIComponent(environmentId)}/${encodeURIComponent(result.parentThreadId)}`}
            >
              {getThreadTitle?.(result.parentThreadId)
                ? `Open ${getThreadTitle(result.parentThreadId)}`
                : "Open originating chat"}
            </a>
          </div>
        ))}
        {model.affectedThreadIds.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs">
            {model.affectedThreadIds.map((threadId) => {
              // A completion already has its (scoped or intentionally omitted) child link above.
              if (model.completionReturns?.some((result) => result.childThreadId === threadId))
                return null;
              const className = "text-primary underline-offset-2 hover:underline";
              return model.completionChildNode ? (
                <LinkedChildLink
                  key={threadId}
                  node={model.completionChildNode}
                  threadId={threadId}
                  className={className}
                />
              ) : (
                <a
                  key={threadId}
                  className={className}
                  href={buildThreadRouteHref(scopeThreadRef(environmentId, threadId))}
                >
                  Open{" "}
                  {getThreadTitle?.(threadId) ||
                    `thread ${threadId.length > 10 ? `${threadId.slice(0, 8)}…` : threadId}`}
                </a>
              );
            })}
          </div>
        ) : null}
        {model.affectedProjectIds.length > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Project{model.affectedProjectIds.length === 1 ? "" : "s"}:{" "}
            {model.affectedProjectIds.join(", ")}
          </p>
        ) : null}
        {decisionError !== null ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {decisionError}
          </p>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          className="mt-1 -ml-2 text-muted-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Hide plan details" : "Show plan details"}
        </Button>
        {expanded ? (
          <div
            data-testid="agent-control-proposal-detail"
            className="mt-1 max-h-[min(14rem,30dvh)] overflow-y-auto overscroll-contain rounded-md border border-border/50 bg-background/60 px-3 py-2"
          >
            {model.detailSections.map((section) => (
              <div key={section.heading} className="mb-2 last:mb-0">
                <p className="text-xs font-medium text-foreground">{section.heading}</p>
                {section.lines.map((line, index) => (
                  <p
                    // Lines are positional fragments of one immutable plan.
                    // eslint-disable-next-line react/no-array-index-key
                    key={index}
                    className="whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground select-text"
                  >
                    {line}
                  </p>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {model.isPending && showDecisions ? (
        <div
          data-testid="agent-control-proposal-actions"
          className="flex flex-wrap items-center justify-end gap-2 px-3 pt-2 pb-3 sm:px-4"
        >
          {cardDecisions.approveUnavailableLabel !== null ? (
            <p
              data-testid="agent-control-approve-unavailable"
              className="mr-auto min-w-0 text-xs text-muted-foreground"
            >
              {cardDecisions.approveUnavailableLabel}
            </p>
          ) : null}
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={decisionsDisabled}
            title={disabledReason ?? undefined}
            onClick={onReject}
          >
            Reject
          </Button>
          {cardDecisions.offersUpdate ? (
            // A plan kind this build cannot read: the way forward is a newer Ryco.
            <Button
              size="sm"
              variant="outline"
              onClick={() => useSettingsDialogStore.getState().openSettings("updates")}
            >
              Update Ryco
            </Button>
          ) : null}
          {cardDecisions.canApprove ? (
            <Button
              size="sm"
              variant="default"
              disabled={decisionsDisabled}
              title={disabledReason ?? undefined}
              onClick={onAccept}
            >
              Approve
            </Button>
          ) : null}
        </div>
      ) : (
        <div aria-hidden className="pb-2.5" />
      )}
    </div>
  );
});
