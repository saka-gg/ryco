import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import { CodexResetCredits } from "../usage/CodexResetCredits";
import { providerInstanceSkipsLogin } from "@ryco/shared/providerSignIn";
import { updateInstanceModelFavorites } from "@ryco/client-runtime/state/composer";
import { LoaderIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  WS_METHODS,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@ryco/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import { createModelSelection } from "@ryco/shared/model";
import { Equal } from "effect";

import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { hostedCapabilityCopy } from "../../hostedHub/switchTarget";
import {
  useSettings,
  useUpdateSettings,
  updateClientModelFavorites,
} from "../../hooks/useSettings";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import {
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { ensureLocalApi } from "../../localApi";
import { applyProvidersUpdated } from "../../rpc/serverState";
import { readEnvironmentApi } from "../../environmentApi";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { useSettingsTarget } from "../../settingsTarget";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import {
  canOneClickUpdateProviderCandidate,
  isProviderUpdateActive,
  isProviderUpdateOffered,
  type ProviderUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import {
  AddProviderInstanceDialog,
  type AddProviderInstancePreset,
} from "./AddProviderInstanceDialog";
import {
  clearProviderEditorRequest,
  takeProviderEditorRequest,
  useProviderEditorRequest,
} from "./providerEditorRequest";
import { CliProxyHubSettings } from "./CliProxyHubSettings";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { ProviderInstanceListItem } from "./ProviderInstanceListItem";
import { instanceOffersSignIn } from "./ProviderSignInOffer.logic";
import { ProviderSignInSection } from "./ProviderSignInSection";
import { getDriverOption } from "./providerDriverMeta";
import { resolveProviderSettingsListNavigationIndex } from "./providerSettingsInstances";
import {
  buildProviderDefaultResetPatch,
  buildProviderInstanceDeletePatch,
  buildProviderInstanceUpdatePatch,
  deriveProviderSettingsInstanceRows,
  resolveSelectedProviderSettingsInstance,
  textGenerationSelectionAfterInstanceEdit,
  withoutProviderInstanceEntry,
} from "@ryco/client-runtime/state/settings/providerInstanceSettings";
import {
  SettingResetButton,
  SettingsEmpty,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useServerProviders } from "../../rpc/serverState";
import { errorMessage } from "~/lib/errorMessage";

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");

type PendingProviderDestructiveAction =
  | {
      readonly kind: "delete";
      readonly instanceId: ProviderInstanceId;
      readonly displayName: string;
    }
  | {
      readonly kind: "reset";
      readonly driver: ProviderDriverKind;
      readonly displayName: string;
    };

function withoutProviderInstanceFavorites(
  favorites: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
  }>,
  instanceId: ProviderInstanceId,
) {
  return favorites.filter((favorite) => favorite.provider !== instanceId);
}

function ProviderLastChecked({ lastCheckedAt }: { lastCheckedAt: string | null }) {
  const t = useTranslation(settingsProvidersMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick();
  const checkedMs = lastCheckedAt ? Date.parse(lastCheckedAt) : Number.NaN;

  if (!Number.isFinite(checkedMs)) {
    return null;
  }

  return (
    <span className="text-[11px] text-muted-foreground/60">
      {t("panel.checked", { time: formatters.relativeTime(Math.min(checkedMs, nowMs), nowMs) })}
    </span>
  );
}

export function ProvidersSettingsPanel() {
  const t = useTranslation(settingsProvidersMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const settingsTarget = useSettingsTarget();
  // The read-only mutation capability again, not a connectivity probe: the
  // text-generation model and its traits are settings writes, so they are
  // gated by the settings-update method rather than by sensing the transport.
  const settingsCapability = useHostedRpcCapability(
    WS_METHODS.serverUpdateSettings,
    settingsTarget?.environmentId ?? null,
  );
  const settingsBlocked = !settingsCapability.allowed;
  const settingsBlockedReason = hostedCapabilityCopy(settingsCapability, settingsTarget?.nodeLabel);
  const serverProviders = useServerProviders();
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [addPreset, setAddPreset] = useState<AddProviderInstancePreset | null>(null);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(null);
  // The providers table's Edit and Add, once this editor shows their device.
  const editorRequest = useProviderEditorRequest((state) => state.request);
  const targetEnvironmentId = settingsTarget?.environmentId ?? null;
  const editorRequestExpiresAt = useProviderEditorRequest((state) => state.expiresAt);
  useEffect(() => {
    if (editorRequest === null) return;
    // Never opens the add dialog while this client may not change the device's settings.
    const request = takeProviderEditorRequest(targetEnvironmentId, { canAdd: !settingsBlocked });
    if (request === null) {
      // Waiting (another device, or blocked): dropped once it can no longer be honored.
      const remaining = editorRequestExpiresAt - Date.now();
      if (remaining <= 0) return;
      const timer = window.setTimeout(() => {
        if (useProviderEditorRequest.getState().request === editorRequest) {
          clearProviderEditorRequest();
        }
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    if (request.kind === "add") {
      setAddPreset(request.preset);
      setIsAddInstanceDialogOpen(true);
      return;
    }
    setSelectedInstanceId(request.instanceId);
    // Not cancelled: taking the request re-runs this effect before the frame.
    requestAnimationFrame(() =>
      document
        .getElementById("provider-instance-editor")
        ?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
  }, [editorRequest, editorRequestExpiresAt, settingsBlocked, targetEnvironmentId]);
  const [pendingDestructiveAction, setPendingDestructiveAction] =
    useState<PendingProviderDestructiveAction | null>(null);
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(new Set());
  const refreshingRef = useRef(false);
  const applyProviderSnapshot = useCallback(
    (providers: typeof serverProviders) => {
      if (!settingsTarget || settingsTarget.primary) {
        applyProvidersUpdated({ providers });
        return;
      }
      const current =
        useSavedEnvironmentRuntimeStore.getState().byId[settingsTarget.environmentId]?.serverConfig;
      if (current) {
        useSavedEnvironmentRuntimeStore.getState().patch(settingsTarget.environmentId, {
          serverConfig: { ...current, providers },
        });
      }
    },
    [settingsTarget],
  );
  const readTargetServer = useCallback(() => {
    if (!settingsTarget) return ensureLocalApi().server;
    const server = readEnvironmentApi(settingsTarget.environmentId)?.server;
    if (!server) throw new Error(t("panel.unavailable", { node: settingsTarget.nodeLabel }));
    return server;
  }, [settingsTarget, t]);
  const refreshProviders = useCallback(() => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    void readTargetServer()
      .refreshProviders()
      .then((payload) => applyProviderSnapshot(payload.providers))
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("panel.refreshFailed"),
            description: errorMessage(error, t("panel.unknownError")),
          }),
        );
      })
      .finally(() => {
        refreshingRef.current = false;
        setIsRefreshingProviders(false);
      });
  }, [applyProviderSnapshot, readTargetServer, t]);

  const textGenerationModelSelection = resolveAppModelSelectionState(settings, serverProviders);
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const gitModelInstanceEntries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(serverProviders),
  );
  const textGenInstanceEntry = gitModelInstanceEntries.find(
    (entry) => entry.instanceId === textGenInstanceId,
  );
  const textGenProvider: ProviderDriverKind =
    textGenInstanceEntry?.driverKind ?? DEFAULT_DRIVER_KIND;
  const gitModelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    serverProviders,
    textGenInstanceId,
    textGenModel,
  );
  const isGitWritingModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );

  const lastCheckedAt =
    serverProviders.length > 0
      ? serverProviders.reduce(
          (latest, provider) => (provider.checkedAt > latest ? provider.checkedAt : latest),
          serverProviders[0]!.checkedAt,
        )
      : null;

  const rows = deriveProviderSettingsInstanceRows(settings, serverProviders);
  const selectedRow = resolveSelectedProviderSettingsInstance(rows, selectedInstanceId);
  const effectiveSelectedInstanceId = selectedRow?.instanceId ?? null;

  const updateProviderInstance = (
    row: NonNullable<typeof selectedRow>,
    next: ProviderInstanceConfig,
    options?: {
      readonly textGenerationModelSelection?: Parameters<
        typeof buildProviderInstanceUpdatePatch
      >[0]["textGenerationModelSelection"];
    },
  ) => {
    updateSettings(
      buildProviderInstanceUpdatePatch({
        settings,
        instanceId: row.instanceId,
        instance: next,
        driver: row.driver,
        isDefault: row.isDefault,
        textGenerationModelSelection: options?.textGenerationModelSelection,
      }),
    );
  };

  const deleteProviderInstance = (id: ProviderInstanceId) => {
    updateClientModelFavorites((favorites) => withoutProviderInstanceFavorites(favorites, id));
    updateSettings({
      ...buildProviderInstanceDeletePatch({
        settings,
        instanceId: id,
        textGenerationInstanceId: textGenInstanceId,
      }),
      providerModelPreferences: withoutProviderInstanceEntry(settings.providerModelPreferences, id),
    });
  };

  const updateProviderModelPreferences = (
    instanceId: ProviderInstanceId,
    next: {
      readonly hiddenModels: ReadonlyArray<string>;
      readonly modelOrder: ReadonlyArray<string>;
    },
  ) => {
    const hiddenModels = [...new Set(next.hiddenModels.filter((slug) => slug.trim().length > 0))];
    const modelOrder = [...new Set(next.modelOrder.filter((slug) => slug.trim().length > 0))];
    const rest = withoutProviderInstanceEntry(settings.providerModelPreferences, instanceId);
    updateSettings({
      providerModelPreferences:
        hiddenModels.length === 0 && modelOrder.length === 0
          ? rest
          : {
              ...rest,
              [instanceId]: {
                hiddenModels,
                modelOrder,
              },
            },
    });
  };

  const updateProviderFavoriteModels = (
    instanceId: ProviderInstanceId,
    nextFavoriteModels: ReadonlyArray<string>,
  ) => {
    const favoriteModels = [
      ...new Set(nextFavoriteModels.map((slug) => slug.trim()).filter((slug) => slug.length > 0)),
    ];
    updateClientModelFavorites((favorites) =>
      updateInstanceModelFavorites(favorites, instanceId, favoriteModels),
    );
  };

  const runProviderUpdate = useCallback(
    (provider: ProviderUpdateCandidate) => {
      setUpdatingProviderInstanceIds((existing) => new Set(existing).add(provider.instanceId));
      void readTargetServer()
        .updateProvider({
          provider: provider.driver,
          instanceId: provider.instanceId,
        })
        .then((payload) => {
          applyProviderSnapshot(payload.providers);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("panel.updateFailed"),
              description: errorMessage(error, t("panel.unknownError")),
            }),
          );
        })
        .finally(() => {
          setUpdatingProviderInstanceIds((existing) => {
            const next = new Set(existing);
            next.delete(provider.instanceId);
            return next;
          });
        });
    },
    [applyProviderSnapshot, readTargetServer, t],
  );

  /**
   * Reset a built-in default slot back to factory defaults. Clears both
   * the legacy `settings.providers[kind]` struct and any explicit
   * `providerInstances[defaultId]` entry that has promoted legacy into
   * the new map, so hydration re-synthesizes a clean envelope on next
   * load. Safe to call on drivers that have never been edited.
   */
  const resetDefaultInstance = (driverKind: ProviderDriverKind) => {
    const patch = buildProviderDefaultResetPatch({
      settings,
      driver: driverKind,
      textGenerationInstanceId: textGenInstanceId,
    });
    if (patch === null) return;
    const defaultInstanceId = defaultInstanceIdForDriver(driverKind);
    updateClientModelFavorites((favorites) =>
      withoutProviderInstanceFavorites(favorites, defaultInstanceId),
    );
    updateSettings({
      ...patch,
      providerModelPreferences: withoutProviderInstanceEntry(
        settings.providerModelPreferences,
        defaultInstanceId,
      ),
    });
  };

  const liveProvidersByInstance = new Map(
    serverProviders.map((provider) => [provider.instanceId, provider] as const),
  );
  const selectedDriverOption = selectedRow ? getDriverOption(selectedRow.driver) : undefined;
  const selectedLiveProvider = selectedRow
    ? liveProvidersByInstance.get(selectedRow.instanceId)
    : undefined;
  const selectedDisplayName = selectedRow
    ? selectedRow.instance.displayName?.trim() ||
      selectedDriverOption?.label ||
      String(selectedRow.driver)
    : null;
  const selectedUpdateCandidate =
    selectedLiveProvider && isProviderUpdateOffered(selectedLiveProvider)
      ? selectedLiveProvider
      : null;
  const canRunSelectedUpdate =
    selectedUpdateCandidate !== null &&
    canOneClickUpdateProviderCandidate(selectedUpdateCandidate, serverProviders);
  const isUpdatingSelected =
    Boolean(selectedLiveProvider && isProviderUpdateActive(selectedLiveProvider)) ||
    (selectedRow ? updatingProviderInstanceIds.has(selectedRow.instanceId) : false);
  const selectedModelPreferences = selectedRow
    ? (settings.providerModelPreferences?.[selectedRow.instanceId] ?? {
        hiddenModels: [],
        modelOrder: [],
      })
    : { hiddenModels: [], modelOrder: [] };
  const selectedFavoriteModels = selectedRow
    ? (settings.favorites ?? [])
        .filter((favorite) => favorite.provider === selectedRow.instanceId)
        .map((favorite) => favorite.model)
    : [];
  const providerEditorId = "provider-instance-editor";

  const handleProviderListKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    const navigationKey = event.key;
    if (
      navigationKey !== "ArrowDown" &&
      navigationKey !== "ArrowUp" &&
      navigationKey !== "Home" &&
      navigationKey !== "End"
    ) {
      return;
    }
    const nextIndex = resolveProviderSettingsListNavigationIndex(
      currentIndex,
      navigationKey,
      rows.length,
    );
    if (nextIndex === null) return;
    event.preventDefault();
    const nextRow = rows[nextIndex];
    if (!nextRow) return;
    setSelectedInstanceId(nextRow.instanceId);
    const list = event.currentTarget.closest<HTMLElement>("[data-provider-instance-list]");
    const buttons = list?.querySelectorAll<HTMLButtonElement>("[data-provider-instance-row]");
    buttons?.[nextIndex]?.focus();
  };

  const confirmPendingDestructiveAction = () => {
    const action = pendingDestructiveAction;
    if (!action) return;
    setPendingDestructiveAction(null);
    if (action.kind === "delete") {
      deleteProviderInstance(action.instanceId);
      return;
    }
    resetDefaultInstance(action.driver);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection title={t("textGeneration.section")}>
        <SettingsRow
          title={t("textGeneration.title")}
          description={t("textGeneration.description")}
          resetAction={
            isGitWritingModelDirty ? (
              <SettingResetButton
                label={t("textGeneration.resetLabel")}
                onClick={() =>
                  updateSettings({
                    textGenerationModelSelection:
                      DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <ProviderModelPicker
                activeInstanceId={textGenInstanceId}
                model={textGenModel}
                modelOptions={textGenModelOptions}
                lockedProvider={null}
                instanceEntries={gitModelInstanceEntries}
                modelOptionsByInstance={gitModelOptionsByInstance}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0 text-foreground/90 hover:text-foreground"
                disabled={settingsBlocked}
                {...(settingsBlockedReason ? { disabledReason: settingsBlockedReason } : {})}
                onInstanceModelChange={(instanceId, model, options) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: createModelSelection(
                          instanceId,
                          model,
                          options,
                        ),
                      },
                      serverProviders,
                    ),
                  });
                }}
              />
              <TraitsPicker
                provider={textGenProvider}
                models={
                  // Use the exact instance's models (rather than the
                  // first-kind-match) so a custom text-gen instance like
                  // `codex_personal` gets its own model list, not the
                  // default Codex one.
                  textGenInstanceEntry?.models ?? []
                }
                model={textGenModel}
                prompt=""
                onPromptChange={() => {}}
                modelOptions={textGenModelOptions}
                allowPromptInjectedEffort={false}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0 text-foreground/90 hover:text-foreground"
                disabled={settingsBlocked}
                {...(settingsBlockedReason ? { disabledReason: settingsBlockedReason } : {})}
                onModelOptionsChange={(nextOptions) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: createModelSelection(
                          textGenInstanceId,
                          textGenModel,
                          nextOptions,
                        ),
                      },
                      serverProviders,
                    ),
                  });
                }}
              />
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        title={t("instances.title")}
        description={t("instances.description", { count: rows.length })}
        headerAction={
          <div className="flex items-center gap-1.5">
            <ProviderLastChecked lastCheckedAt={lastCheckedAt} />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="size-5 rounded-sm p-0 text-muted-foreground hover:text-foreground"
                    disabled={isRefreshingProviders}
                    onClick={() => void refreshProviders()}
                    aria-label={t("instances.refresh")}
                  >
                    {isRefreshingProviders ? (
                      <LoaderIcon className="size-3 animate-spin" />
                    ) : (
                      <RefreshCwIcon className="size-3" />
                    )}
                  </Button>
                }
              />
              <TooltipPopup side="top">{t("instances.refresh")}</TooltipPopup>
            </Tooltip>
            <Button
              size="xs"
              variant="outline"
              className="ml-1"
              onClick={() => {
                setAddPreset(null);
                setIsAddInstanceDialogOpen(true);
              }}
              aria-label={t("instances.addLabel")}
            >
              <PlusIcon />
              {t("instances.add")}
            </Button>
          </div>
        }
      >
        <div className="grid min-h-[34rem] md:grid-cols-[minmax(13.5rem,0.75fr)_minmax(0,1.55fr)]">
          <aside className="min-w-0 border-b border-border/70 bg-muted/30 md:border-r md:border-b-0">
            <nav
              aria-label={t("instances.listLabel")}
              data-provider-instance-list
              className="grid max-h-64 gap-0.5 overflow-y-auto p-2 md:max-h-none"
            >
              {rows.map((row, index) => (
                <ProviderInstanceListItem
                  key={row.instanceId}
                  instanceId={row.instanceId}
                  instance={row.instance}
                  driverOption={getDriverOption(row.driver)}
                  liveProvider={liveProvidersByInstance.get(row.instanceId)}
                  isDefault={row.isDefault}
                  selected={row.instanceId === effectiveSelectedInstanceId}
                  editorId={providerEditorId}
                  onSelect={() => setSelectedInstanceId(row.instanceId)}
                  onKeyDown={(event) => handleProviderListKeyDown(event, index)}
                />
              ))}
            </nav>
          </aside>

          <section
            id={providerEditorId}
            aria-label={
              selectedDisplayName
                ? t("instances.editLabel", { name: selectedDisplayName })
                : t("instances.editorLabel")
            }
            className="min-w-0 bg-card"
          >
            {selectedRow ? (
              <ProviderInstanceCard
                usageAvailable={settingsTarget?.connected === true}
                signInNode={
                  instanceOffersSignIn(selectedRow.instance.driver, selectedRow.instance) ? (
                    <ProviderSignInSection
                      environmentId={settingsTarget?.environmentId ?? null}
                      nodeLabel={settingsTarget?.nodeLabel ?? t("panel.thisComputer")}
                      connected={settingsTarget ? settingsTarget.connected : true}
                      canManage={
                        settingsTarget?.canManage !== false && settingsTarget?.canMutate !== false
                      }
                      instanceId={selectedRow.instanceId}
                      instanceEnabled={selectedRow.instance.enabled !== false}
                      displayName={selectedDisplayName ?? String(selectedRow.instanceId)}
                      provider={selectedLiveProvider}
                    />
                  ) : null
                }
                resetCreditsNode={
                  // Resets belong to a ChatGPT login, which an API endpoint replaces.
                  selectedRow.instance.driver === "codex" &&
                  !providerInstanceSkipsLogin("codex", selectedRow.instance) ? (
                    <CodexResetCredits
                      environmentId={settingsTarget?.environmentId ?? "local"}
                      instanceId={selectedRow.instanceId}
                      api={{
                        readCodexResetCredits: (input) =>
                          readTargetServer().readCodexResetCredits?.(input) ??
                          Promise.reject(new Error(t("resetCredits.updateServer"))),
                        consumeCodexResetCredit: (input) =>
                          readTargetServer().consumeCodexResetCredit?.(input) ??
                          Promise.reject(new Error(t("resetCredits.unavailable"))),
                        refreshProviders: async (input) => {
                          const result = await readTargetServer().refreshProviders(input);
                          applyProviderSnapshot(result.providers);
                          return result;
                        },
                      }}
                      allowed={
                        !settingsBlocked &&
                        (settingsTarget ? settingsTarget.connected : true) &&
                        selectedRow.instance.enabled !== false &&
                        selectedLiveProvider?.auth.status === "authenticated"
                      }
                    />
                  ) : null
                }
                key={selectedRow.instanceId}
                instanceId={selectedRow.instanceId}
                instance={selectedRow.instance}
                driverOption={selectedDriverOption}
                liveProvider={selectedLiveProvider}
                isDefault={selectedRow.isDefault}
                onUpdate={(next) =>
                  // Disabling the exact instance text generation uses falls back to the default,
                  // so the selection never dangles on a disabled instance.
                  updateProviderInstance(selectedRow, next, {
                    textGenerationModelSelection: textGenerationSelectionAfterInstanceEdit({
                      instanceId: selectedRow.instanceId,
                      previous: selectedRow.instance,
                      next,
                      textGenerationInstanceId: textGenInstanceId,
                    }),
                  })
                }
                onDelete={
                  selectedRow.isDefault
                    ? undefined
                    : () =>
                        setPendingDestructiveAction({
                          kind: "delete",
                          instanceId: selectedRow.instanceId,
                          displayName: selectedDisplayName ?? String(selectedRow.instanceId),
                        })
                }
                headerAction={
                  selectedRow.isDefault && selectedRow.isDirty ? (
                    <SettingResetButton
                      label={t("instances.resetLabel", {
                        name: selectedDisplayName ?? String(selectedRow.driver),
                      })}
                      onClick={() =>
                        setPendingDestructiveAction({
                          kind: "reset",
                          driver: selectedRow.driver,
                          displayName: selectedDisplayName ?? String(selectedRow.driver),
                        })
                      }
                    />
                  ) : null
                }
                hiddenModels={selectedModelPreferences.hiddenModels}
                favoriteModels={selectedFavoriteModels}
                modelOrder={selectedModelPreferences.modelOrder}
                onHiddenModelsChange={(hiddenModels) =>
                  updateProviderModelPreferences(selectedRow.instanceId, {
                    ...selectedModelPreferences,
                    hiddenModels,
                  })
                }
                onFavoriteModelsChange={(favoriteModels) =>
                  updateProviderFavoriteModels(selectedRow.instanceId, favoriteModels)
                }
                onModelOrderChange={(modelOrder) =>
                  updateProviderModelPreferences(selectedRow.instanceId, {
                    ...selectedModelPreferences,
                    modelOrder,
                  })
                }
                onRunUpdate={
                  canRunSelectedUpdate
                    ? () => runProviderUpdate(selectedUpdateCandidate)
                    : undefined
                }
                isUpdating={isUpdatingSelected}
              />
            ) : (
              <SettingsEmpty
                title={t("instances.emptyTitle")}
                description={t("instances.emptyDescription")}
                className="min-h-64 justify-center"
              />
            )}
          </section>
        </div>
      </SettingsSection>

      <CliProxyHubSettings />

      <AddProviderInstanceDialog
        open={isAddInstanceDialogOpen}
        onOpenChange={setIsAddInstanceDialogOpen}
        onCreated={setSelectedInstanceId}
        preset={addPreset}
      />

      <AlertDialog
        open={pendingDestructiveAction !== null}
        onOpenChange={(open) => !open && setPendingDestructiveAction(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDestructiveAction?.kind === "delete"
                ? t("confirm.deleteTitle", { name: pendingDestructiveAction.displayName })
                : pendingDestructiveAction
                  ? t("confirm.resetTitle", { name: pendingDestructiveAction.displayName })
                  : t("confirm.resetTitleFallback")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDestructiveAction?.kind === "delete"
                ? t("confirm.deleteDescription")
                : t("confirm.resetDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingDestructiveAction?.kind === "delete" ? (
            <div className="px-6 pb-4">
              <code className="block rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground">
                {pendingDestructiveAction.instanceId}
              </code>
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("confirm.cancel")}
            </AlertDialogClose>
            <Button
              variant={pendingDestructiveAction?.kind === "delete" ? "destructive" : "default"}
              onClick={confirmPendingDestructiveAction}
            >
              {pendingDestructiveAction?.kind === "delete"
                ? t("confirm.delete")
                : t("confirm.reset")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}
