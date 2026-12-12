import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  createDraftTransfer,
  draftTransferActions,
  guardDraftTransfer,
  type TransferReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  WS_METHODS,
  type EnvironmentId,
  type ReviewDraftTarget,
  type ServerConfig,
} from "@ryco/contracts";
import { reviewDraftIdentity } from "@ryco/shared/reviewDraftTransfer";
import { useLayoutEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { readEnvironmentConnection } from "~/environments/runtime";
import {
  readEnvironmentServerConfig,
  useEnvironmentServerConfigSelector,
} from "~/hooks/useChatsAvailability";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useTranslation } from "~/i18n";
import { usePullRequestReviewDraftStore } from "../../../pullRequestReviewDraftStore";
import { usePullRequestSelection, usePullRequestsPage } from "../PullRequestsPageContext";

const method = WS_METHODS.sourceControlTransferReviewDraft;
const supportsTransfer = (config: ServerConfig | null) =>
  config?.environment.capabilities.reviewDraftTransfer === true;

/** Local drafts also keep their reviewer identity on pre-transfer nodes. */
export function useReviewDraftTarget() {
  const { model, repository } = usePullRequestsPage();
  const { detail, activity, number } = usePullRequestSelection();
  const { environmentId, cwd } = model;
  const access = useHostedRpcCapability(method, environmentId);
  const unavailable =
    !access.allowed ||
    !repository ||
    repository.environmentId !== environmentId ||
    repository.cwd !== cwd ||
    !!detail.error ||
    !!activity.error;
  const projectId = unavailable ? null : repository.projectId;
  return useMemo(
    () => reviewDraftIdentity(projectId, cwd, number, detail.data, activity.data),
    [projectId, cwd, number, detail.data, activity.data],
  );
}

export function useDraftTransferSupported() {
  const { model } = usePullRequestsPage();
  return useEnvironmentServerConfigSelector(model.environmentId, supportsTransfer);
}

export function requestDraftTransfer(environmentId: EnvironmentId) {
  return guardDraftTransfer(
    environmentId,
    () => readEnvironmentConnection(environmentId),
    () =>
      supportsTransfer(readEnvironmentServerConfig(environmentId)) &&
      readHostedRpcCapability(method, environmentId).allowed,
  );
}

/** Mounted with the target revision as key so navigation cancels late responses. */
export function DraftTransferPanel(props: {
  readonly draftKey: string;
  readonly target: ReviewDraftTarget;
  readonly request: TransferReviewDraft;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const [session] = useState(() =>
    createDraftTransfer(usePullRequestReviewDraftStore, props.draftKey, props.target),
  );
  useLayoutEffect(() => session.reset, [session]);
  const state = useStore(session.state);
  const hasDraft = usePullRequestReviewDraftStore((store) => !!store.draftsByKey[props.draftKey]);
  return (
    <div className="space-y-1.5 border-t border-border/60 pt-2">
      {state.notice && (
        <div className="space-y-1 text-[12px] leading-relaxed">
          <p className="text-muted-foreground">{t("transfer.help")}</p>
          <p role="status">{t(`transfer.${state.notice}`)}</p>
          <p className="text-muted-foreground tabular-nums">
            {props.target.viewer} · #{props.target.number} · {props.target.headSha.slice(0, 7)}
            {state.copy && ` · ${new Date(state.copy.savedAt).toLocaleString()}`}
          </p>
        </div>
      )}
      <div className="flex flex-wrap gap-1">
        {draftTransferActions(state, hasDraft).map((action) => (
          <button
            type="button"
            key={action}
            className="min-h-7 rounded-md border border-border/70 px-2 py-1 text-xs text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void session.act(action, props.request)}
          >
            {state.notice ? t(`transfer.${action}`) : t("transfer.open")}
          </button>
        ))}
      </div>
    </div>
  );
}
