import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { isWorkspaceDeleted } from "@ryco/client-runtime/state/lifecycle";
import { ThreadId, WS_METHODS } from "@ryco/contracts";
import { ChevronRightIcon, FolderIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { useThreadsVisibleWhileSharing } from "../../../sharingMode";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { useThreadActions } from "../../../hooks/useThreadActions";
import { useHostedRpcCapability } from "../../../hostedHub/capabilities";
import {
  DISCLOSURE_INNER_CLASS,
  disclosureChevronClassName,
  disclosureShellClassName,
} from "../../../lib/disclosureMotion";
import { cn } from "../../../lib/utils";
import type { SidebarProjectGroupMember } from "../../../sidebarProjectGrouping";
import {
  selectSidebarThreadsForProjectRef,
  selectSidebarWorktreesForProjectRef,
  useStore,
} from "../../../store";
import { formatRelativeTimeLabel } from "../../../timestampFormat";
import { useUiStateStore } from "../../../uiStateStore";
import {
  formatSuggestionDays,
  lifecycleSuggestionCopy,
  parseSuggestionDays,
  suggestionDayOptions,
  suggestionDaysValue,
  useLifecycleSuggestionPolicyEditor,
} from "../../settings/lifecycleSuggestionPolicy";
import { SETTINGS_INSET_CLASS, SettingsBlock, SettingsRow } from "../../settings/settingsLayout";
import { SettingsSelect } from "../../settings/SettingsSelect";
import { Button } from "../../ui/button";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { useProjectsPage } from "../ProjectsPageContext";
import {
  diskSizeOf,
  diskUsageMeasuring,
  formatDiskSize,
  LOWER_BOUND_NOTE,
  readingTotal,
} from "@ryco/client-runtime/projectSettings/diskUsage";
import { ProjectNodeSettingsScope } from "./ProjectNodeSettingsScope";
import { ProjectSection } from "./ProjectSection";
import type { ProjectSectionProps } from "./projectSectionTypes";
import {
  excludePinnedSuggestions,
  projectSuggestions,
  workspaceFacts,
  workspaceInspectionSignature,
} from "@ryco/client-runtime/projectSettings/workspaces";
import { useCheckoutDiskUsage } from "./useProjectDiskUsage";
import {
  useProjectWorkspaceInspection,
  type WorkspaceInspection,
} from "./useProjectWorkspaceInspection";
import { errorMessage } from "~/lib/errorMessage";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../../i18n";

/** Approval-only suggestions for this project; nothing happens until one is chosen. */
function WorkspaceSuggestions(props: {
  readonly member: SidebarProjectGroupMember;
  readonly inspection: WorkspaceInspection;
  readonly threadIds: readonly string[];
  readonly threadWorktreeIds: ReadonlyMap<string, string>;
  /** Left out by sharing mode; they still protect their workspace. */
  readonly hiddenThreadIds: ReadonlySet<string>;
  readonly canMutate: boolean;
  readonly onReviewDelete: (worktreeId: string) => void;
  readonly onArchived: () => void;
}) {
  const { member, inspection } = props;
  const t = useTranslation(settingsProjectsMessages);
  const { archiveThread } = useThreadActions();
  const pinnedThreadKeys = useUiStateStore((state) => state.pinnedThreadKeys);
  const suggestions = useMemo(() => {
    if (inspection.status !== "ready" || !inspection.suggestions) return null;
    const isPinned = (threadId: string) =>
      Boolean(
        pinnedThreadKeys[
          scopedThreadKey(scopeThreadRef(member.environmentId, ThreadId.make(threadId)))
        ],
      );
    const pinnedWorktreeIds = new Set(
      props.threadIds.flatMap((threadId) => {
        const worktreeId = props.threadWorktreeIds.get(threadId);
        return isPinned(threadId) && worktreeId ? [worktreeId] : [];
      }),
    );
    const { checkouts, threads } = excludePinnedSuggestions(
      projectSuggestions(inspection.suggestions, member.id),
      isPinned,
      pinnedWorktreeIds,
    );
    return {
      checkouts,
      threads: threads.filter((thread) => !props.hiddenThreadIds.has(thread.threadId)),
    };
  }, [
    inspection,
    member.environmentId,
    member.id,
    pinnedThreadKeys,
    props.hiddenThreadIds,
    props.threadIds,
    props.threadWorktreeIds,
  ]);
  if (!suggestions || (suggestions.checkouts.length === 0 && suggestions.threads.length === 0)) {
    return null;
  }

  const archive = async (threadId: string, title: string) => {
    try {
      await archiveThread(scopeThreadRef(member.environmentId, ThreadId.make(threadId)));
      props.onArchived();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("workspaces.archiveFailed", { title }),
          description: errorMessage(error, t("cleanup.errorOccurred")),
        }),
      );
    }
  };

  return (
    <SettingsBlock flush className="border-t border-border/60">
      <div role="list" aria-label={t("cleanup.title")} className="flex flex-col">
        <p className={cn("pt-3 pb-1 text-xs text-muted-foreground", SETTINGS_INSET_CLASS)}>
          {t("workspaces.suggestions.intro")}
        </p>
        {suggestions.checkouts.map((checkout) => (
          <div
            key={checkout.worktreeId}
            role="listitem"
            className={cn("flex items-center gap-3 py-2", SETTINGS_INSET_CLASS)}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{checkout.title}</p>
              <p className="text-[11px] text-muted-foreground">
                {t("workspaces.suggestions.allArchived", {
                  count: checkout.conversations,
                  time: formatRelativeTimeLabel(checkout.archivedSince),
                })}
              </p>
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={!props.canMutate}
              onClick={() => props.onReviewDelete(checkout.worktreeId)}
            >
              {t("workspaces.suggestions.delete")}
            </Button>
          </div>
        ))}
        {suggestions.threads.map((thread) => (
          <div
            key={thread.threadId}
            role="listitem"
            className={cn("flex items-center gap-3 py-2", SETTINGS_INSET_CLASS)}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{thread.title}</p>
              <p className="text-[11px] text-muted-foreground">
                {t("workspaces.suggestions.inactiveSince", {
                  time: formatRelativeTimeLabel(thread.lastActivityAt),
                })}
              </p>
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={!props.canMutate}
              onClick={() => void archive(thread.threadId, thread.title)}
            >
              {t("workspaces.suggestions.archive")}
            </Button>
          </div>
        ))}
      </div>
    </SettingsBlock>
  );
}

/** One disclosure row, the same shape as the archived fold. */
function Disclosure(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SettingsBlock flush>
      <button
        type="button"
        aria-expanded={props.open}
        onClick={props.onToggle}
        className={cn(
          "flex w-full items-center gap-1.5 py-2.5 text-left text-xs text-muted-foreground outline-hidden transition-colors duration-(--app-motion-duration-chip) hover:text-foreground focus-visible:bg-accent/55",
          SETTINGS_INSET_CLASS,
        )}
      >
        <ChevronRightIcon className={disclosureChevronClassName(props.open)} />
        {props.label}
        {props.hint && !props.open ? (
          <span className="ml-auto truncate pl-3">{props.hint}</span>
        ) : null}
      </button>
      <div className={disclosureShellClassName(props.open)}>
        <div className={DISCLOSURE_INNER_CLASS}>
          <div className="flex flex-col border-t border-border/60" inert={!props.open}>
            {props.children}
          </div>
        </div>
      </div>
    </SettingsBlock>
  );
}

/**
 * How much disk the checkout takes on its device, workspace by workspace
 * (largest first), with a way to measure again. Folded, the label still says
 * the total.
 */
function DiskUsageBreakdown(props: {
  readonly member: SidebarProjectGroupMember;
  readonly worktrees: ReadonlyArray<{
    readonly id: string;
    readonly title?: string | null | undefined;
    readonly branch: string;
    readonly archivedAt?: string | null | undefined;
  }>;
  readonly inspection: WorkspaceInspection;
}) {
  const t = useTranslation(settingsProjectsMessages);
  const { reading, remeasure } = useCheckoutDiskUsage(props.member);
  const [open, setOpen] = useState(false);
  if (reading.status === "unavailable") return null;
  const total = readingTotal(reading);
  const measuring = diskUsageMeasuring(reading);
  const summaries = props.inspection.status === "ready" ? props.inspection.summaries : [];
  const rows = (reading.status === "ready" ? reading.workspaces : [])
    .map((usage) => {
      const worktree = props.worktrees.find((candidate) => candidate.id === usage.worktreeId);
      const summary = summaries.find((candidate) => candidate.worktreeId === usage.worktreeId);
      return {
        usage,
        name: usage.main
          ? t("workspaces.disk.mainCheckout")
          : (worktree?.title ??
            worktree?.branch ??
            summary?.title ??
            t("workspaces.disk.workspace")),
        archived: Boolean(worktree?.archivedAt ?? summary?.archivedAt),
      };
    })
    .toSorted((left, right) => (right.usage.bytes ?? -1) - (left.usage.bytes ?? -1));
  const oldest = rows.reduce<string | null>(
    (earliest, row) =>
      earliest === null || row.usage.measuredAt < earliest ? row.usage.measuredAt : earliest,
    null,
  );
  return (
    <Disclosure
      open={open}
      onToggle={() => setOpen((value) => !value)}
      label={
        <span title={total?.partial ? LOWER_BOUND_NOTE : undefined}>
          {total
            ? t("workspaces.disk.labelSize", { size: formatDiskSize(total) })
            : t("workspaces.disk.label")}
        </span>
      }
      hint={measuring ? t("workspaces.disk.measuring") : null}
    >
      <div role="list" aria-label={t("workspaces.disk.listLabel")} className="flex flex-col">
        {rows.map(({ usage, name, archived }) => {
          const size = diskSizeOf(usage);
          return (
            <div
              key={usage.worktreeId}
              role="listitem"
              className={cn(
                "flex min-w-0 items-center gap-2.5 py-2 text-[13px]",
                SETTINGS_INSET_CLASS,
              )}
            >
              {usage.main ? (
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className={cn("min-w-0 flex-1 truncate", !usage.main && "font-mono text-xs")}>
                {name}
              </span>
              {archived ? (
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {t("workspaces.disk.archived")}
                </span>
              ) : null}
              <span
                className="shrink-0 text-xs text-muted-foreground tabular-nums"
                title={size?.partial ? LOWER_BOUND_NOTE : undefined}
              >
                {size ? formatDiskSize(size) : t("workspaces.disk.unavailable")}
              </span>
            </div>
          );
        })}
      </div>
      <div
        className={cn(
          "flex items-center gap-3 border-t border-border/60 py-2.5",
          SETTINGS_INSET_CLASS,
        )}
      >
        <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
          {t("workspaces.disk.note")}
          {oldest
            ? ` ${t("workspaces.disk.measured", { time: formatRelativeTimeLabel(oldest) })}`
            : ""}
        </p>
        <Button size="xs" variant="outline" disabled={measuring} onClick={remeasure}>
          <RefreshCwIcon className={cn("size-3", measuring && "animate-spin")} />
          {measuring ? t("workspaces.disk.measuring") : t("workspaces.disk.measureAgain")}
        </Button>
      </div>
    </Disclosure>
  );
}

/**
 * This project's override of the device's cleanup suggestions. The override
 * is the whole policy: until it is set the device setting applies, and it
 * can be reset back to it.
 */
function CleanupSuggestionSettings(props: { readonly member: SidebarProjectGroupMember }) {
  const { member } = props;
  const t = useTranslation(settingsProjectsMessages);
  const editor = useLifecycleSuggestionPolicyEditor({
    environmentId: member.environmentId,
    projectId: member.id,
  });
  const [open, setOpen] = useState(false);
  const { policy, devicePolicy, overridden } = editor;
  const busy = editor.saving || policy === null || devicePolicy === null;
  const fields = ["archiveInactiveThreadsDays", "removeArchivedCheckoutsDays"] as const;
  const hint = policy
    ? t(overridden ? "cleanup.hintProject" : "cleanup.hintDevice", {
        values: fields.map((field) => formatSuggestionDays(policy[field], t)).join(" / "),
      })
    : null;
  return (
    <Disclosure
      open={open}
      onToggle={() => setOpen((value) => !value)}
      label={t("cleanup.title")}
      hint={hint}
    >
      {fields.map((field) => {
        const copy = lifecycleSuggestionCopy(field, t);
        const days = policy?.[field] ?? null;
        const deviceDays = devicePolicy?.[field] ?? null;
        return (
          <SettingsRow
            key={field}
            title={copy.title}
            description={copy.description}
            control={
              <SettingsSelect
                ariaLabel={copy.ariaLabel}
                width="sm"
                disabled={busy}
                value={overridden ? suggestionDaysValue(days) : "device"}
                onValueChange={(value) => {
                  if (value === "device") return;
                  void editor.setField(field, parseSuggestionDays(value));
                }}
                options={[
                  ...(overridden
                    ? []
                    : [
                        {
                          value: "device",
                          label: t("cleanup.deviceOption", {
                            days: formatSuggestionDays(deviceDays, t),
                          }),
                        },
                      ]),
                  ...suggestionDayOptions(days, t),
                ]}
              />
            }
          />
        );
      })}
      {overridden ? (
        <SettingsRow
          title={t("workspaces.followDevice.title")}
          description={t("workspaces.followDevice.description")}
          control={
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void editor.save(null)}
            >
              {t("workspaces.followDevice.action")}
            </Button>
          }
        />
      ) : null}
    </Disclosure>
  );
}

/**
 * The checkout's workspaces, in brief: how many there are, how many need care
 * and how much disk they take, with the map one click away (it shows them across every device, with
 * their threads and automations, and reviews checkout changes in place).
 * Cleanup suggestions and their timing stay here, with the other settings.
 */
export function ProjectWorkspacesSection({ member, canEdit, canManageNode }: ProjectSectionProps) {
  // Uncompiled on purpose: Babel's React Compiler never compiled this function
  // (it bails on a ternary inside a logical test). Oxc can, but its render
  // reads have not been audited for purity yet. Remove after that audit.
  "use no memo";
  const t = useTranslation(settingsProjectsMessages);
  const { nav } = useProjectsPage();
  const ref = useMemo(() => scopeProjectRef(member.environmentId, member.id), [member]);
  const threads = useStore(useShallow((state) => selectSidebarThreadsForProjectRef(state, ref)));
  const shownThreads = useThreadsVisibleWhileSharing(threads);
  const hiddenThreadIds = useMemo(() => {
    const shown = new Set(shownThreads);
    return new Set(threads.flatMap((thread) => (shown.has(thread) ? [] : [thread.id])));
  }, [shownThreads, threads]);
  const records = useStore(useShallow((state) => selectSidebarWorktreesForProjectRef(state, ref)));
  // A deleted workspace only remains as its kept conversations' provenance.
  const worktrees = useMemo(
    () => records.filter((worktree) => !isWorkspaceDeleted(worktree)),
    [records],
  );
  const listCapability = useHostedRpcCapability(
    WS_METHODS.lifecycleListWorkspaces,
    member.environmentId,
  );
  const suggestionsCapability = useHostedRpcCapability(
    WS_METHODS.lifecycleSuggestions,
    member.environmentId,
  );
  const applyCapability = useHostedRpcCapability(
    WS_METHODS.lifecycleApplyWorkspace,
    member.environmentId,
  );
  const signature = useMemo(() => workspaceInspectionSignature(worktrees), [worktrees]);
  const { inspection, reinspect } = useProjectWorkspaceInspection({
    environmentId: member.environmentId,
    projectId: member.id,
    signature,
    enabled: listCapability.allowed,
    suggestionsEnabled: suggestionsCapability.allowed,
  });
  const canMutate = canEdit && applyCapability.allowed;
  const { handleNewThread } = useNewThreadHandler();

  const live = worktrees.filter((worktree) => worktree.archivedAt == null).length;
  const archived = worktrees.length - live;
  const needsCare =
    inspection.status === "ready"
      ? inspection.summaries.filter(
          (summary) =>
            !summary.archivedAt && workspaceFacts(summary).some((fact) => fact.tone === "warning"),
        ).length
      : null;
  const threadIds = useMemo(() => threads.map((thread) => thread.id), [threads]);
  const threadWorktreeIds = useMemo(
    () =>
      new Map(
        threads.flatMap((thread) => (thread.worktreeId ? [[thread.id, thread.worktreeId]] : [])),
      ),
    [threads],
  );

  return (
    <ProjectSection
      section="workspaces"
      description={t("workspaces.description")}
      action={
        <Button
          size="sm"
          variant="outline"
          disabled={!canEdit}
          onClick={() => void handleNewThread(ref, { envMode: "worktree", worktreePath: null })}
        >
          <GitBranchIcon className="size-3.5" />
          {t("workspaces.newWorktree")}
        </Button>
      }
    >
      <SettingsRow
        title={live === 0 ? t("workspaces.none") : t("workspaces.count", { count: live })}
        description={
          [
            archived ? t("workspaces.archivedCount", { count: archived }) : null,
            needsCare ? t("workspaces.needsCare", { count: needsCare }) : null,
            inspection.status === "error" ? inspection.message : null,
          ]
            .filter(Boolean)
            .join(" · ") || t("workspaces.emptyDescription")
        }
      />
      <DiskUsageBreakdown member={member} worktrees={worktrees} inspection={inspection} />
      <WorkspaceSuggestions
        member={member}
        inspection={inspection}
        threadIds={threadIds}
        threadWorktreeIds={threadWorktreeIds}
        hiddenThreadIds={hiddenThreadIds}
        canMutate={canMutate}
        onReviewDelete={(worktreeId) => nav.openWorkspaceReview(worktreeId, "delete-workspace")}
        onArchived={reinspect}
      />
      {canManageNode ? (
        <ProjectNodeSettingsScope environmentId={member.environmentId}>
          <CleanupSuggestionSettings member={member} />
        </ProjectNodeSettingsScope>
      ) : null}
    </ProjectSection>
  );
}
