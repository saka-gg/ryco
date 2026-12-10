import { projectSettingsDialogMessages } from "@ryco/client-runtime/i18n/messages/projectSettingsDialog";
import { AutomationsSummary } from "../automations/AutomationsSummary";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import {
  ExternalLinkIcon,
  FolderOpenIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS } from "@ryco/contracts";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveRepositoryProviderIcon } from "./sidebarProjectRemoteLink";
import { JiraProjectPicker } from "../atlassian/JiraProjectPicker";
import {
  ATLASSIAN_NONE_VALUE,
  useProjectAtlassianLinkForm,
} from "../atlassian/useProjectAtlassianLinkForm";
import { useTranslation } from "~/i18n";

// ---------------------------------------------------------------------------
// Navigation items
// ---------------------------------------------------------------------------

type ProjectSettingsSection = "general" | "location" | "atlassian" | "ai" | "automations";

const PROJECT_SETTINGS_NAV_ITEMS = [
  { id: "general", Icon: Settings2Icon },
  { id: "location", Icon: FolderOpenIcon },
  { id: "atlassian", Icon: SlidersHorizontalIcon },
  { id: "ai", Icon: SparklesIcon },
  { id: "automations", Icon: SparklesIcon },
] as const;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ProjectSettingsDialogProps {
  open: boolean;
  saving: boolean;
  target: SidebarProjectGroupMember | null;
  // General section
  title: string;
  customAvatarContentHash: string | null;
  projectAvatarUploadUnavailableReason: string | null;
  preferredRemoteName: string | null;
  // Location section
  workspaceRoot: string;
  // AI section
  customSystemPrompt: string;
  // Handlers
  onClose: () => void;
  onSave: () => void;
  onTitleChange: (value: string) => void;
  onWorkspaceRootChange: (value: string) => void;
  onCustomSystemPromptChange: (value: string) => void;
  onPreferredRemoteChange: (value: string | null) => void;
  onPickWorkspaceRoot: () => void;
  onOpenRemote: (member: SidebarProjectGroupMember, remoteName: string) => void;
  onUploadAvatar: (file: File) => Promise<void>;
  onRemoveAvatar: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// General section
// ---------------------------------------------------------------------------

function ProjectSettingsGeneralSection(props: {
  target: SidebarProjectGroupMember;
  title: string;
  customAvatarContentHash: string | null;
  projectAvatarUploadUnavailableReason: string | null;
  preferredRemoteName: string | null;
  onTitleChange: (value: string) => void;
  onPreferredRemoteChange: (value: string | null) => void;
  onUploadAvatar: (file: File) => Promise<void>;
  onRemoveAvatar: () => Promise<void>;
  onOpenRemote: (member: SidebarProjectGroupMember, remoteName: string) => void;
}) {
  const t = useTranslation(projectSettingsDialogMessages);
  const remotes = props.target.repositoryIdentity?.remotes ?? [];
  const autoRemoteName = props.target.repositoryIdentity?.locator.remoteName ?? null;
  const selectedRemoteName =
    props.preferredRemoteName && remotes.some((r) => r.name === props.preferredRemoteName)
      ? props.preferredRemoteName
      : null; // null means auto
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const triggerUpload = () => {
    if (!props.projectAvatarUploadUnavailableReason) fileInputRef.current?.click();
  };
  const handleFile = async (file: File) => {
    setUploading(true);
    try {
      await props.onUploadAvatar(file);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex items-start gap-4">
        <div className="relative flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-secondary text-muted-foreground shadow-xs">
          <ProjectFavicon
            environmentId={props.target.environmentId}
            cwd={props.target.cwd}
            projectId={props.target.id}
            customAvatarContentHash={props.customAvatarContentHash}
            fillContainer
          />
          {uploading ? (
            <div className="absolute inset-0 grid place-items-center bg-background/60 text-xs">
              …
            </div>
          ) : null}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-xs font-medium text-foreground">{t("general.image.title")}</div>
          <p className="text-[11px] text-muted-foreground">
            {props.projectAvatarUploadUnavailableReason
              ? props.projectAvatarUploadUnavailableReason
              : props.customAvatarContentHash
                ? t("general.image.formats")
                : t("general.image.autoDetected")}
          </p>
          <div className="flex gap-2 pt-1">
            <Button
              size="xs"
              variant="outline"
              onClick={triggerUpload}
              disabled={uploading || props.projectAvatarUploadUnavailableReason !== null}
              title={props.projectAvatarUploadUnavailableReason ?? undefined}
            >
              {t("general.image.upload")}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void props.onRemoveAvatar()}
              disabled={!props.customAvatarContentHash || uploading}
            >
              {t("general.image.remove")}
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            disabled={props.projectAvatarUploadUnavailableReason !== null}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleFile(file);
              event.target.value = "";
            }}
          />
        </div>
      </section>

      <section className="space-y-1.5">
        <label htmlFor="project-display-name" className="text-xs font-medium text-foreground">
          {t("general.displayName.label")}
        </label>
        <Input
          id="project-display-name"
          aria-label={t("general.displayName.ariaLabel")}
          value={props.title}
          onChange={(event) => props.onTitleChange(event.target.value)}
        />
      </section>

      {remotes.length > 0 ? (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-medium text-foreground">{t("general.remotes.title")}</div>
            {remotes.length > 1 ? (
              <span className="text-[11px] text-muted-foreground">
                {t("general.remotes.count", { count: remotes.length })}
              </span>
            ) : null}
          </div>
          {remotes.length > 1 ? (
            <p className="text-[11px] text-muted-foreground">{t("general.remotes.pickHint")}</p>
          ) : null}
          <div className="overflow-hidden rounded-lg border border-border/70">
            {remotes.length > 1 ? (
              <button
                type="button"
                onClick={() => props.onPreferredRemoteChange(null)}
                className={cn(
                  "flex w-full items-center gap-3 border-b border-border/70 px-3 py-2 text-left",
                  selectedRemoteName === null && "bg-accent/50",
                )}
              >
                <span
                  className={cn(
                    "grid size-4 shrink-0 place-items-center rounded-full border",
                    selectedRemoteName === null
                      ? "border-foreground"
                      : "border-muted-foreground/40",
                  )}
                  aria-hidden="true"
                >
                  {selectedRemoteName === null ? (
                    <span className="size-2 rounded-full bg-foreground" />
                  ) : null}
                </span>
                <span className="text-xs">
                  {autoRemoteName
                    ? t("general.remotes.autoCurrent", { remote: autoRemoteName })
                    : t("general.remotes.auto")}
                </span>
              </button>
            ) : null}
            {remotes.map((remote, index) => {
              const isSelected =
                selectedRemoteName === remote.name ||
                (selectedRemoteName === null &&
                  remote.name === autoRemoteName &&
                  remotes.length === 1);
              const ProviderIcon = resolveRepositoryProviderIcon(remote.provider ?? undefined);
              return (
                <div
                  key={remote.name}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2",
                    index > 0 || remotes.length > 1 ? "border-t border-border/70" : "",
                    isSelected && "bg-accent/50",
                  )}
                >
                  {remotes.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => props.onPreferredRemoteChange(remote.name)}
                      className="shrink-0"
                      aria-label={t("general.remotes.usePrimary", { remote: remote.name })}
                    >
                      <span
                        className={cn(
                          "grid size-4 place-items-center rounded-full border",
                          isSelected ? "border-foreground" : "border-muted-foreground/40",
                        )}
                      >
                        {isSelected ? <span className="size-2 rounded-full bg-foreground" /> : null}
                      </span>
                    </button>
                  ) : null}
                  <ProviderIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium">{remote.name}</span>
                      {isSelected && remotes.length > 1 ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t("general.remotes.primary")}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {remote.ownerRepo ?? remote.url}
                    </div>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => props.onOpenRemote(props.target, remote.name)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    {t("general.remotes.open")}
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Location section
// ---------------------------------------------------------------------------

function ProjectSettingsLocationSection(props: {
  workspaceRoot: string;
  projectId: string;
  onWorkspaceRootChange: (value: string) => void;
  onPickWorkspaceRoot: () => void;
  onSave: () => void;
}) {
  const t = useTranslation(projectSettingsDialogMessages);
  const worktreesPath = `~/.ryco/worktrees/${props.projectId}/`;
  return (
    <div className="space-y-6">
      <section className="space-y-1.5">
        <label htmlFor="project-root" className="text-xs font-medium text-foreground">
          {t("location.root.label")}
        </label>
        <p className="text-[11px] text-muted-foreground">{t("location.root.description")}</p>
        <div className="flex gap-2">
          <Input
            id="project-root"
            aria-label={t("location.root.label")}
            value={props.workspaceRoot}
            onChange={(event) => props.onWorkspaceRootChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                props.onSave();
              }
            }}
          />
          <Button variant="outline" onClick={props.onPickWorkspaceRoot}>
            <FolderOpenIcon className="size-4" />
            {t("location.root.browse")}
          </Button>
        </div>
      </section>

      <section className="space-y-1.5">
        <div className="text-xs font-medium text-foreground">{t("location.worktrees.title")}</div>
        <p className="text-[11px] text-muted-foreground">
          {t.rich("location.worktrees.description", {
            pattern: (
              <span key="pattern" className="font-mono">
                {/* oxlint-disable-next-line ryco/no-untranslated-text -- worktree name pattern */}
                {"<branch>__<word>"}
              </span>
            ),
            word: (
              <span key="word" className="font-mono">
                {/* oxlint-disable-next-line ryco/no-untranslated-text -- worktree name pattern */}
                {"<word>"}
              </span>
            ),
          })}
        </p>
        <div className="rounded-md border border-dashed border-border/70 bg-muted/20 px-3 py-2">
          <div className="truncate font-mono text-xs">{worktreesPath}</div>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AI section
// ---------------------------------------------------------------------------

function ProjectSettingsAiSection(props: {
  target: SidebarProjectGroupMember;
  customSystemPrompt: string;
  onCustomSystemPromptChange: (value: string) => void;
}) {
  const t = useTranslation(projectSettingsDialogMessages);
  const length = props.customSystemPrompt.length;
  const limit = PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS;
  const warnThreshold = Math.floor(limit * 0.9);
  const counterClass =
    length >= limit
      ? "text-destructive"
      : length >= warnThreshold
        ? "text-amber-600 dark:text-amber-400"
        : "text-muted-foreground";
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <label
          htmlFor="project-custom-system-prompt"
          className="text-xs font-medium text-foreground"
        >
          {t("ai.prompt.label")}
        </label>
        <p className="text-[11px] text-muted-foreground">{t("ai.prompt.description")}</p>
        <div className="relative">
          <Textarea
            id="project-custom-system-prompt"
            aria-label={t("ai.prompt.label")}
            value={props.customSystemPrompt}
            maxLength={limit}
            placeholder={t("ai.prompt.placeholder")}
            className="min-h-32 resize-y pr-20"
            onChange={(event) => props.onCustomSystemPromptChange(event.target.value)}
          />
          <span
            className={cn(
              "pointer-events-none absolute bottom-2 right-3 text-[11px]",
              counterClass,
            )}
          >
            {t("ai.prompt.counter", { length, limit })}
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Atlassian section
// ---------------------------------------------------------------------------

function ProjectAtlassianSettingsSection(props: { target: SidebarProjectGroupMember | null }) {
  const t = useTranslation(projectSettingsDialogMessages);
  const target = props.target;
  const form = useProjectAtlassianLinkForm({
    environmentId: target?.environmentId ?? null,
    projectId: target?.id ?? null,
    repositoryIdentity: target?.repositoryIdentity,
  });
  const { fields, setters, disabled, isLoading, jiraConnections, bitbucketConnections } = form;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              {t("atlassian.title")}
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{t("atlassian.description")}</p>
          </div>
        </div>
        {isLoading ? (
          <span className="text-[11px] text-muted-foreground">{t("atlassian.loading")}</span>
        ) : (
          <span className="rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {t("atlassian.projectDefaults")}
          </span>
        )}
      </div>

      <section className="space-y-3">
        <div className="text-xs font-medium text-foreground">{t("atlassian.connections")}</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              {t("atlassian.jiraConnection")}
            </label>
            <Select
              value={fields.jiraConnectionValue}
              onValueChange={(value) => {
                if (typeof value === "string") setters.setJiraConnectionValue(value);
              }}
            >
              <SelectTrigger size="sm" disabled={disabled}>
                <SelectValue placeholder={t("atlassian.jiraConnectionPlaceholder")} />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ATLASSIAN_NONE_VALUE}>{t("atlassian.notConfigured")}</SelectItem>
                {jiraConnections.map((item) => (
                  <SelectItem key={item.connectionId} value={item.connectionId}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              {t("atlassian.bitbucketConnection")}
            </label>
            <Select
              value={fields.bitbucketConnectionValue}
              onValueChange={(value) => {
                if (typeof value === "string") setters.setBitbucketConnectionValue(value);
              }}
            >
              <SelectTrigger size="sm" disabled={disabled}>
                <SelectValue placeholder={t("atlassian.bitbucketConnectionPlaceholder")} />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ATLASSIAN_NONE_VALUE}>{t("atlassian.notConfigured")}</SelectItem>
                {bitbucketConnections.map((item) => (
                  <SelectItem key={item.connectionId} value={item.connectionId}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-medium text-foreground">{t("atlassian.mapping")}</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ProjectSettingsField label={t("atlassian.jiraProjectKeys")}>
            <JiraProjectPicker
              environmentId={target?.environmentId ?? null}
              connectionId={form.selectedJiraConnectionId}
              siteUrl={form.selectedJiraSiteUrl}
              projectKeys={fields.jiraProjectKeys}
              disabled={disabled}
              onProjectKeysChange={setters.setJiraProjectKeys}
            />
            <Input
              size="sm"
              value={fields.jiraProjectKeys}
              disabled={disabled}
              // oxlint-disable-next-line ryco/no-untranslated-text -- sample Jira project keys
              placeholder="WEB, API"
              onChange={(event) => setters.setJiraProjectKeys(event.currentTarget.value)}
            />
          </ProjectSettingsField>
          <ProjectSettingsField label={t("atlassian.bitbucketWorkspace")}>
            <Input
              size="sm"
              value={fields.bitbucketWorkspace}
              disabled={disabled}
              // oxlint-disable-next-line ryco/no-untranslated-text -- sample Bitbucket workspace slug
              placeholder="workspace"
              onChange={(event) => setters.setBitbucketWorkspace(event.currentTarget.value)}
            />
          </ProjectSettingsField>
          <ProjectSettingsField label={t("atlassian.bitbucketRepoSlug")}>
            <Input
              size="sm"
              value={fields.bitbucketRepoSlug}
              disabled={disabled}
              // oxlint-disable-next-line ryco/no-untranslated-text -- sample Bitbucket repository slug
              placeholder="repo-slug"
              onChange={(event) => setters.setBitbucketRepoSlug(event.currentTarget.value)}
            />
          </ProjectSettingsField>
        </div>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-medium text-foreground">{t("atlassian.templates")}</div>
        <div className="grid gap-3">
          <ProjectSettingsField label={t("atlassian.defaultIssueType")}>
            <Input
              size="sm"
              value={fields.defaultIssueTypeName}
              disabled={disabled}
              placeholder={t("atlassian.defaultIssueTypePlaceholder")}
              onChange={(event) => setters.setDefaultIssueTypeName(event.currentTarget.value)}
            />
          </ProjectSettingsField>
          <ProjectSettingsField label={t("atlassian.branchTemplate")}>
            <Input
              size="sm"
              value={fields.branchNameTemplate}
              disabled={disabled}
              onChange={(event) => setters.setBranchNameTemplate(event.currentTarget.value)}
            />
          </ProjectSettingsField>
          <ProjectSettingsField label={t("atlassian.commitTemplate")}>
            <Input
              size="sm"
              value={fields.commitMessageTemplate}
              disabled={disabled}
              onChange={(event) => setters.setCommitMessageTemplate(event.currentTarget.value)}
            />
          </ProjectSettingsField>
          <ProjectSettingsField label={t("atlassian.pullRequestTitleTemplate")}>
            <Input
              size="sm"
              value={fields.pullRequestTitleTemplate}
              disabled={disabled}
              onChange={(event) => setters.setPullRequestTitleTemplate(event.currentTarget.value)}
            />
          </ProjectSettingsField>
        </div>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-medium text-foreground">{t("atlassian.automation")}</div>
        <div className="grid gap-2">
          <label className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs">
            <span>{t("atlassian.smartLinking")}</span>
            <Switch
              checked={fields.smartLinkingEnabled}
              disabled={disabled}
              onCheckedChange={(checked) => setters.setSmartLinkingEnabled(Boolean(checked))}
            />
          </label>
          <label className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs">
            <span>{t("atlassian.autoAttach")}</span>
            <Switch
              checked={fields.autoAttachWorkItems}
              disabled={disabled}
              onCheckedChange={(checked) => setters.setAutoAttachWorkItems(Boolean(checked))}
            />
          </label>
        </div>
      </section>

      <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-4">
        <p className="text-[11px] text-muted-foreground">{t("atlassian.tokensHint")}</p>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="destructive-outline"
            className="h-8"
            disabled={disabled || !form.jiraLinked}
            onClick={form.unlinkJira}
          >
            {form.unlinking ? t("atlassian.unlinking") : t("atlassian.unlinkJira")}
          </Button>
          <Button type="button" size="sm" className="h-8" disabled={disabled} onClick={form.save}>
            {form.saving ? t("atlassian.saving") : t("atlassian.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProjectSettingsField
// ---------------------------------------------------------------------------

function ProjectSettingsField(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-xs font-medium text-foreground">{props.label}</span>
      {props.children}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Main dialog
// ---------------------------------------------------------------------------

export function ProjectSettingsDialog(props: ProjectSettingsDialogProps) {
  const t = useTranslation(projectSettingsDialogMessages);
  const presentationTier = usePresentationTier();
  const [section, setSection] = useState<ProjectSettingsSection>("general");
  useEffect(() => {
    if (props.open) setSection("general");
  }, [props.open, props.target?.id]);
  const target = props.target;
  if (!target) return null;

  const headerSubtitle = target.environmentLabel
    ? `${target.name} · ${target.environmentLabel}`
    : target.name;
  const activeSectionIndex = Math.max(
    0,
    PROJECT_SETTINGS_NAV_ITEMS.findIndex((item) => item.id === section),
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        className="h-[min(70vh,620px)] max-w-[760px] overflow-hidden p-0 duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] data-ending-style:translate-y-4 data-starting-style:translate-y-4"
        bottomStickOnMobile={false}
        showCloseButton={true}
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
          <div className="min-w-0">
            <DialogTitle className="text-base font-semibold">{t("dialog.title")}</DialogTitle>
            <p className="truncate text-xs text-muted-foreground">{headerSubtitle}</p>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-row">
          <nav className="relative isolate flex w-12 shrink-0 flex-col gap-1 border-r border-border p-2 sm:w-48">
            <span
              className="pointer-events-none absolute top-2 right-2 left-2 z-0 h-9 rounded-md bg-accent transition-transform duration-[240ms] ease-out"
              style={{ transform: `translateY(${activeSectionIndex * 2.5}rem)` }}
              aria-hidden
            />
            {PROJECT_SETTINGS_NAV_ITEMS.filter(
              (item) => item.id !== "automations" || presentationTier !== "phone",
            ).map(({ id, Icon }) => {
              const isActive = section === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSection(id)}
                  className={cn(
                    "relative z-10 flex h-9 items-center gap-2.5 rounded-md px-2 text-left text-[13px] outline-hidden ring-ring transition-colors duration-150 focus-visible:ring-2",
                    isActive
                      ? "font-medium text-foreground"
                      : "text-muted-foreground/70 hover:text-foreground/80",
                  )}
                  aria-current={isActive ? "page" : undefined}
                >
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      isActive ? "text-foreground" : "text-muted-foreground/60",
                    )}
                  />
                  <span className="hidden truncate sm:inline">{t(`nav.${id}`)}</span>
                </button>
              );
            })}
          </nav>

          <ScrollArea className="min-h-0 flex-1 min-w-0">
            <div className="mx-auto max-w-[520px] px-6 py-6">
              {section === "general" ? (
                <ProjectSettingsGeneralSection
                  target={target}
                  title={props.title}
                  customAvatarContentHash={props.customAvatarContentHash}
                  projectAvatarUploadUnavailableReason={props.projectAvatarUploadUnavailableReason}
                  preferredRemoteName={props.preferredRemoteName}
                  onTitleChange={props.onTitleChange}
                  onPreferredRemoteChange={props.onPreferredRemoteChange}
                  onUploadAvatar={props.onUploadAvatar}
                  onRemoveAvatar={props.onRemoveAvatar}
                  onOpenRemote={props.onOpenRemote}
                />
              ) : section === "location" ? (
                <ProjectSettingsLocationSection
                  workspaceRoot={props.workspaceRoot}
                  projectId={target.id}
                  onWorkspaceRootChange={props.onWorkspaceRootChange}
                  onPickWorkspaceRoot={props.onPickWorkspaceRoot}
                  onSave={props.onSave}
                />
              ) : section === "automations" ? (
                <AutomationsSummary
                  environmentId={target.environmentId}
                  projectId={target.id}
                  onOpen={props.onClose}
                />
              ) : section === "atlassian" ? (
                <ProjectAtlassianSettingsSection target={target} />
              ) : (
                <ProjectSettingsAiSection
                  target={target}
                  customSystemPrompt={props.customSystemPrompt}
                  onCustomSystemPromptChange={props.onCustomSystemPromptChange}
                />
              )}
            </div>
          </ScrollArea>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button variant="outline" onClick={props.onClose}>
            {t("dialog.cancel")}
          </Button>
          {section === "atlassian" || section === "automations" ? null : (
            <Button onClick={props.onSave} disabled={props.saving}>
              {props.saving ? t("dialog.saving") : t("dialog.save")}
            </Button>
          )}
        </footer>
      </DialogPopup>
    </Dialog>
  );
}
