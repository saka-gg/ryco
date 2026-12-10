import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import type { DiagnosticsSnapshot, EnvironmentId } from "@ryco/contracts";
import { ClipboardCheckIcon, ClipboardCopyIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { APP_STAGE_LABEL, APP_VERSION } from "../../branding";
import {
  buildDiagnosticsBundle,
  hasPushSequenceGap,
  serializeDiagnosticsBundle,
} from "./DiagnosticsPanel.logic";
import {
  usePushSequenceMonitor,
  type PushSequenceEnvironmentState,
} from "../../diagnostics/pushSequenceMonitor";
import { resolveAndPersistPreferredEditor } from "../../editorPreferences";
import { isElectron } from "../../env";
import {
  readEnvironmentConnection,
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
  type SavedEnvironmentRecord,
  type SavedEnvironmentRuntimeState,
} from "../../environments/runtime";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useSettingsTarget } from "../../settingsTarget";
import { ensureLocalApi } from "../../localApi";
import {
  useServerAvailableEditors,
  useServerObservability,
  useServerProviders,
} from "../../rpc/serverState";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

const CONNECTION_STATE_DOT: Record<string, string> = {
  connected: "bg-success",
  connecting: "bg-warning",
  error: "bg-destructive",
  disconnected: "bg-muted-foreground/40",
};

const PROVIDER_STATE_DOT: Record<string, string> = {
  ready: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
  disabled: "bg-muted-foreground/40",
};

function StateDot({ className }: { className: string }) {
  return (
    <span className={cn("inline-block size-2 shrink-0 rounded-full", className)} aria-hidden />
  );
}

function pushSequenceSummary(
  t: Translator<typeof settingsDiagnosticsMessages.source>,
  state: PushSequenceEnvironmentState | null,
): string {
  if (!state) return t("push.none");
  return [
    t("push.last", { sequence: state.highestSequence ?? "—" }),
    t("push.events", { count: state.eventCount }),
    t("push.snapshots", { count: state.snapshotCount }),
    state.gapCount > 0 ? t("push.gaps", { count: state.gapCount }) : t("push.noGaps"),
  ].join(" · ");
}

interface EnvironmentRowProps {
  readonly environmentId: EnvironmentId;
  readonly record: SavedEnvironmentRecord | null;
  readonly runtime: SavedEnvironmentRuntimeState | null;
  readonly pushSequence: PushSequenceEnvironmentState | null;
}

function EnvironmentRow({ environmentId, record, runtime, pushSequence }: EnvironmentRowProps) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const connectionState = runtime?.connectionState ?? "disconnected";
  const label = record?.label ?? environmentId;
  const gap = hasPushSequenceGap(pushSequence);

  return (
    <SettingsRow
      title={
        <span className="inline-flex items-center gap-2">
          <StateDot className={CONNECTION_STATE_DOT[connectionState] ?? "bg-muted-foreground/40"} />
          {label}
        </span>
      }
      description={
        <span className="space-y-0.5">
          <span className="block">
            {[
              t("environment.ws", { state: connectionState }),
              runtime?.authState ? t("environment.auth", { state: runtime.authState }) : null,
              runtime?.role ?? null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className={cn("block", gap ? "text-warning" : "text-muted-foreground/70")}>
            {pushSequenceSummary(t, pushSequence)}
          </span>
          {runtime?.lastError ? (
            <span className="block break-all text-destructive">{runtime.lastError}</span>
          ) : null}
        </span>
      }
    />
  );
}

export function DiagnosticsSupportSections({
  snapshot,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const registryById = useSavedEnvironmentRegistryStore((state) => state.byId);
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const pushById = usePushSequenceMonitor((state) => state.byEnvironment);
  const target = useSettingsTarget();
  const primaryProviders = useServerProviders();
  const primaryObservability = useServerObservability();
  const primaryAvailableEditors = useServerAvailableEditors();
  const providers = useMemo(
    () => (target ? (target.serverConfig?.providers ?? []) : primaryProviders),
    [target, primaryProviders],
  );
  const observability =
    snapshot?.observability ??
    (target ? (target.serverConfig?.observability ?? null) : primaryObservability);
  const availableEditors = useMemo(
    () => (target ? (target.serverConfig?.availableEditors ?? []) : primaryAvailableEditors),
    [target, primaryAvailableEditors],
  );
  const localMetrics = snapshot?.performance?.local ?? null;

  const [isOpeningLogs, setIsOpeningLogs] = useState(false);

  const observabilityForBundle = useMemo(
    () =>
      observability
        ? {
            ...observability,
            ...(localMetrics ? { localMetrics } : {}),
          }
        : null,
    [localMetrics, observability],
  );

  const environmentIds = useMemo(() => {
    const ids = new Set<string>([
      ...Object.keys(registryById),
      ...Object.keys(runtimeById),
      ...Object.keys(pushById),
    ]);
    return [...ids].toSorted() as EnvironmentId[];
  }, [registryById, runtimeById, pushById]);

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: t("bundle.copied"),
        description: t("bundle.copiedDescription"),
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("bundle.copyFailed"),
          description: error.message,
        }),
      );
    },
  });

  const handleCopyBundle = useCallback(() => {
    const bundle = buildDiagnosticsBundle({
      generatedAt: new Date().toISOString(),
      app: {
        version: APP_VERSION,
        stage: APP_STAGE_LABEL,
        isElectron,
        userAgent: typeof navigator === "undefined" ? null : navigator.userAgent,
      },
      environments: environmentIds.map((environmentId) => ({
        environmentId,
        record: registryById[environmentId] ?? null,
        runtime: runtimeById[environmentId] ?? null,
        pushSequence: pushById[environmentId] ?? null,
      })),
      providers,
      observability: observabilityForBundle,
      performance: snapshot?.performance ?? null,
    });
    copyToClipboard(serializeDiagnosticsBundle(bundle), undefined);
  }, [
    copyToClipboard,
    environmentIds,
    observabilityForBundle,
    providers,
    pushById,
    registryById,
    runtimeById,
    snapshot?.performance,
  ]);

  const logsDirectoryPath = observability?.logsDirectoryPath ?? null;

  const handleOpenLogs = useCallback(() => {
    if (!logsDirectoryPath) return;
    setIsOpeningLogs(true);
    const editor = resolveAndPersistPreferredEditor(availableEditors ?? []);
    if (!editor) {
      setIsOpeningLogs(false);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("logs.openFailed"),
          description: t("logs.noEditors"),
        }),
      );
      return;
    }
    const openLogs = target
      ? (readEnvironmentConnection(target.environmentId)?.client.shell.openInEditor({
          cwd: logsDirectoryPath,
          editor,
        }) ?? Promise.reject(new Error(t("logs.disconnected"))))
      : ensureLocalApi().shell.openInEditor(logsDirectoryPath, editor);
    void openLogs
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("logs.openFailed"),
            description: errorMessage(error, t("logs.openFailedDescription")),
          }),
        );
      })
      .finally(() => {
        setIsOpeningLogs(false);
      });
  }, [availableEditors, logsDirectoryPath, t, target]);

  return (
    <>
      <SettingsSection
        title={t("support.title")}
        headerAction={
          <Button size="xs" variant="outline" onClick={handleCopyBundle}>
            {isCopied ? (
              <ClipboardCheckIcon className="size-3.5" />
            ) : (
              <ClipboardCopyIcon className="size-3.5" />
            )}
            {isCopied ? t("common.copied") : t("bundle.copy")}
          </Button>
        }
      >
        <SettingsRow
          title={t("support.application")}
          description={t(isElectron ? "support.versionDesktop" : "support.versionBrowser", {
            version: APP_VERSION,
            stage: APP_STAGE_LABEL,
          })}
        />
        <SettingsRow
          title={t("logs.title")}
          description={logsDirectoryPath ?? t("logs.resolving")}
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!logsDirectoryPath || isOpeningLogs}
              onClick={handleOpenLogs}
            >
              {isOpeningLogs ? t("logs.opening") : t("logs.open")}
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection title={t("environments.title")}>
        {environmentIds.length === 0 ? (
          <SettingsRow
            title={t("environments.none")}
            description={t("environments.noneDescription")}
          />
        ) : (
          environmentIds.map((environmentId) => (
            <EnvironmentRow
              key={environmentId}
              environmentId={environmentId}
              record={registryById[environmentId] ?? null}
              runtime={runtimeById[environmentId] ?? null}
              pushSequence={pushById[environmentId] ?? null}
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection title={t("providers.title")}>
        {providers.length === 0 ? (
          <SettingsRow title={t("providers.none")} description={t("providers.noneDescription")} />
        ) : (
          providers.map((provider) => {
            const detail = provider.unavailableReason ?? provider.message ?? null;
            return (
              <SettingsRow
                key={provider.instanceId}
                title={
                  <span className="inline-flex items-center gap-2">
                    <StateDot
                      className={PROVIDER_STATE_DOT[provider.status] ?? "bg-muted-foreground/40"}
                    />
                    {provider.displayName ?? provider.instanceId}
                  </span>
                }
                description={
                  <span className="space-y-0.5">
                    <span className="block">
                      {t("providers.status", {
                        status: provider.status,
                        auth: provider.auth.status,
                      })}
                      {provider.version
                        ? ` · ${t("providers.version", { version: provider.version })}`
                        : ""}
                    </span>
                    {detail ? (
                      <span className="block break-all text-muted-foreground/70">{detail}</span>
                    ) : null}
                  </span>
                }
              />
            );
          })
        )}
      </SettingsSection>
    </>
  );
}
