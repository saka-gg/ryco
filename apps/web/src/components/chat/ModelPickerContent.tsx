import {
  applyModelFavorite,
  createModelFavorite,
  modelFavoriteKey,
  toggleModelFavorite,
  indexModelFavorites,
  resolveModelFavoriteForRow,
  getModelFavoriteEffortLabel,
} from "@ryco/client-runtime/state/composer";
import {
  foldsAsLegacy,
  splitLegacyModels,
} from "@ryco/client-runtime/state/composer/legacyModelFold";
import { formatProviderUpdateRequiredNotice } from "@ryco/client-runtime/state/composer/providerUpdateRequiredNotice";
import type { ModelFavorite } from "@ryco/contracts/settings";
import type { ModelCapabilities, ProviderOptionSelection } from "@ryco/contracts";
import { usePaneEffect, usePaneFocus } from "./PaneFocus";
import {
  type ProviderInstanceId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
} from "@ryco/contracts";
import { resolveSelectableModel } from "@ryco/shared/model";
import {
  memo,
  useMemo,
  useState,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { ChevronDownIcon, SearchIcon } from "lucide-react";
import { ModelListRow } from "./ModelListRow";
import { ModelPickerTabs } from "./ModelPickerTabs";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { buildModelPickerSearchText, scoreModelPickerSearch } from "./modelPickerSearch";
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "../ui/combobox";
import {
  ModelEsque,
  PROVIDER_ICON_BY_PROVIDER,
  getTriggerDisplayModelName,
  withoutProviderPrefix,
} from "./providerIconUtils";
import {
  ModelPickerTuningBridgeContext,
  type ModelPickMeta,
  type ModelPickerTuningBridge,
  type TuningStepper,
} from "./modelPickerTuningBridge";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import { useSettings, updateClientModelFavorites } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { TooltipProvider } from "../ui/tooltip";
import { isSetupProviderInstance, type ProviderInstanceEntry } from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";

type ModelPickerItem = {
  favorite?: ModelFavorite | undefined;
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  isCustom?: boolean | undefined;
};

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const NO_EXPANDED_LEGACY_SECTIONS: ReadonlySet<ProviderInstanceId> = new Set();

function itemKey(model: ModelPickerItem): string {
  return model.favorite
    ? modelFavoriteKey(model.favorite)
    : providerModelKey(model.instanceId, model.slug);
}

// Instance ids start with a letter and favorite keys with `[`, so a `#` key
// never collides with a model row.
function legacySectionKey(instanceId: ProviderInstanceId): string {
  return `#legacy:${instanceId}`;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  /** The instance currently selected in the composer (combobox "value"). */
  activeInstanceId: ProviderInstanceId;
  model: string;
  modelOptions?: ReadonlyArray<ProviderOptionSelection> | undefined;
  savedModelOptionsByInstance?:
    | Readonly<Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
    | undefined;
  /**
   * When set, the picker is locked to the given driver kind — typically
   * because the user is editing a previously-sent message and can't change
   * which driver served the turn. Multiple instances of the same kind
   * remain selectable (e.g. locked to `codex` still lets the user switch
   * between the default Codex and a custom Codex Personal).
   */
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  /**
   * All configured provider instances in display order. Used to render
   * the sidebar (one button per instance) and to resolve display names
   * for the locked-mode header.
   */
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  /**
   * Model options per instance. Keyed by `ProviderInstanceId` so the
   * default Codex instance and any custom Codex instances each have their
   * own list (custom instances typically start with the same built-in
   * model set but are free to diverge via customModels).
   */
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  /**
   * Footer docked under the list that tunes the active model (the composer's
   * effort dial). When present, a pointer pick switches models without
   * closing so the footer can be adjusted next; Enter, jump shortcuts and
   * re-picking the active row still close.
   */
  tuning?: ReactNode;
  onRequestClose?: () => void;
  onInstanceModelChange: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: ReadonlyArray<ProviderOptionSelection>,
    meta?: ModelPickMeta,
  ) => void;
}) {
  const {
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    onInstanceModelChange,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  // Legacy sections the user opened. Every open of the picker starts folded.
  const [expandedLegacySections, setExpandedLegacySections] = useState(NO_EXPANDED_LEGACY_SECTIONS);
  const paneFocused = usePaneFocus();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRegionRef = useRef<HTMLDivElement>(null);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const favorites = useSettings((s) => s.favorites ?? []);
  const [requestedInstanceId, setRequestedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      if (props.lockedProvider !== null) {
        // When locked, prime the sidebar to the currently-active instance
        // so jumping into the picker keeps the focused instance visible.
        return props.activeInstanceId;
      }
      return favorites.length > 0 ? "favorites" : props.activeInstanceId;
    },
  );
  const keybindings = useMemo<ResolvedKeybindingsConfig>(
    () => providedKeybindings ?? [],
    [providedKeybindings],
  );

  const focusSearchInput = useCallback(() => {
    searchInputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleSelectInstance = useCallback(
    (instanceId: ProviderInstanceId | "favorites") => {
      // A search spans every instance; opening a tab returns to its list.
      setSearchQuery("");
      setRequestedInstanceId(instanceId);
      window.requestAnimationFrame(() => {
        focusSearchInput();
      });
    },
    [focusSearchInput],
  );

  const openSettings = useSettingsDialogStore((store) => store.openSettings);
  const onRequestClose = props.onRequestClose;
  const openProviderSettings = useCallback(() => {
    onRequestClose?.();
    openSettings("providers");
  }, [onRequestClose, openSettings]);

  usePaneEffect(() => {
    focusSearchInput();
    const frame = window.requestAnimationFrame(() => {
      focusSearchInput();
    });
    const timeout = window.setTimeout(() => {
      focusSearchInput();
    }, 0);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [focusSearchInput]);

  // Create a Set for efficient lookup. Favorites are keyed by
  // `${instanceId}:${slug}`; the storage schema widened from ProviderDriverKind
  // to ProviderInstanceId so pre-migration favorites keyed by driver slugs
  // (e.g. `"codex:gpt-5"`) still resolve — the default instance id equals
  // the driver slug.
  const favoriteIndex = useMemo(() => indexModelFavorites(favorites), [favorites]);
  const favoritesSet = useMemo(() => new Set(favoriteIndex.byModel.keys()), [favoriteIndex]);

  /**
   * Lookup table keyed by `instanceId`. Used for display name + driver
   * kind enrichment and for `ready`/enabled filtering before flattening
   * models into the search list.
   */
  const entryByInstanceId = useMemo(
    () => new Map(instanceEntries.map((entry) => [entry.instanceId, entry])),
    [instanceEntries],
  );
  const capabilitiesByModelKey = useMemo(() => {
    const index = new Map<string, ModelCapabilities | null>();
    for (const entry of instanceEntries) {
      for (const model of entry.models)
        index.set(providerModelKey(entry.instanceId, model.slug), model.capabilities);
    }
    return index;
  }, [instanceEntries]);
  const currentModelKey = providerModelKey(props.activeInstanceId, props.model);
  // The active model as the picker opened (the popup remounts on every open).
  const [openedModelKey] = useState(currentModelKey);
  const currentFavorite = useMemo(
    () =>
      createModelFavorite(
        {
          instanceId: props.activeInstanceId,
          model: props.model,
          ...(props.modelOptions ? { options: props.modelOptions } : {}),
        },
        capabilitiesByModelKey.get(currentModelKey),
      ),
    [
      props.activeInstanceId,
      props.model,
      props.modelOptions,
      capabilitiesByModelKey,
      currentModelKey,
    ],
  );

  const matchesLockedProvider = useCallback(
    (entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">): boolean => {
      if (props.lockedProvider === null) return true;
      if (entry.driverKind !== props.lockedProvider) return false;
      if (!props.lockedContinuationGroupKey) return true;
      return entry.continuationGroupKey === props.lockedContinuationGroupKey;
    },
    [props.lockedContinuationGroupKey, props.lockedProvider],
  );

  // Only set-up instances (enabled, available, ready) appear in the picker —
  // neither their rail button nor their models are offered otherwise.
  const setupInstanceEntries = useMemo(
    () => instanceEntries.filter(isSetupProviderInstance),
    [instanceEntries],
  );
  const setupInstanceIds = useMemo(
    () => new Set(setupInstanceEntries.map((entry) => entry.instanceId)),
    [setupInstanceEntries],
  );

  // Flatten models into a searchable array. One pass over the
  // instance-keyed map; each model carries its instance id + driver kind
  // so the list row can render the right icon and display name without
  // another lookup.
  const flatModels = useMemo(() => {
    const out: ModelPickerItem[] = [];
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        // Instance disappeared between renders (configuration change). Skip
        // its models — stale options shouldn't appear in the picker.
        continue;
      }
      if (!setupInstanceIds.has(instanceId)) {
        continue;
      }
      for (const model of models) {
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.isCustom ? { isCustom: true } : {}),
        });
      }
    }
    return out;
  }, [modelOptionsByInstance, entryByInstanceId, setupInstanceIds]);

  // Index row presentation independently of search. Each model and preset is
  // visited once; typing only scores/filter rows and performs map lookups.
  const rowStateByKey = useMemo(() => {
    const index = new Map<
      string,
      { favorite: ModelFavorite; isFavorite: boolean; effortLabel: string | undefined }
    >();
    for (const model of flatModels) {
      const key = providerModelKey(model.instanceId, model.slug);
      const candidate =
        key === currentModelKey
          ? currentFavorite
          : { provider: model.instanceId, model: model.slug };
      const favorite = resolveModelFavoriteForRow(candidate, favoriteIndex);
      index.set(key, {
        favorite,
        isFavorite: favoriteIndex.byKey.has(modelFavoriteKey(favorite)),
        // Only the active model has a current effort on a provider tab.
        effortLabel:
          key === currentModelKey
            ? getModelFavoriteEffortLabel(currentFavorite, capabilitiesByModelKey.get(key))
            : undefined,
      });
    }
    for (const [key, favorite] of favoriteIndex.byKey) {
      index.set(key, {
        favorite,
        isFavorite: true,
        effortLabel: getModelFavoriteEffortLabel(
          favorite,
          capabilitiesByModelKey.get(providerModelKey(favorite.provider, favorite.model)),
        ),
      });
    }
    return index;
  }, [flatModels, currentModelKey, currentFavorite, favoriteIndex, capabilitiesByModelKey]);

  const isLocked = props.lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  const lockedInstanceEntries = useMemo(
    () =>
      props.lockedProvider
        ? setupInstanceEntries.filter((entry) => matchesLockedProvider(entry))
        : [],
    [setupInstanceEntries, matchesLockedProvider, props.lockedProvider],
  );
  const showLockedInstanceSidebar = isLocked && lockedInstanceEntries.length > 1;
  // The tabs stay while searching so the search field does not jump; a search
  // spans every instance, so no tab reads as open meanwhile.
  const showTabs = !isLocked || showLockedInstanceSidebar;
  const sidebarInstanceEntries = showLockedInstanceSidebar
    ? lockedInstanceEntries
    : setupInstanceEntries;
  // The rail only lists set-up instances, so a selection that points at one
  // that is not set up (e.g. the composer's active instance just failed) lands
  // on the first rail entry instead of an empty, unhighlighted list.
  const selectedInstanceId =
    requestedInstanceId === "favorites" ||
    sidebarInstanceEntries.some((entry) => entry.instanceId === requestedInstanceId)
      ? requestedInstanceId
      : (sidebarInstanceEntries[0]?.instanceId ?? requestedInstanceId);
  const instanceOrder = useMemo(
    () => instanceEntries.map((entry) => entry.instanceId),
    [instanceEntries],
  );

  // Filter models based on search query and selected instance
  const filteredModels = useMemo(() => {
    let result = flatModels;

    // Apply tokenized fuzzy search across the combined provider/model search fields.
    if (searchQuery.trim()) {
      const rankedMatches = result
        .map((model) => ({
          model,
          score: scoreModelPickerSearch(
            {
              name: model.name,
              ...(model.shortName ? { shortName: model.shortName } : {}),
              ...(model.subProvider ? { subProvider: model.subProvider } : {}),
              driverKind: model.driverKind,
              providerDisplayName: model.instanceDisplayName,
              isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
            },
            searchQuery,
          ),
          isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
          tieBreaker: buildModelPickerSearchText({
            name: model.name,
            ...(model.shortName ? { shortName: model.shortName } : {}),
            ...(model.subProvider ? { subProvider: model.subProvider } : {}),
            driverKind: model.driverKind,
            providerDisplayName: model.instanceDisplayName,
          }),
        }))
        .filter(
          (
            rankedModel,
          ): rankedModel is {
            model: ModelPickerItem;
            score: number;
            isFavorite: boolean;
            tieBreaker: string;
          } => rankedModel.score !== null,
        );

      // When searching, we only respect locked provider (by driver kind),
      // ignoring sidebar selection so account-scoped searches can find a
      // model before the user chooses a specific instance rail item.
      if (props.lockedProvider !== null) {
        return rankedMatches
          .filter((rankedModel) => matchesLockedProvider(rankedModel.model))
          .toSorted((a, b) => {
            const scoreDelta = a.score - b.score;
            if (scoreDelta !== 0) {
              return scoreDelta;
            }
            if (a.isFavorite !== b.isFavorite) {
              return a.isFavorite ? -1 : 1;
            }
            return a.tieBreaker.localeCompare(b.tieBreaker);
          })
          .map((rankedModel) => rankedModel.model);
      }

      return rankedMatches
        .toSorted((a, b) => {
          const scoreDelta = a.score - b.score;
          if (scoreDelta !== 0) {
            return scoreDelta;
          }
          if (a.isFavorite !== b.isFavorite) {
            return a.isFavorite ? -1 : 1;
          }
          return a.tieBreaker.localeCompare(b.tieBreaker);
        })
        .map((rankedModel) => rankedModel.model);
    }

    if (props.lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (showLockedInstanceSidebar) {
        result = result.filter((m) => m.instanceId === selectedInstanceId);
      }
    } else if (selectedInstanceId === "favorites") {
      result = result.flatMap((m) =>
        (favoriteIndex.byModel.get(providerModelKey(m.instanceId, m.slug)) ?? []).map((favorite) =>
          Object.assign({}, m, { favorite }),
        ),
      );
    } else {
      result = result.filter((m) => m.instanceId === selectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
  }, [
    favoriteIndex,
    favoritesSet,
    flatModels,
    instanceOrder,
    matchesLockedProvider,
    props.lockedProvider,
    searchQuery,
    showLockedInstanceSidebar,
    selectedInstanceId,
  ]);

  // One instance's list (a provider tab or a locked picker) folds its legacy
  // models into a collapsed section after the current ones. Search shows them
  // inline, and Favorites lists exactly what the user starred.
  const showsFavorites = !isLocked && selectedInstanceId === "favorites";
  // Favorites and the model that was active when the picker opened never fold.
  // Pinning the live active model instead would lift a row picked from the open
  // section above its header while a tuning footer keeps the picker open,
  // sliding another row under the pointer.
  const isPinnedModel = useCallback(
    (model: Pick<ModelPickerItem, "instanceId" | "slug">): boolean => {
      const key = providerModelKey(model.instanceId, model.slug);
      return key === openedModelKey || favoritesSet.has(key);
    },
    [favoritesSet, openedModelKey],
  );
  const legacyFold = useMemo(() => {
    if (isSearching || showsFavorites) return null;
    const instanceId = filteredModels[0]?.instanceId;
    if (!instanceId || filteredModels.some((model) => model.instanceId !== instanceId)) {
      return null;
    }
    const { current, legacy } = splitLegacyModels(filteredModels, isPinnedModel);
    if (legacy.length === 0) return null;
    const key = legacySectionKey(instanceId);
    const expanded = expandedLegacySections.has(instanceId);
    return {
      key,
      instanceId,
      expanded,
      legacyCount: legacy.length,
      visibleModels: expanded ? [...current, ...legacy] : current,
      itemKeys: [...current.map(itemKey), key, ...(expanded ? legacy.map(itemKey) : [])],
    };
  }, [expandedLegacySections, filteredModels, isPinnedModel, isSearching, showsFavorites]);
  const visibleModels = legacyFold?.visibleModels ?? filteredModels;
  const toggleLegacySection = useCallback((instanceId: ProviderInstanceId) => {
    setExpandedLegacySections((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(instanceId)) next.add(instanceId);
      return next;
    });
  }, []);

  // Current catalog models this instance's CLI is too old to run, under the
  // list of the instance on screen, or of every instance the search covers.
  const updateRequiredNotices = useMemo(() => {
    const acrossInstances = isSearching || (isLocked && !showLockedInstanceSidebar);
    const shown = setupInstanceEntries.filter((entry) =>
      acrossInstances ? matchesLockedProvider(entry) : entry.instanceId === selectedInstanceId,
    );
    return shown.flatMap((entry) => {
      const notice = formatProviderUpdateRequiredNotice(entry.snapshot, searchQuery);
      if (!notice) return [];
      // Search rows from two instances of one driver carry their instance's
      // name, so its notice does too.
      const sharesDriver = shown.some(
        (other) => other !== entry && other.driverKind === entry.driverKind,
      );
      return [
        {
          instanceId: entry.instanceId,
          notice: sharesDriver ? `${entry.displayName}: ${notice}` : notice,
        },
      ];
    });
  }, [
    isLocked,
    isSearching,
    matchesLockedProvider,
    searchQuery,
    selectedInstanceId,
    setupInstanceEntries,
    showLockedInstanceSidebar,
  ]);

  const handleModelSelect = useCallback(
    (
      modelSlug: string,
      instanceId: ProviderInstanceId,
      favorite?: ModelFavorite,
      keepOpen = false,
    ) => {
      const meta = keepOpen ? { keepOpen: true } : undefined;
      const options = modelOptionsByInstance.get(instanceId);
      if (!options) {
        return;
      }
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        return;
      }
      // `resolveSelectableModel` uses the driver kind for normalization
      // (slug casing etc.). Custom instances share their driver's
      // normalization rules, so pass the driver kind here.
      const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
      if (resolvedModel) {
        if (favorite?.reasoningEffort !== undefined) {
          const selection = applyModelFavorite(
            favorite,
            {
              instanceId,
              model: resolvedModel,
              options:
                instanceId === props.activeInstanceId
                  ? (props.modelOptions ?? [])
                  : (props.savedModelOptionsByInstance?.[instanceId] ?? []),
            },
            capabilitiesByModelKey.get(providerModelKey(instanceId, resolvedModel)),
          );
          onInstanceModelChange(instanceId, resolvedModel, selection.options ?? [], meta);
        } else {
          onInstanceModelChange(instanceId, resolvedModel, undefined, meta);
        }
      }
    },
    [
      entryByInstanceId,
      modelOptionsByInstance,
      onInstanceModelChange,
      props.activeInstanceId,
      props.modelOptions,
      props.savedModelOptionsByInstance,
      capabilitiesByModelKey,
    ],
  );

  const LockedProviderIcon =
    isLocked && props.lockedProvider ? PROVIDER_ICON_BY_PROVIDER[props.lockedProvider] : null;
  // Header label for locked mode. Use the active instance's displayName
  // when the lock narrows to exactly one instance (so "Codex Personal"
  // shows instead of the generic driver label); fall back to the first
  // matching entry otherwise.
  const lockedHeaderLabel = useMemo(() => {
    if (!isLocked || !props.lockedProvider) return null;
    const matches = instanceEntries.filter((entry) => matchesLockedProvider(entry));
    if (matches.length === 0) return null;
    const active = matches.find((entry) => entry.instanceId === props.activeInstanceId);
    return (active ?? matches[0])?.displayName ?? null;
  }, [
    isLocked,
    matchesLockedProvider,
    props.lockedProvider,
    props.activeInstanceId,
    instanceEntries,
  ]);
  const modelJumpCommandByKey = useMemo(() => {
    const mapping = new Map<
      string,
      NonNullable<ReturnType<typeof modelPickerJumpCommandForIndex>>
    >();
    for (const [visibleModelIndex, model] of visibleModels.entries()) {
      const jumpCommand = modelPickerJumpCommandForIndex(visibleModelIndex);
      if (!jumpCommand) {
        return mapping;
      }
      mapping.set(itemKey(model), jumpCommand);
    }
    return mapping;
  }, [visibleModels]);
  const modelJumpModelKeys = useMemo(
    () => [...modelJumpCommandByKey.keys()],
    [modelJumpCommandByKey],
  );
  const allModelKeys = useMemo((): string[] => {
    const keys = [...new Set([...flatModels, ...filteredModels].map(itemKey))];
    return legacyFold ? [...keys, legacyFold.key] : keys;
  }, [flatModels, filteredModels, legacyFold]);
  // The combobox rows in order: models, plus the legacy section row when one folds.
  const filteredModelKeys = useMemo(
    (): string[] => legacyFold?.itemKeys ?? filteredModels.map(itemKey),
    [filteredModels, legacyFold],
  );
  const filteredModelByKey = useMemo(
    (): ReadonlyMap<string, ModelPickerItem> =>
      new Map(visibleModels.map((model) => [itemKey(model), model] as const)),
    [visibleModels],
  );
  const modelJumpShortcutContext = useMemo(
    () =>
      ({
        terminalFocus: false,
        terminalOpen: props.terminalOpen,
        modelPickerOpen: true,
      }) as const,
    [props.terminalOpen],
  );
  const modelJumpLabelByKey = useMemo((): ReadonlyMap<string, string> => {
    if (modelJumpCommandByKey.size === 0) {
      return EMPTY_MODEL_JUMP_LABELS;
    }
    const shortcutLabelOptions = {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    };
    const mapping = new Map<string, string>();
    for (const [modelKey, command] of modelJumpCommandByKey) {
      const label = shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
      if (label) {
        mapping.set(modelKey, label);
      }
    }
    return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
  }, [keybindings, modelJumpCommandByKey, modelJumpShortcutContext]);

  usePaneEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) {
        return;
      }

      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: modelJumpShortcutContext,
      });
      const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) {
        return;
      }

      const targetModelKey = modelJumpModelKeys[jumpIndex];
      if (!targetModelKey) {
        return;
      }
      const target = filteredModelByKey.get(targetModelKey);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      handleModelSelect(target.slug, target.instanceId, target.favorite);
    };

    window.addEventListener("keydown", onWindowKeyDown, true);

    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [
    filteredModelByKey,
    handleModelSelect,
    keybindings,
    modelJumpModelKeys,
    modelJumpShortcutContext,
  ]);

  useLayoutEffect(() => {
    const listRegion = listRegionRef.current;
    if (!listRegion) {
      return;
    }

    let cancelled = false;
    let frame = 0;
    let nestedFrame = 0;
    let timeout = 0;

    const measureScrollArea = () => {
      if (cancelled) {
        return;
      }
      const viewport = listRegion.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
      if (!viewport || viewport.scrollHeight <= viewport.clientHeight) {
        return;
      }
      const originalScrollTop = viewport.scrollTop;
      const maxScrollTop = viewport.scrollHeight - viewport.clientHeight;
      if (maxScrollTop <= 0) {
        return;
      }
      viewport.scrollTop = Math.min(originalScrollTop + 1, maxScrollTop);
      viewport.scrollTop = originalScrollTop;
    };

    queueMicrotask(measureScrollArea);
    frame = window.requestAnimationFrame(() => {
      measureScrollArea();
      nestedFrame = window.requestAnimationFrame(measureScrollArea);
    });
    timeout = window.setTimeout(measureScrollArea, 0);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(nestedFrame);
      window.clearTimeout(timeout);
    };
  }, [filteredModelKeys]);

  const selectedRow = visibleModels.find(
    (model) =>
      model.instanceId === props.activeInstanceId &&
      model.slug === props.model &&
      (!model.favorite ||
        model.favorite.reasoningEffort === undefined ||
        model.favorite.reasoningEffort === currentFavorite.reasoningEffort),
  );

  const hasTuning = props.tuning !== undefined && props.tuning !== null;
  const stepperRef = useRef<TuningStepper | null>(null);
  const activeModel = useMemo(
    () =>
      flatModels.find(
        (model) => model.instanceId === props.activeInstanceId && model.slug === props.model,
      ),
    [flatModels, props.activeInstanceId, props.model],
  );
  const activeModelLabel = activeModel
    ? withoutProviderPrefix(getTriggerDisplayModelName(activeModel), activeModel.driverKind)
    : null;
  const revealActiveModel = useCallback(() => {
    setSearchQuery("");
    if (!isLocked || showLockedInstanceSidebar) setRequestedInstanceId(props.activeInstanceId);
    // A model picked from the open legacy section stays in it, so open the
    // section again when it was folded since.
    if (activeModel && foldsAsLegacy(activeModel, isPinnedModel)) {
      const { instanceId } = activeModel;
      setExpandedLegacySections((expanded) =>
        expanded.has(instanceId) ? expanded : new Set(expanded).add(instanceId),
      );
    }
    window.requestAnimationFrame(() => {
      const selected = listRegionRef.current?.querySelector<HTMLElement>("[data-selected]");
      selected?.scrollIntoView({ block: "nearest" });
      focusSearchInput();
    });
  }, [
    activeModel,
    focusSearchInput,
    isLocked,
    isPinnedModel,
    props.activeInstanceId,
    showLockedInstanceSidebar,
  ]);
  const tuningBridge = useMemo<ModelPickerTuningBridge>(
    () => ({
      activeModelLabel,
      revealActiveModel,
      registerStepper: (stepper) => {
        stepperRef.current = stepper;
      },
    }),
    [activeModelLabel, revealActiveModel],
  );

  if (!paneFocused) return null;

  const pickerBody = (
    <div
      className={cn(
        "relative flex min-h-0 overflow-hidden",
        hasTuning ? "h-72 w-full" : "h-screen max-h-96 w-screen max-w-80",
        "flex-col",
      )}
    >
      {/* Locked provider header (only shown in locked mode) */}
      {isLocked && !showLockedInstanceSidebar && LockedProviderIcon && lockedHeaderLabel && (
        <div className="flex items-center gap-2 px-4 py-3 border-b">
          <LockedProviderIcon className="size-5 shrink-0" />
          <span className="font-medium text-sm">{lockedHeaderLabel}</span>
        </div>
      )}

      {showTabs && (
        <ModelPickerTabs
          selectedInstanceId={isSearching ? null : selectedInstanceId}
          onSelectInstance={handleSelectInstance}
          instanceEntries={sidebarInstanceEntries}
          showFavorites={!isLocked}
          onAddProviders={isLocked ? undefined : openProviderSettings}
        />
      )}

      {/* Main content area */}
      <Combobox
        inline
        items={allModelKeys}
        filteredItems={filteredModelKeys}
        filter={null}
        autoHighlight
        open
        value={selectedRow ? itemKey(selectedRow) : null}
        onItemHighlighted={(modelKey) => {
          highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
        }}
        onValueChange={(modelKey, eventDetails) => {
          if (typeof modelKey !== "string") {
            return;
          }
          if (modelKey === legacyFold?.key) {
            toggleLegacySection(legacyFold.instanceId);
            return;
          }
          const target = filteredModelByKey.get(modelKey);
          if (!target) return;
          // With a tuning footer, a pointer pick of another row switches the
          // model in place; keyboard picks and re-picking the active row close.
          const pointerPick =
            hasTuning && !(eventDetails.event instanceof KeyboardEvent) && selectedRow !== target;
          handleModelSelect(target.slug, target.instanceId, target.favorite, pointerPick);
        }}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Search: no field chrome, just the magnifier and a hairline under it.
              The magnifier lines up with the favorites star above it. */}
          {/* A label, so a click anywhere on the row lands in the field. */}
          <label className="flex h-9 shrink-0 cursor-text items-center gap-2 border-b ps-[13px] pe-3">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground/55" aria-hidden />
            <ComboboxInput
              ref={searchInputRef}
              className="[&_input]:font-sans h-full border-0 bg-transparent shadow-none ring-0 before:hidden has-focus-visible:ring-0 dark:bg-transparent *:data-[slot=combobox-input]:h-full *:data-[slot=combobox-input]:px-0 *:data-[slot=combobox-input]:text-[13px] *:data-[slot=combobox-input]:placeholder:text-muted-foreground/55"
              inputClassName="border-0 shadow-none ring-0 focus-visible:ring-0"
              placeholder="Search models..."
              aria-label="Search models"
              showTrigger={false}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  props.onRequestClose?.();
                  return;
                }
                if (
                  (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
                  searchQuery.length === 0 &&
                  stepperRef.current?.(e.key === "ArrowRight" ? 1 : -1)
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Enter" && highlightedModelKeyRef.current) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.preventDefault();
                  e.stopPropagation();
                  if (highlightedModelKeyRef.current === legacyFold?.key) {
                    toggleLegacySection(legacyFold.instanceId);
                    return;
                  }
                  const target = filteredModelByKey.get(highlightedModelKeyRef.current);
                  if (target) handleModelSelect(target.slug, target.instanceId, target.favorite);
                  return;
                }
                e.stopPropagation();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              size="sm"
            />
          </label>

          {/* Model list */}
          <div ref={listRegionRef} className="relative min-h-0 flex-1">
            <ComboboxList className="model-picker-list flex size-full flex-col gap-px p-1">
              {filteredModelKeys.map((modelKey, index) => {
                if (modelKey === legacyFold?.key) {
                  return (
                    <ComboboxItem
                      key={modelKey}
                      hideIndicator
                      index={index}
                      value={modelKey}
                      aria-expanded={legacyFold.expanded}
                      data-model-picker-legacy-section=""
                      contentClassName="flex w-full min-w-0 items-center gap-2"
                      // The model rows' geometry; the chevron takes the star's column.
                      className="group min-h-8 w-full cursor-pointer rounded-md py-1 ps-2 pe-1 text-muted-foreground transition-colors data-highlighted:bg-muted data-highlighted:text-foreground"
                    >
                      <span className="min-w-0 flex-1 truncate text-left text-[13px] leading-snug">
                        Legacy models
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">
                        {legacyFold.legacyCount === 1
                          ? "1 model"
                          : `${legacyFold.legacyCount} models`}
                      </span>
                      <span className="inline-flex size-5 shrink-0 items-center justify-center">
                        {/* The trigger's chevron, turned: an icon new to this chunk would
                            split the shared lucide chunks and cost the chat route a file. */}
                        <ChevronDownIcon
                          className={cn(
                            "size-3.5 transition-transform",
                            !legacyFold.expanded && "-rotate-90",
                          )}
                        />
                      </span>
                    </ComboboxItem>
                  );
                }
                const model = filteredModelByKey.get(modelKey);
                const row = rowStateByKey.get(modelKey);
                if (!model || !row) {
                  return null;
                }
                return (
                  <ModelListRow
                    key={modelKey}
                    index={index}
                    model={model}
                    instanceId={model.instanceId}
                    driverKind={model.driverKind}
                    providerDisplayName={model.instanceDisplayName}
                    providerAccentColor={model.instanceAccentColor}
                    value={modelKey}
                    effortLabel={row.effortLabel}
                    isFavorite={row.isFavorite}
                    showProvider={isSearching || selectedInstanceId === "favorites"}
                    preferShortName={!isLocked}
                    useTriggerLabel={isLocked && !showLockedInstanceSidebar}
                    jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                    onToggleFavorite={() =>
                      updateClientModelFavorites((current) =>
                        toggleModelFavorite(current, row.favorite),
                      )
                    }
                  />
                );
              })}
            </ComboboxList>
          </div>
          <ComboboxEmpty className="not-empty:py-6 empty:h-0 text-xs font-normal leading-snug">
            No models found
          </ComboboxEmpty>
          {updateRequiredNotices.map(({ instanceId, notice }) => (
            <p
              key={instanceId}
              className="shrink-0 border-t px-3 py-2 text-xs leading-snug text-muted-foreground"
              data-model-picker-update-notice=""
            >
              {notice}
            </p>
          ))}
        </div>
      </Combobox>
    </div>
  );

  return (
    <TooltipProvider delay={0}>
      {hasTuning ? (
        <div
          data-morph-surface=""
          className="selection-glass-surface relative flex w-screen max-w-80 flex-col max-h-(--available-height) overflow-hidden rounded-lg border text-popover-foreground"
        >
          {pickerBody}
          <div className="border-t" data-slot="model-picker-tuning">
            <ModelPickerTuningBridgeContext.Provider value={tuningBridge}>
              {props.tuning}
            </ModelPickerTuningBridgeContext.Provider>
          </div>
        </div>
      ) : (
        <div
          data-morph-surface=""
          className="selection-glass-surface relative flex max-h-(--available-height) overflow-hidden rounded-lg border text-popover-foreground"
        >
          {pickerBody}
        </div>
      )}
    </TooltipProvider>
  );
});
