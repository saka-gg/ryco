import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type DatabaseStorageReport,
  type EnvironmentId,
  type ServerSettingsPatch,
  type StorageRetentionPolicy,
  DEFAULT_STORAGE_RETENTION_POLICY,
} from "@ryco/contracts";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import { createStorageManagementController } from "@ryco/client-runtime/state/storage";
import { resolveStorageRetentionPolicy } from "@ryco/shared/storageRetention";
import { usePrimaryEnvironmentId } from "../../environments/primary/context";
import { useServerConfig } from "../../rpc/serverState";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { isNodeSettingsTargetReadOnly } from "./settingsSections.logic";
import {
  readEnvironmentConnection,
  updateEnvironmentServerSettings,
} from "../../environments/runtime";
import { CheckIcon, CopyIcon, HardDriveIcon } from "lucide-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import {
  SETTINGS_INSET_CLASS,
  SettingResetButton,
  SettingsBlock,
  SettingsEmpty,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { saveSharedSetting, useSharedSettingWriter } from "./sharedSettings/SharedSettingRow";
import { SettingsSelect } from "./SettingsSelect";
import { errorMessage } from "~/lib/errorMessage";

type DataTranslator = Translator<typeof settingsDataMessages.source>;
type SizeStatus = "complete" | "bounded" | "unknown";

const SIZE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

interface StorageText {
  readonly t: DataTranslator;
  readonly formatters: LocaleFormatters;
  /** A measured size as `formatStorageSize` words it, in the reader's language. */
  readonly size: (bytes: number | null, status: SizeStatus) => string;
  readonly bytes: (bytes: number) => string;
}

function useStorageText(): StorageText {
  const t = useTranslation(settingsDataMessages);
  const formatters = useLocaleFormatters();
  const size = (bytes: number | null, status: SizeStatus) => {
    if (bytes === null || status === "unknown") return t("storage.sizeUnavailable");
    const unit = Math.min(Math.floor(Math.log2(Math.max(1, bytes)) / 10), SIZE_UNITS.length - 1);
    const digits = unit === 0 ? 0 : 1;
    const amount = formatters.number(bytes / 1024 ** unit, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    const value = `${amount} ${SIZE_UNITS[unit]}`;
    return status === "bounded" ? t("storage.sizeAtLeast", { size: value }) : value;
  };
  return { t, formatters, size, bytes: (bytes) => size(bytes, "complete") };
}

/** Node storage is separate from client/device cache and never appears in the frozen phone tier. */
export function StorageSettings() {
  const config = useServerConfig();
  const target = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const environmentId = target?.environmentId ?? config?.environment.environmentId;
  return (
    <StorageEditor
      key={environmentId ?? "offline"}
      environmentId={environmentId}
      disabled={
        !config ||
        config.environment.capabilities.storageManagement !== true ||
        isNodeSettingsTargetReadOnly(scope, target)
      }
    />
  );
}

function StorageEditor({
  environmentId,
  disabled,
}: {
  environmentId: EnvironmentId | undefined;
  disabled: boolean;
}) {
  const config = useServerConfig();
  const text = useStorageText();
  const { t, formatters } = text;
  const controller = useMemo(
    () =>
      createStorageManagementController({
        readClient: () =>
          environmentId ? (readEnvironmentConnection(environmentId)?.client ?? null) : null,
      }),
    [environmentId],
  );
  useLayoutEffect(() => {
    controller.setReady(!disabled);
  }, [controller, disabled]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [projectId, setProjectId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState("");
  const [enableApproval, setEnableApproval] = useState<StorageRetentionPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const sharedRetention = useSharedSettingWriter("storageRetention");
  const settings = config?.settings;
  const policy = settings
    ? resolveStorageRetentionPolicy(settings, projectId || null)
    : DEFAULT_STORAGE_RETENTION_POLICY;
  const projects = state.snapshot?.entries.filter((entry) => entry.category === "repository") ?? [];
  const busy = disabled || saving || state.busy;
  async function save(next: StorageRetentionPolicy | null) {
    if (busy || !environmentId || (!projectId && !next)) return;
    setSaving(true);
    setSaveError(null);
    controller.invalidatePreview();
    setSelected([]);
    setEnableApproval(null);
    try {
      if (projectId) {
        const patch: ServerSettingsPatch = { projectStorageRetention: { [projectId]: next } };
        await updateEnvironmentServerSettings(environmentId, patch);
      } else if (next !== null) {
        // The device policy is shared across devices; a project's policy stays here.
        await saveSharedSetting(sharedRetention.save, next);
      }
    } catch (cause) {
      setSaveError(errorMessage(cause, t("storage.saveFailed")));
    } finally {
      setSaving(false);
    }
  }
  const retentionScopeLabel =
    projectId && !settings?.projectStorageRetention[projectId]
      ? t("retention.inherits")
      : projectId
        ? t("retention.project")
        : t("retention.device");
  const retentionOptions = (field: "completedWorktreeDays" | "temporaryDataDays") => {
    const current = policy[field];
    const days = [1, 7, 30, 90, 365];
    if (current !== null && !days.includes(current)) days.push(current);
    return [
      { value: "forever", label: t("retention.forever") },
      ...days
        .toSorted((a, b) => a - b)
        .map((value) => ({ value: String(value), label: t("retention.days", { count: value }) })),
    ];
  };
  const visibleEntries =
    state.snapshot?.entries.filter((entry) => !projectId || entry.projectId === projectId) ?? [];
  const visibleError = state.error ?? saveError;
  return (
    <SettingsSection
      title={t("storage.title")}
      owner="node"
      description={t("storage.description")}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setSelected([]);
            setConfirmation("");
            void controller.scan();
          }}
        >
          <HardDriveIcon />
          {state.busy
            ? t("storage.working")
            : state.snapshot
              ? t("storage.rescan")
              : t("storage.scan")}
        </Button>
      }
    >
      {!state.snapshot ? (
        <SettingsEmpty
          icon={<HardDriveIcon />}
          title={t("storage.notScannedTitle")}
          description={t("storage.notScannedDescription")}
          className="py-8"
        />
      ) : (
        <>
          <SettingsRow
            title={t("retention.title")}
            description={t("retention.description")}
            status={
              projectId ? (
                retentionScopeLabel
              ) : (
                <>
                  <span className="block">{retentionScopeLabel}</span>
                  {sharedRetention.status}
                </>
              )
            }
            resetAction={
              projectId && settings?.projectStorageRetention[projectId] ? (
                <SettingResetButton
                  label={t("retention.resetName")}
                  tooltip={t("retention.resetTooltip")}
                  ariaLabel={t("retention.resetLabel")}
                  disabled={busy}
                  onClick={() => void save(null)}
                />
              ) : null
            }
            control={
              <SettingsSelect
                ariaLabel={t("retention.scopeLabel")}
                value={projectId || "device"}
                disabled={busy}
                onValueChange={(value) => {
                  setProjectId(value === "device" ? "" : value);
                  setEnableApproval(null);
                  setSelected([]);
                  setConfirmation("");
                  controller.invalidatePreview();
                }}
                options={[
                  { value: "device", label: t("retention.allProjects") },
                  ...projects.map((entry) => ({ value: entry.projectId!, label: entry.label })),
                ]}
              />
            }
          />
          <SettingsRow
            title={t("cleanup.title")}
            description={t("cleanup.description")}
            control={
              <Switch
                aria-label={t("cleanup.switchLabel")}
                checked={policy.automatic}
                disabled={busy}
                onCheckedChange={(checked) => {
                  if (checked)
                    setEnableApproval({
                      ...policy,
                      automatic: true,
                      completedWorktreeDays: policy.completedWorktreeDays ?? 30,
                    });
                  else void save({ ...policy, automatic: false });
                }}
              />
            }
          >
            {enableApproval ? (
              <div role="alertdialog" aria-label={t("cleanup.enableLabel")}>
                <SettingsNotice
                  tone="warning"
                  title={
                    projectId ? t("cleanup.enableProjectTitle") : t("cleanup.enableDeviceTitle")
                  }
                  action={
                    <div className="flex gap-2">
                      <Button size="xs" variant="ghost" onClick={() => setEnableApproval(null)}>
                        {t("cleanup.cancel")}
                      </Button>
                      <Button size="xs" disabled={busy} onClick={() => void save(enableApproval)}>
                        {t("cleanup.enable")}
                      </Button>
                    </div>
                  }
                >
                  {t("cleanup.enableNotice", { count: enableApproval.completedWorktreeDays ?? 30 })}
                </SettingsNotice>
              </div>
            ) : null}
          </SettingsRow>
          {(["completedWorktreeDays", "temporaryDataDays"] as const).map((field) => (
            <SettingsRow
              key={field}
              title={
                field === "completedWorktreeDays"
                  ? t("keep.completedTitle")
                  : t("keep.temporaryTitle")
              }
              description={
                field === "completedWorktreeDays"
                  ? t("keep.completedDescription")
                  : t("keep.temporaryDescription")
              }
              control={
                <SettingsSelect
                  ariaLabel={
                    field === "completedWorktreeDays"
                      ? t("keep.completedLabel")
                      : t("keep.temporaryLabel")
                  }
                  width="sm"
                  disabled={busy}
                  value={policy[field] === null ? "forever" : String(policy[field])}
                  onValueChange={(value) => {
                    void save({ ...policy, [field]: value === "forever" ? null : Number(value) });
                  }}
                  options={retentionOptions(field)}
                />
              }
            />
          ))}
          <SettingsBlock className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <p className="text-xs text-muted-foreground">
              {t("scan.scannedAt", { date: formatters.date(state.snapshot.scannedAt, "dateTime") })}
              {state.snapshot.truncated ? ` · ${t("scan.truncated")}` : ""}
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !selected.length}
              onClick={() => {
                setConfirmation("");
                void controller.preview(selected);
              }}
            >
              {t("scan.preview", { count: selected.length })}
            </Button>
          </SettingsBlock>
          <SettingsBlock flush>
            <ul className="max-h-96 divide-y divide-border/60 overflow-y-auto">
              {visibleEntries.map((entry) => {
                const size = text.size(entry.bytes, entry.sizeStatus);
                const category = t(`category.${entry.category}`);
                return (
                  <li
                    key={entry.id}
                    className={cn("flex items-start gap-3 py-3", SETTINGS_INSET_CLASS)}
                  >
                    <Checkbox
                      className="mt-0.5"
                      aria-label={`${entry.label} · ${category} · ${size}`}
                      disabled={busy || !entry.eligible}
                      checked={selected.includes(entry.id)}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked === true
                            ? [...current, entry.id].slice(0, 20)
                            : current.filter((id) => id !== entry.id),
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <p className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                          {entry.label}
                        </span>
                        <Badge variant="outline" size="sm" className="capitalize">
                          {category}
                        </Badge>
                      </p>
                      {entry.path ? (
                        <p className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
                          {entry.path}
                        </p>
                      ) : null}
                      <p className="mt-0.5 text-xs text-muted-foreground">{entry.reason}</p>
                    </div>
                    <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">
                      {size}
                    </span>
                  </li>
                );
              })}
            </ul>
            {state.snapshot.nextCursor ? (
              <div className={cn("border-t border-border/60 py-2.5", SETTINGS_INSET_CLASS)}>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setSelected([]);
                    void controller.scan(undefined, state.snapshot!.nextCursor!);
                  }}
                >
                  {t("scan.nextPage")}
                </Button>
              </div>
            ) : null}
          </SettingsBlock>
          {state.snapshot.history.length > 0 ? (
            <SettingsBlock>
              <Collapsible>
                <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-foreground">
                  {t("history.title")}
                  <span className="font-normal text-muted-foreground">
                    {t("history.samples", { count: state.snapshot.history.length })}
                  </span>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <ul className="mt-2 space-y-1">
                    {state.snapshot.history
                      .filter((sample) => !projectId || sample.projectId === projectId)
                      .map((sample) => (
                        <li
                          className="flex flex-wrap gap-x-2 text-xs text-muted-foreground"
                          key={`${sample.projectId ?? "node"}:${sample.sampledAt}`}
                        >
                          <span>{formatters.date(sample.sampledAt, "dateTime")}</span>
                          <span className="text-foreground">
                            {projects.find((entry) => entry.projectId === sample.projectId)
                              ?.label ?? t("history.deviceData")}
                          </span>
                          <span className="tabular-nums">
                            {text.size(
                              sample.measuredBytes,
                              sample.incompleteEntries ? "bounded" : "complete",
                            )}
                          </span>
                          {sample.incompleteEntries ? (
                            <span>
                              {t("history.incomplete", { count: sample.incompleteEntries })}
                            </span>
                          ) : null}
                        </li>
                      ))}
                  </ul>
                </CollapsiblePanel>
              </Collapsible>
            </SettingsBlock>
          ) : null}
          {state.snapshot.database ? (
            <DatabaseStorageRows
              database={state.snapshot.database}
              busy={busy}
              onRemoveBackup={(name) => void controller.removeDatabaseBackup(name)}
              compaction={
                state.snapshot.database.oneClickCompaction === true ? (
                  <DatabaseCompactionRow
                    database={state.snapshot.database}
                    controller={controller}
                    environmentId={environmentId}
                    disabled={disabled}
                  />
                ) : null
              }
            />
          ) : null}
        </>
      )}
      {state.preview ? (
        <SettingsBlock>
          <div role="alertdialog" aria-label={t("confirm.label")}>
            <SettingsNotice tone="error" title={t("confirm.title")}>
              <p>{t("confirm.irreversible")}</p>
              <ul className="my-2 space-y-0.5">
                {state.preview.entries.map((entry) => (
                  <li className="break-all font-mono text-[11px] text-foreground" key={entry.id}>
                    {entry.path} · {text.size(entry.bytes, entry.sizeStatus)}
                  </li>
                ))}
              </ul>
              <p>
                {t("confirm.expires", {
                  time: formatters.date(state.preview.expiresAt, "timeWithSeconds"),
                })}
              </p>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <Input
                  size="sm"
                  aria-label={t("confirm.inputLabel")}
                  placeholder={t("confirm.inputPlaceholder")}
                  value={confirmation}
                  className="sm:max-w-56"
                  onChange={(event) => setConfirmation(event.target.value)}
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      controller.invalidatePreview();
                      setSelected([]);
                    }}
                  >
                    {t("confirm.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy || confirmation !== "DELETE"}
                    onClick={() => {
                      void controller.execute(true);
                    }}
                  >
                    {t("confirm.delete")}
                  </Button>
                </div>
              </div>
            </SettingsNotice>
          </div>
        </SettingsBlock>
      ) : null}
      {state.result?.results.length || visibleError ? (
        <SettingsBlock className="flex flex-col gap-2">
          {state.result?.results.map((result) => (
            <p role="status" key={result.id} className="text-xs text-muted-foreground">
              <span className="font-medium capitalize text-foreground">
                {t(`result.${result.status}`)}
              </span>
              : {result.detail}
            </p>
          ))}
          {visibleError ? (
            <SettingsNotice tone="error" role="alert">
              {visibleError}
            </SettingsNotice>
          ) : null}
        </SettingsBlock>
      ) : null}
    </SettingsSection>
  );
}

function compactionStatus(
  { t, formatters, bytes }: StorageText,
  compaction: DatabaseStorageReport["compaction"],
): string {
  const removed =
    compaction.removedEvents > 0
      ? t("compaction.removed", {
          count: compaction.removedEvents,
          size: bytes(compaction.removedBytes),
        })
      : t("compaction.nothingRemoved");
  if (!compaction.enabled) return t("compaction.off", { removed });
  if (compaction.lastPassCompletedAt === null)
    return compaction.compactedThroughSequence > 0
      ? t("compaction.firstPassRunning", { removed })
      : t("compaction.notRun");
  const date = formatters.date(compaction.lastPassCompletedAt, "dateTime");
  if (compaction.caughtUp) return t("compaction.upToDate", { removed, date });
  const examined =
    compaction.headSequence > 0
      ? Math.floor((compaction.compactedThroughSequence / compaction.headSequence) * 100)
      : 0;
  return t("compaction.catchingUp", {
    removed,
    percent: formatters.percent(examined / 100, { maximumFractionDigits: 0 }),
    date,
  });
}

/**
 * The node's database, from the last scan, inside the storage card. Kept in this module: it is
 * part of the lazy settings chunk, so the app shell's static graph does not grow.
 */
function DatabaseStorageRows({
  database,
  busy,
  onRemoveBackup,
  compaction,
}: {
  database: DatabaseStorageReport;
  busy: boolean;
  onRemoveBackup: (name: string) => void;
  /** The one-click compaction row, on nodes that offer it (it replaces the doctor command). */
  compaction: React.ReactNode;
}) {
  const text = useStorageText();
  const { t, bytes: formatBytes } = text;
  const value = (shown: string) => (
    <span className="text-xs tabular-nums text-muted-foreground">{shown}</span>
  );
  const shrinking = database.autoVacuum !== "none";
  return (
    <>
      <SettingsBlock className="pt-4 pb-1">
        <h3 className="text-[13px] font-semibold text-foreground">{t("database.title")}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("database.description")}</p>
      </SettingsBlock>
      <SettingsRow
        title={t("database.fileTitle")}
        description={
          // The log's file size, not pending writes: SQLite keeps the file after merging it.
          database.walBytes > 0
            ? t("database.fileWithWal", { size: formatBytes(database.walBytes) })
            : t("database.fileNoWal")
        }
        control={value(formatBytes(database.fileBytes + database.walBytes))}
      />
      <SettingsRow
        title={t("database.freeTitle")}
        description={t("database.freeDescription")}
        control={value(formatBytes(database.freePages * database.pageSize))}
      />
      <SettingsRow
        title={t("database.shrinkTitle")}
        description={
          database.autoVacuum === "incremental"
            ? t("database.shrinkIncremental")
            : database.autoVacuum === "full"
              ? t("database.shrinkFull")
              : t("database.shrinkNone")
        }
        control={
          <Badge variant="outline" size="sm">
            {shrinking ? t("database.on") : t("database.off")}
          </Badge>
        }
      />
      <SettingsRow
        title={t("database.compactionTitle")}
        description={t("database.compactionDescription")}
        status={compactionStatus(text, database.compaction)}
      />
      <SettingsRow
        title={t("database.reclaimableTitle")}
        description={
          database.compaction.estimatedCompactableBytes === null
            ? t("database.reclaimableUnknown")
            : t("database.reclaimableEstimate", {
                size: formatBytes(database.compaction.estimatedCompactableBytes),
              })
        }
        control={value(formatBytes(database.reclaimableBytes))}
      />
      {compaction ??
        (database.doctor?.recommended ? <DatabaseDoctorRow database={database} /> : null)}
      {database.backups && database.backups.length > 0 ? (
        <DatabaseBackupRows backups={database.backups} busy={busy} onRemove={onRemoveBackup} />
      ) : null}
    </>
  );
}

const schemaLabel = (schema: number) => `v${String(schema).padStart(3, "0")}`;

/**
 * The database's backups, each removable by the owner's click (with a confirm step); the node
 * never removes them for that reason on its own. Only nodes that list them can remove them.
 */
function DatabaseBackupRows({
  backups,
  busy,
  onRemove,
}: {
  backups: NonNullable<DatabaseStorageReport["backups"]>;
  busy: boolean;
  onRemove: (name: string) => void;
}) {
  const { t, formatters, bytes: formatBytes } = useStorageText();
  const [confirming, setConfirming] = useState<string | null>(null);
  const total = backups.reduce((sum, backup) => sum + backup.bytes, 0);
  return (
    <>
      <SettingsRow
        title={t("backup.title")}
        description={t("backup.description")}
        control={
          <span className="text-xs tabular-nums text-muted-foreground">{formatBytes(total)}</span>
        }
      />
      {backups.map((backup) => {
        const createdAt = formatters.date(backup.createdAt, "dateTime");
        return (
          <SettingsRow
            key={backup.name}
            title={
              backup.kind === "manual"
                ? t("backup.manual", { schema: schemaLabel(backup.fromSchema) })
                : t("backup.beforeUpgrade", {
                    from: schemaLabel(backup.fromSchema),
                    to: schemaLabel(backup.toSchema ?? backup.fromSchema),
                  })
            }
            description={[
              createdAt,
              formatBytes(backup.bytes),
              backup.newest ? t("backup.newest") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            control={
              confirming === backup.name ? (
                <span className="flex gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => setConfirming(null)}>
                    {t("backup.keep")}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => {
                      setConfirming(null);
                      onRemove(backup.name);
                    }}
                  >
                    {t("backup.removeConfirm")}
                  </Button>
                </span>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  aria-label={t("backup.removeLabel", { date: createdAt })}
                  onClick={() => setConfirming(backup.name)}
                >
                  {t("backup.remove")}
                </Button>
              )
            }
          />
        );
      })}
    </>
  );
}

/**
 * The offline repair, suggested when the file could shrink a lot but never shrinks by itself.
 * The node names the command: `ryco doctor --apply` for a CLI node, the CLI of the desktop app's
 * own version through npx for the desktop app (which the CLI cannot stop).
 */
function DatabaseDoctorRow({ database }: { database: DatabaseStorageReport }) {
  const { t, bytes: formatBytes } = useStorageText();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const command = database.doctor?.command ?? null;
  const desktop = command?.startsWith("npx ") === true;
  const size = formatBytes(database.reclaimableBytes);
  return (
    <SettingsRow
      title={t("doctor.title")}
      description={
        command === null
          ? t("doctor.dev", { size })
          : desktop
            ? t("doctor.desktop", { size })
            : t("doctor.cli", { size })
      }
      control={
        command === null ? null : (
          <Button size="xs" variant="outline" onClick={() => copyToClipboard(command)}>
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            {isCopied ? t("doctor.copied") : t("doctor.copy")}
          </Button>
        )
      }
    >
      {command === null ? null : (
        <p
          data-testid="database-doctor-command"
          className="font-mono text-[13px] break-all select-all"
        >
          {command}
        </p>
      )}
    </SettingsRow>
  );
}

type StorageController = ReturnType<typeof createStorageManagementController>;
type CompactionStatus = NonNullable<Awaited<ReturnType<StorageController["readCompactionStatus"]>>>;
type DesktopCompactionState = Awaited<
  ReturnType<NonNullable<NonNullable<Window["desktopBridge"]>["databaseCompaction"]>["getState"]>
>;

/** While waiting for the node to idle, it is asked again this often. */
const COMPACTION_IDLE_POLL_MS = 15_000;

const RUN_STATUSES = new Set([
  "running",
  "repaired",
  "compacted",
  "already-compact",
  "refused",
  "failed",
  "cancelled",
] as const);
type RunStatus = typeof RUN_STATUSES extends Set<infer Status> ? Status : never;

const isRunStatus = (status: string): status is RunStatus => RUN_STATUSES.has(status as RunStatus);

function describeRun(
  { t, bytes: formatBytes }: StorageText,
  run: {
    readonly status: string;
    readonly message: string;
    readonly beforeBytes: number | null;
    readonly afterBytes: number | null;
    readonly downtimeMs: number | null;
  },
): string {
  // The doctor's own message already names the sizes when it shrank the file.
  const sizes =
    run.beforeBytes !== null && run.afterBytes !== null && !run.message.includes("→")
      ? `${formatBytes(run.beforeBytes)} → ${formatBytes(run.afterBytes)}.`
      : null;
  const downtime =
    run.downtimeMs !== null
      ? t("run.downtime", { seconds: Math.round(run.downtimeMs / 1000) })
      : null;
  const status = isRunStatus(run.status) ? t(`run.status.${run.status}`) : run.status;
  return [t("run.line", { status, message: run.message }), sizes, downtime]
    .filter(Boolean)
    .join(" ");
}

/**
 * One-click compaction: the doctor's copy-and-swap while the server is stopped. The desktop app
 * runs it for its own server (with progress and Cancel until the swap); a background-service node
 * runs it detached and restarts. Offered above the doctor's threshold, and only while nothing
 * would be cut off; otherwise it waits for the node to idle, while this view stays open.
 */
function DatabaseCompactionRow({
  database,
  controller,
  environmentId,
  disabled,
}: {
  database: DatabaseStorageReport;
  controller: StorageController;
  environmentId: EnvironmentId | undefined;
  disabled: boolean;
}) {
  const text = useStorageText();
  const { t } = text;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const bridge =
    environmentId !== undefined && environmentId === primaryEnvironmentId
      ? window.desktopBridge?.databaseCompaction
      : undefined;
  const [status, setStatus] = useState<CompactionStatus | null>(null);
  const [desktop, setDesktop] = useState<DesktopCompactionState>({ phase: "idle" });
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void controller.readCompactionStatus().then((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
    };
  }, [controller]);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.getState().then((next) => {
      if (live) setDesktop(next);
    });
    const unsubscribe = bridge.onState((next) => {
      setDesktop(next);
      // The file changed: the sizes and the offer above come from a scan that is now stale.
      // A moment later, once the window reconnected to the restarted server.
      if (next.phase === "finished") setTimeout(() => void controller.scan(), 2_000);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [bridge, controller]);

  const runner = status?.runner ?? "none";
  const canRun = runner === "service" || (runner === "desktop" && bridge !== undefined);

  const start = async () => {
    const fresh = await controller.readCompactionStatus();
    setStatus(fresh);
    if (fresh === null) {
      setMessage(t("compact.unreachable"));
      return;
    }
    if (fresh.busy.length > 0) {
      setWaiting(true);
      return;
    }
    setWaiting(false);
    if (fresh.runner === "desktop" && bridge) {
      setDesktop(await bridge.start());
      return;
    }
    const started = await controller.startServiceCompaction().catch(() => null);
    setMessage(started?.detail ?? t("compact.startFailed"));
  };

  // Waiting for the node to idle: ask again until nothing would be cut off, then start.
  const retryStart = useEffectEvent(() => void start());
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(retryStart, COMPACTION_IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  const running = desktop.phase === "running";
  const finished = desktop.phase === "finished" ? desktop : null;
  const lastRun = finished ?? status?.lastRun ?? null;
  if (!database.doctor?.recommended && !running && lastRun === null) return null;

  const description = running
    ? [desktop.text, desktop.detail, desktop.cancellable ? null : t("compact.finishing")]
        .filter(Boolean)
        .join(" · ")
    : waiting
      ? t("compact.waiting", { busy: status?.busy.join(" ") ?? "" })
      : !database.doctor?.recommended
        ? t("compact.compact")
        : canRun
          ? t("compact.offer", { size: text.bytes(database.reclaimableBytes) })
          : runner === "none" && status !== null
            ? t("compact.runDoctor")
            : t("compact.checking");
  return (
    <SettingsRow
      title={t("compact.title")}
      description={description}
      status={
        message ??
        (lastRun !== null && !running
          ? t("compact.lastRun", { run: describeRun(text, lastRun) })
          : undefined)
      }
      control={
        running ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!desktop.cancellable}
            onClick={() => void bridge?.cancel()}
          >
            {t("compact.cancel")}
          </Button>
        ) : waiting ? (
          <Button size="xs" variant="outline" onClick={() => setWaiting(false)}>
            {t("compact.stopWaiting")}
          </Button>
        ) : canRun && database.doctor?.recommended ? (
          <Button size="xs" variant="outline" disabled={disabled} onClick={() => void start()}>
            {t("compact.now")}
          </Button>
        ) : null
      }
    >
      {running && desktop.fraction !== null ? (
        <progress
          className="mt-2 w-full"
          max={1}
          value={desktop.fraction}
          aria-label={t("compact.progressLabel")}
        />
      ) : null}
      {runner === "none" && status !== null && database.doctor?.command ? (
        <p className="font-mono text-[13px] break-all select-all">{database.doctor.command}</p>
      ) : null}
    </SettingsRow>
  );
}
