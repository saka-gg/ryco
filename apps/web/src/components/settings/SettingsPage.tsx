import { useRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@ryco/contracts";
import { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";
import { settingsSearchMessages } from "@ryco/client-runtime/i18n/messages/settingsSearch";
import {
  ActivityIcon,
  AppWindowIcon,
  ArrowLeftIcon,
  ArrowUpCircleIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  BotIcon,
  ChevronsUpDownIcon,
  DatabaseIcon,
  FolderIcon,
  GaugeIcon,
  GitBranchIcon,
  InboxIcon,
  InfoIcon,
  KeyboardIcon,
  LayersIcon,
  MessageSquareIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  PaletteIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  UserRoundIcon,
  BellIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import {
  APP_SIDEBAR_CHROME_INSET_TRANSITION_CLASS,
  COLLAPSED_APP_SIDEBAR_CHROME_INSET_CLASS,
} from "../../appChrome";
import { isElectron, isHostedHubMode } from "../../env";
import { usePrimaryEnvironmentId } from "../../environments/primary/context";
import {
  hasSavedEnvironmentRegistryHydrated,
  waitForSavedEnvironmentRegistryHydration,
} from "../../environments/runtime";
import { useAppSidebarCollapsed } from "../../hooks/useAppSidebarCollapsed";
import { useEnvironmentSettingsTarget } from "../../hooks/useEnvironmentSettingsTarget";
import { useSettingsPageTarget } from "../../hooks/useSettingsPageTarget";
import { useShowsHubAccount } from "../../hostedHub/hubAccount";
import { navigateHub } from "../../hostedHub/hubRoutes";
import { useTranslation } from "../../i18n";
import { useHostedNodePageDemand } from "../../hostedHub/useHostedNodePageDemand";
import { cn } from "../../lib/utils";
import { retainDesktopWorkspaceInteractiveScope } from "../../platform/desktopWorkspace";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { DeviceIcon } from "../DeviceIcon";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useActiveIndicator } from "../ui/useActiveIndicator";
import { buildKeybindingSearchEntries } from "./keybindingSearchEntries";
import {
  preloadSettingsSection,
  SettingsDevicePage,
  settingsDeviceReady,
  SettingsDeviceOfflineBanner,
  SettingsPartsProvider,
  SettingsSectionPanel,
} from "./SettingsSectionPanels";
import {
  DeviceStatusDot,
  useSettingsDeviceFacts,
  useSettingsDeviceText,
} from "./SettingsDeviceCards";
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  resolveSettingsDeviceTab,
  resolveSettingsPageSection,
  settingsLocationKey,
  settingsSection,
  type SettingsDevicePartId,
  type SettingsLocationSearch,
  type SettingsPageSectionId,
} from "./settingsRegistry";
import {
  describeSettingsSearchEntry,
  filterSettingsSearchEntries,
  readSettingsReach,
  readSettingsSearchScope,
  buildSettingsSearchIndex,
  settingsSearchEntryDestination,
  type SettingsSearchEntry,
} from "./settingsSearchIndex";
import {
  settingsSearchRevealTarget,
  takeSettingsReveal,
  useSettingsSearchRevealStore,
  type SettingsSearchTarget,
} from "./settingsSearchReveal";
import {
  settingsSectionAppOnly,
  settingsSectionListed,
  settingsSectionOpensHub,
  settingsSectionShown,
  settingsStorageReachable,
  type SettingsReach,
} from "./settingsSections.logic";
import { SettingsCard, SettingsChip, SettingsEmpty } from "./settingsLayout";
import { useRelativeLabelTick } from "../../hooks/useRelativeTimeTick";
import { splitDeviceBarChoices, type SettingsNodeStatus } from "./settingsDevices.logic";
import {
  useSettingsDevices,
  type SettingsDeviceChoice,
  type SettingsDevicesModel,
} from "./useSettingsDevices";
import { useSettingsSubsections } from "./useSettingsSubsections";
import { sectionHasSharedSettings } from "./sharedSettings/sharedSettingsCatalog";
import { useSharedRowsDevice } from "./sharedSettings/sharedSettingsSource";
import {
  SharedSettingsModeProvider,
  type SharedSettingsModeValue,
} from "./sharedSettings/sharedSettingsMode";

/** Each section's nav icon. Typed over every section, so a new one fails typecheck until drawn. */
const SETTINGS_SECTION_ICONS: Readonly<Record<SettingsPageSectionId, LucideIcon>> = {
  appearance: PaletteIcon,
  keybindings: KeyboardIcon,
  notifications: BellIcon,
  account: UserRoundIcon,
  chat: MessageSquareIcon,
  inbox: InboxIcon,
  projects: FolderIcon,
  "source-control": GitBranchIcon,
  providers: BlocksIcon,
  usage: GaugeIcon,
  plugins: PlugIcon,
  apps: AppWindowIcon,
  "agent-control": BotIcon,
  devices: MonitorSmartphoneIcon,
  "add-device": PlusIcon,
  device: MonitorIcon,
  updates: ArrowUpCircleIcon,
  data: DatabaseIcon,
  diagnostics: ActivityIcon,
  about: InfoIcon,
};

export { preloadSettingsSection } from "./SettingsSectionPanels";

/** Whether a section keeps rows on a device (a device's own page does). */
function sectionKeepsDeviceRows(section: SettingsPageSectionId): boolean {
  return settingsSection(section).parts.some(
    (storage) => storage === "device" || storage === "device-read",
  );
}

/** Whether the device bar offers "All devices" there (given two devices): shared rows, or Providers' table. */
function sectionOffersAllDevices(section: SettingsPageSectionId): boolean {
  return sectionHasSharedSettings(section) || section === "providers";
}

/** Whether a section shows the device bar: it keeps rows on a device. */
function sectionUsesDevice(section: SettingsPageSectionId): boolean {
  return section !== "device" && sectionKeepsDeviceRows(section);
}

function PanelFallback() {
  const t = useTranslation(settingsMessages);
  return (
    <div className="flex flex-col gap-9" aria-busy="true" aria-label={t("page.loading")}>
      {[3, 2].map((rows) => (
        <div key={rows}>
          <Skeleton className="mb-3 h-3.5 w-28" />
          <SettingsCard>
            {Array.from({ length: rows }, (_, row) => (
              <div
                key={row}
                className="flex items-center gap-6 border-t border-border/60 px-5 py-4 first:border-t-0"
              >
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3 w-40" />
                  <Skeleton className="h-2.5 w-64 max-w-full" />
                </div>
                <Skeleton className="h-7 w-32" />
              </div>
            ))}
          </SettingsCard>
        </div>
      ))}
    </div>
  );
}

/** Leave the settings page for wherever the reader came from. */
export function useLeaveSettings() {
  const router = useRouter();
  return useCallback(() => {
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void router.navigate({ to: "/", replace: true });
  }, [router]);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

const ESCAPE_OWNER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * An open popup takes Escape before the page. Some popups stay mounted while
 * closed, inert (the sidebar Omnifield's menu), and must not hold the key.
 */
function hasOpenEscapeOwner(): boolean {
  return Array.from(document.querySelectorAll(ESCAPE_OWNER_SELECTOR)).some(
    (element) => element.closest("[inert]") === null,
  );
}

/** A nav entry: a section, or one device's page. */
type NavKey = SettingsPageSectionId | `device:${string}`;

function deviceNavKey(environmentId: EnvironmentId): NavKey {
  return `device:${environmentId}`;
}

const NAV_ITEM_CLASS =
  "group/nav flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] outline-hidden transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring";

function NavButton(props: {
  readonly navKey: NavKey;
  readonly active: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly trailing?: ReactNode;
  readonly className?: string;
  readonly onSelect: () => void;
  readonly onIntent?: () => void;
  readonly subsections: ReturnType<typeof useSettingsSubsections>;
}) {
  const { subsections } = props;
  return (
    <div className="flex flex-col">
      <button
        type="button"
        data-nav-key={props.navKey}
        onClick={props.onSelect}
        onPointerEnter={props.onIntent}
        onFocus={props.onIntent}
        aria-current={props.active ? "page" : undefined}
        className={cn(
          NAV_ITEM_CLASS,
          props.active
            ? "font-medium text-foreground"
            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          props.className,
        )}
      >
        {props.icon}
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        {props.trailing}
      </button>
      {props.active && subsections.sections.length > 1 ? (
        <div className="settings-subsections-enter relative my-1 ml-[1.0625rem] flex flex-col border-l border-border/70 pl-2">
          {subsections.sections.map(({ id, title, element }) => {
            const current = subsections.active === element;
            return (
              <button
                key={id}
                type="button"
                aria-current={current ? "location" : undefined}
                className={cn(
                  "relative truncate rounded-sm py-1 pr-2 pl-2.5 text-left text-xs outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  current
                    ? "text-foreground before:absolute before:top-1/2 before:-left-[calc(0.5rem+1px)] before:h-4 before:w-px before:-translate-y-1/2 before:bg-foreground"
                    : "text-muted-foreground/80 hover:text-foreground",
                )}
                onClick={() => {
                  if (element.hasAttribute("data-settings-action")) element.click();
                  element.scrollIntoView({
                    block: "start",
                    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
                      ? "instant"
                      : "smooth",
                  });
                }}
              >
                {title}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function SettingsNav({
  sections,
  devices,
  primaryEnvironmentId,
  activeKey,
  subsections,
  onSelectSection,
  onSelectDevice,
}: {
  readonly sections: ReadonlyArray<SettingsPageSectionId>;
  readonly devices: ReadonlyArray<SettingsDeviceChoice>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly activeKey: NavKey;
  readonly subsections: ReturnType<typeof useSettingsSubsections>;
  readonly onSelectSection: (section: SettingsPageSectionId) => void;
  readonly onSelectDevice: (environmentId: EnvironmentId) => void;
}) {
  const t = useTranslation(settingsMessages);
  const { listRef, rect, animate } = useActiveIndicator(activeKey);
  const iconClass = (active: boolean) =>
    cn(
      "size-4 shrink-0 transition-colors",
      active ? "text-foreground" : "text-muted-foreground/70",
    );
  return (
    <nav
      aria-label={t("nav.label")}
      className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r border-border/70 px-3 pt-4 pb-6 md:flex lg:w-60"
    >
      <div ref={listRef} className="relative isolate flex flex-col">
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 -z-10 rounded-lg bg-accent",
            animate &&
              "transition-[transform,height,opacity] duration-(--app-motion-duration-stack) ease-(--app-motion-ease)",
            rect ? "opacity-100" : "opacity-0",
          )}
          style={{
            top: 0,
            height: rect?.height ?? 0,
            transform: `translateY(${rect?.top ?? 0}px)`,
          }}
        />
        {SETTINGS_GROUPS.map((group, groupIndex) => {
          const groupSections = sections.filter(
            (id) => settingsSection(id).group === group.id && id !== "device",
          );
          const groupDevices = group.id === "devices" ? devices : [];
          if (groupSections.length === 0 && groupDevices.length === 0) return null;
          return (
            <div
              key={group.id}
              role="group"
              aria-label={t(`group.${group.id}`)}
              className={cn("flex flex-col gap-px", groupIndex > 0 && "mt-4")}
            >
              <div className="flex h-7 items-center px-2.5 text-[11px] font-medium text-muted-foreground">
                {t(`group.${group.id}`)}
              </div>
              {groupSections.map((id) => {
                const Icon = SETTINGS_SECTION_ICONS[id];
                const active = activeKey === id;
                const link = settingsSectionOpensHub(id, { hosted: isHostedHubMode() });
                return (
                  <NavButton
                    key={id}
                    navKey={id}
                    active={active}
                    icon={<Icon className={iconClass(active)} />}
                    label={t(`section.${id}.title`)}
                    trailing={
                      link ? (
                        <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/nav:opacity-60" />
                      ) : undefined
                    }
                    onSelect={() => onSelectSection(id)}
                    onIntent={() => void preloadSettingsSection(id)}
                    subsections={subsections}
                  />
                );
              })}
              {groupDevices.map((device) => {
                const key = deviceNavKey(device.environmentId);
                const active = activeKey === key;
                return (
                  <NavButton
                    key={key}
                    navKey={key}
                    active={active}
                    className="pl-[1.375rem]"
                    icon={<DeviceStatusDot status={device.status} />}
                    label={device.label}
                    trailing={
                      device.environmentId === primaryEnvironmentId && !isHostedHubMode() ? (
                        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10.5px] text-muted-foreground">
                          {t("nav.thisDevice")}
                        </span>
                      ) : undefined
                    }
                    onSelect={() => onSelectDevice(device.environmentId)}
                    onIntent={() => void preloadSettingsSection("device")}
                    subsections={subsections}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </nav>
  );
}

/** Narrow widths swap the side nav for a compact section picker. */
function CompactSectionPicker({
  sections,
  devices,
  activeKey,
  activeLabel,
  onSelectSection,
  onSelectDevice,
}: {
  readonly sections: ReadonlyArray<SettingsPageSectionId>;
  readonly devices: ReadonlyArray<SettingsDeviceChoice>;
  readonly activeKey: NavKey;
  readonly activeLabel: string;
  readonly onSelectSection: (section: SettingsPageSectionId) => void;
  readonly onSelectDevice: (environmentId: EnvironmentId) => void;
}) {
  const t = useTranslation(settingsMessages);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="outline" size="sm" className="mb-6 w-full justify-between md:hidden">
            <span className="truncate">{activeLabel}</span>
            <ChevronsUpDownIcon className="size-3.5 opacity-60" />
          </Button>
        }
      />
      <MenuPopup align="start" className="max-h-[60dvh] min-w-56 overflow-y-auto">
        {SETTINGS_GROUPS.map((group) => {
          const groupSections = sections.filter(
            (id) => settingsSection(id).group === group.id && id !== "device",
          );
          const groupDevices = group.id === "devices" ? devices : [];
          if (groupSections.length === 0 && groupDevices.length === 0) return null;
          return (
            <MenuRadioGroup key={group.id} value={activeKey}>
              <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
                {t(`group.${group.id}`)}
              </div>
              {groupSections.map((id) => (
                <MenuRadioItem
                  key={id}
                  value={id}
                  onClick={() => onSelectSection(id)}
                  onPointerEnter={() => void preloadSettingsSection(id)}
                  onFocus={() => void preloadSettingsSection(id)}
                >
                  {t(`section.${id}.title`)}
                </MenuRadioItem>
              ))}
              {groupDevices.map((device) => (
                <MenuRadioItem
                  key={device.environmentId}
                  value={deviceNavKey(device.environmentId)}
                  onClick={() => onSelectDevice(device.environmentId)}
                >
                  <span className="flex items-center gap-2 pl-2">
                    <DeviceStatusDot status={device.status} />
                    {device.label}
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

const DEVICE_PILL_CLASS =
  "inline-flex h-6 max-w-56 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** The device bar's other devices, past its pills: searchable, with their status. */
function DeviceBarMore({
  choices,
  onSelect,
}: {
  readonly choices: ReadonlyArray<SettingsDeviceChoice>;
  readonly onSelect: (environmentId: EnvironmentId) => void;
}) {
  const t = useTranslation(settingsMessages);
  const deviceText = useSettingsDeviceText();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const normalized = query.trim().toLowerCase();
  const matches = normalized
    ? choices.filter((choice) => choice.label.toLowerCase().includes(normalized))
    : choices;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn(DEVICE_PILL_CLASS, "border-border text-foreground hover:bg-accent/60")}
          >
            {t("deviceBar.more")}
            <span className="text-muted-foreground tabular-nums">{choices.length}</span>
          </button>
        }
      />
      <PopoverPopup align="start" className="w-64 p-0">
        <div className="flex flex-col gap-1 p-1.5">
          <Input
            size="sm"
            type="search"
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("deviceBar.search")}
            aria-label={t("deviceBar.search")}
          />
          <div
            role="list"
            aria-label={t("deviceBar.otherDevices")}
            className="flex max-h-64 flex-col overflow-y-auto"
          >
            {matches.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                {t("deviceBar.noMatch")}
              </p>
            ) : (
              matches.map((choice) => (
                <button
                  key={choice.environmentId}
                  type="button"
                  role="listitem"
                  disabled={choice.disabled}
                  title={choice.status ? deviceText.statusLabel(choice.status) : undefined}
                  onClick={() => {
                    setOpen(false);
                    setQuery("");
                    onSelect(choice.environmentId);
                  }}
                  className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-hidden hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
                >
                  <DeviceStatusDot status={choice.status} />
                  <span className="truncate">{choice.label}</span>
                </button>
              ))
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * "Values for: [All devices] [device pills]" at the top of a section with rows
 * stored on a device. A device pill moves the settings target, as the device
 * menu did, and never opens a second target; its rows show that device's own
 * values. "All devices" (sections with shared rows, two or more devices) shows
 * every device's value in each shared row; the other device rows keep showing
 * the chosen device. Past five devices the rest sit in "More", with a search.
 */
function DeviceBar({
  model,
  allDevices,
  onShowDevice,
}: {
  readonly model: SettingsDevicesModel;
  /** "All devices" is offered: whether it is chosen, and how to choose it. */
  readonly allDevices: { readonly selected: boolean; readonly select: () => void } | null;
  readonly onShowDevice: (environmentId: EnvironmentId) => void;
}) {
  const t = useTranslation(settingsMessages);
  const deviceText = useSettingsDeviceText();
  if (model.choices.length === 0) return null;
  const { pills, more } = splitDeviceBarChoices(model.choices, model.value);
  const pillClass = (selected: boolean) =>
    cn(
      DEVICE_PILL_CLASS,
      selected
        ? "border-foreground bg-foreground text-background"
        : "border-border text-foreground hover:bg-accent/60",
    );
  return (
    <div
      role="group"
      aria-label={t("deviceBar.label")}
      data-testid="settings-device-bar"
      className="mb-8 flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 px-2.5 py-2"
    >
      <span className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <LayersIcon aria-hidden className="size-3.5" />
        {t("deviceBar.valuesFor")}
      </span>
      {allDevices ? (
        <button
          type="button"
          aria-pressed={allDevices.selected}
          onClick={allDevices.select}
          className={pillClass(allDevices.selected)}
        >
          {t("deviceBar.allDevices")}
        </button>
      ) : null}
      {pills.map((choice) => {
        const selected = choice.environmentId === model.value && !allDevices?.selected;
        return (
          <button
            key={choice.environmentId}
            type="button"
            aria-pressed={selected}
            disabled={choice.disabled}
            title={choice.status ? deviceText.statusLabel(choice.status) : undefined}
            onClick={() => onShowDevice(choice.environmentId)}
            className={pillClass(selected)}
          >
            <DeviceStatusDot status={choice.status} />
            <span className="truncate">{choice.label}</span>
          </button>
        );
      })}
      {more.length > 0 ? <DeviceBarMore choices={more} onSelect={onShowDevice} /> : null}
    </div>
  );
}

/** A device page's header: icon, name, how this app reaches it, and its status. */
function DevicePageHeader({
  device,
  environmentId,
  label,
}: {
  readonly device: SettingsDeviceChoice | null;
  readonly environmentId: EnvironmentId | null;
  readonly label: string;
}) {
  const facts = useSettingsDeviceFacts(environmentId);
  const deviceText = useSettingsDeviceText();
  const nowMs = useRelativeLabelTick([device?.lastSeenAt ?? undefined]);
  return (
    <div className="flex items-center gap-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-[min(var(--radius-lg),0.625rem)] bg-muted text-muted-foreground">
        <DeviceIcon environmentId={environmentId} label={label} className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 className="truncate text-xl font-semibold tracking-[-0.015em] text-foreground">
          {label}
        </h2>
        <p
          className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground"
          data-testid="settings-destination-description"
        >
          {device ? <span>{deviceText.roleLine(device, facts.installationLabel)}</span> : null}
          {device ? <span aria-hidden>·</span> : null}
          <span className="inline-flex items-center gap-1.5">
            <DeviceStatusDot status={device?.status ?? null} />
            {deviceText.status(device, nowMs)}
          </span>
        </p>
      </div>
    </div>
  );
}

/**
 * The rows search finds, in the language showing (matching English too). Shortcuts list after
 * the settings themselves, so a word like "new" shows settings first.
 */
function useSettingsSearchEntries(): ReadonlyArray<SettingsSearchEntry> {
  const searchT = useTranslation(settingsSearchMessages);
  const keyboardT = useTranslation(settingsKeyboardMessages);
  return useMemo(
    () => [...buildSettingsSearchIndex(searchT), ...buildKeybindingSearchEntries(keyboardT)],
    [searchT, keyboardT],
  );
}

function SearchResults({
  query,
  results,
  deviceLabel,
  onPick,
}: {
  query: string;
  results: ReadonlyArray<SettingsSearchEntry>;
  deviceLabel: string | null;
  onPick: (entry: SettingsSearchEntry) => void;
}) {
  const t = useTranslation(settingsMessages);
  if (results.length === 0) {
    return (
      <SettingsEmpty
        icon={<SearchIcon />}
        title={t("search.noMatchTitle", { query })}
        description={t("search.noMatchDescription")}
        className="settings-panel-enter py-20"
      />
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="mb-2 px-0.5 text-xs text-muted-foreground">
        {t("search.resultCount", { count: results.length })}
      </p>
      {results.map((entry, index) => (
        <button
          key={`${entry.storage}:${entry.section}:${entry.title}`}
          type="button"
          onClick={() => onPick(entry)}
          onPointerEnter={() => void preloadSettingsSection(entry.section)}
          onFocus={() => void preloadSettingsSection(entry.section)}
          style={{ "--i": Math.min(index, 12) } as CSSProperties}
          className="settings-search-result group/result flex min-w-0 items-start gap-4 rounded-lg px-3 py-2.5 text-left outline-hidden ring-ring transition-colors hover:bg-accent/60 focus-visible:ring-2"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-foreground">{entry.title}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
              {entry.description}
            </span>
          </span>
          <span className="mt-0.5 shrink-0 text-[11px] text-muted-foreground/80">
            {describeSettingsSearchEntry(entry, entry.storage === "device" ? deviceLabel : null, t)}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * "All devices" with the device bar's device unusable: why only shared rows show, said once
 * under the device bar.
 */
function SharedRowsOnlyNotice({
  label,
  connected,
}: {
  readonly label: string;
  readonly connected: boolean;
}) {
  const t = useTranslation(settingsMessages);
  return (
    <p
      className="-mt-3 mb-6 px-0.5 text-xs leading-relaxed text-muted-foreground"
      data-testid="settings-shared-rows-only"
    >
      {t(connected ? "notice.sharedRowsNoAccess" : "notice.sharedRowsOffline", { device: label })}
    </p>
  );
}

/** Why the shown device's rows are not on screen, said once under the device bar. */
function DeviceNotice({
  devicePage,
  section,
  reach,
  label,
  environmentId,
  connected,
  status,
  machine,
}: {
  /** A device's page explains each part it cannot show; only its connection is said here. */
  readonly devicePage: boolean;
  readonly section: SettingsPageSectionId;
  readonly reach: SettingsReach;
  readonly label: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly connected: boolean;
  readonly status: SettingsNodeStatus | null;
  readonly machine: { readonly online: boolean; readonly canConnect: boolean } | null;
}) {
  const t = useTranslation(settingsMessages);
  const className =
    "mb-9 rounded-[min(var(--radius-xl),0.875rem)] border border-dashed border-border/80 py-12";
  if (label === null) {
    return (
      <SettingsEmpty
        icon={<MonitorIcon />}
        title={t("notice.chooseDeviceTitle")}
        description={t("notice.chooseDeviceDescription")}
        className={className}
      />
    );
  }
  if (!connected) {
    return (
      <SettingsEmpty
        icon={<DeviceIcon environmentId={environmentId} label={label} />}
        title={t(
          (machine && !machine.online) || status === "offline"
            ? "notice.deviceOffline"
            : machine?.canConnect || status === "connecting"
              ? "notice.deviceConnecting"
              : "notice.deviceNotConnected",
          { device: label },
        )}
        description={
          machine && !machine.online
            ? t("notice.availableOnReconnect")
            : t("notice.connectToManage", { device: label })
        }
        className={className}
      />
    );
  }
  const deviceParts = settingsSection(section).parts.filter(
    (storage) => storage === "device" || storage === "device-read",
  );
  if (!devicePage && !deviceParts.some((storage) => settingsStorageReachable(storage, reach))) {
    return (
      <SettingsEmpty
        icon={<ShieldIcon />}
        title={t("notice.noAccessTitle")}
        description={t("notice.noAccessDescription", { device: label })}
        className={className}
      />
    );
  }
  return null;
}

/**
 * Where the page is, as its route's address says, and how to move it. The
 * `/settings` route passes it; a page rendered on its own keeps its place in
 * the settings store only.
 */
export interface SettingsPageLocation {
  readonly search: SettingsLocationSearch;
  readonly replace: (search: SettingsLocationSearch) => void;
}

export function SettingsPage({
  location,
}: { readonly location?: SettingsPageLocation | undefined } = {}) {
  const t = useTranslation(settingsMessages);
  const leaveSettings = useLeaveSettings();
  const appSidebarCollapsed = useAppSidebarCollapsed();
  const storeSection = useSettingsDialogStore((s) => s.section);
  const storeDeviceTab = useSettingsDialogStore((s) => s.deviceTab);
  const setSection = useSettingsDialogStore((s) => s.setSection);
  const setDeviceTab = useSettingsDialogStore((s) => s.setDeviceTab);
  const setDeviceView = useSettingsDialogStore((s) => s.setDeviceView);
  const closeSettings = useSettingsDialogStore((s) => s.closeSettings);
  const hosted = isHostedHubMode();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const pageTarget = useSettingsPageTarget();
  const {
    environmentId: targetEnvironmentId,
    target,
    isPrimary: targetIsPrimary,
    roleFresh,
    desktopWorkspaceMachine,
  } = pageTarget;
  const reach = readSettingsReach(pageTarget);

  const [searchQuery, setSearchQuery] = useState("");
  // One list of devices for the nav's device items and the device bar.
  const devices = useSettingsDevices({
    targetEnvironmentId,
    targetLabel: target?.nodeLabel ?? "",
    targetConnected: target?.connected === true,
    targetMachine: desktopWorkspaceMachine,
    onSelect: () => setSearchQuery(""),
  });

  const listedSections = SETTINGS_SECTIONS.map((section) => section.id).filter(
    (id) => id !== "device" && settingsSectionListed(id, reach),
  );
  const requestedSection = resolveSettingsPageSection(storeSection);
  const sectionShown = (id: SettingsPageSectionId) =>
    id === "device"
      ? target !== null
      : settingsSectionShown(id, reach) && !settingsSectionOpensHub(id, reach);
  // A page inside a section that is not offered here (the website adds devices elsewhere) shows it.
  const requestedParent = settingsSection(requestedSection).within;
  const effectiveSection: SettingsPageSectionId = sectionShown(requestedSection)
    ? requestedSection
    : requestedParent !== undefined && sectionShown(requestedParent)
      ? requestedParent
      : (listedSections.find((id) => !settingsSectionOpensHub(id, reach)) ?? "appearance");
  // The account's connected apps list every device themselves.
  const signedIn = useShowsHubAccount();
  const desktopApps = reach.desktopHub && effectiveSection === "apps";
  const accountApps = desktopApps && signedIn;
  const signInForApps = desktopApps && !signedIn;
  const usesDevice =
    effectiveSection === "device" || (sectionUsesDevice(effectiveSection) && !accountApps);
  const parentSection = settingsSection(effectiveSection).within ?? null;
  // A section kept on a device the page cannot read yet (not connected, or its
  // role unknown) stays asked for while another shows, so the page returns to it
  // once the device connects.
  const requestedWaitsForDevice =
    effectiveSection !== requestedSection &&
    !settingsDeviceReady(target) &&
    sectionKeepsDeviceRows(requestedSection);
  // "All devices" or the chosen device, for sections with shared rows, and Providers' table.
  const deviceView = useSettingsDialogStore((s) => s.deviceView);
  const allDevicesSection = sectionOffersAllDevices(effectiveSection);
  const allDevicesOffered = devices.choices.length >= 2 && allDevicesSection;
  const showAllDevices = allDevicesOffered && deviceView === "all";
  const showDevice = useCallback(
    (environmentId: EnvironmentId) => {
      setDeviceView("device");
      devices.select(environmentId);
    },
    [devices, setDeviceView],
  );
  // "All devices" while the device bar's device cannot be used (offline, or not this reader's to
  // change): shared rows still show, through another device this client may write now, and
  // write every device they can reach (offline ones catch up). Rows stored on one device wait
  // for it. A hosted grant is already unwritable while its role snapshot is stale. Providers has
  // no shared rows: its table reads every device itself, and the editor waits for the bar's device.
  const chosenDeviceUsable =
    settingsDeviceReady(target) && settingsStorageReachable("device", reach);
  const sharedRowsEnvironmentId = useSharedRowsDevice(
    showAllDevices && !chosenDeviceUsable && sectionHasSharedSettings(effectiveSection),
    primaryEnvironmentId,
  );
  const sharedRowsTarget = useEnvironmentSettingsTarget(sharedRowsEnvironmentId);
  const sharedRowsReach = readSettingsReach(sharedRowsTarget);
  const sharedRowsOnly =
    sharedRowsEnvironmentId !== null &&
    settingsDeviceReady(sharedRowsTarget.target) &&
    settingsStorageReachable("device", sharedRowsReach);
  const sharedSettingsMode = useMemo(
    (): SharedSettingsModeValue => ({
      mode:
        showAllDevices || targetEnvironmentId === null
          ? { kind: "all" }
          : { kind: "device", environmentId: targetEnvironmentId },
      showDevice,
      targetLabel: showAllDevices ? (target?.nodeLabel ?? null) : null,
      lastSeenAt: (environmentId) =>
        devices.choices.find((choice) => choice.environmentId === environmentId)?.lastSeenAt ??
        null,
    }),
    [devices.choices, showAllDevices, showDevice, target?.nodeLabel, targetEnvironmentId],
  );
  // An old id keeps its tab (`security` opens Security) through the redirect.
  const deviceTab = resolveSettingsDeviceTab(storeSection, storeDeviceTab);
  const normalizedTab = effectiveSection === "device" ? deviceTab : null;

  useEffect(() => {
    if (!usesDevice || !isElectron || !targetEnvironmentId || targetIsPrimary) return;
    return retainDesktopWorkspaceInteractiveScope(targetEnvironmentId);
  }, [usesDevice, targetEnvironmentId, targetIsPrimary]);
  // Hosted settings show the node the selection cursor is on, and their address
  // names no node, so the page holds that node's demand while it shows its values.
  useHostedNodePageDemand(usesDevice ? targetEnvironmentId : null);

  useEffect(() => {
    if ((hosted && !roleFresh) || requestedWaitsForDevice) return;
    // Only the section this render saw: the address may have moved it since.
    if (useSettingsDialogStore.getState().section !== storeSection) return;
    if (storeSection !== effectiveSection) setSection(effectiveSection, normalizedTab);
  }, [
    effectiveSection,
    hosted,
    normalizedTab,
    requestedWaitsForDevice,
    roleFresh,
    setSection,
    storeSection,
  ]);

  // The address and the store say the same place. An address that changed
  // without this page (a link, Back, Forward) moves the store; otherwise the
  // store's place, once settled, is written back by replacing the entry. The
  // device and its view ride along outside hosted mode, whose address names no
  // node (and so no node's own values either: a hosted view stays in the store).
  const locationKey = location ? settingsLocationKey(location.search) : null;
  const syncedLocationKey = useRef<string | null>(null);
  // The address's device while the device list may still be loading (the saved
  // devices are read after the first render): it moves the target once listed,
  // and the address keeps it meanwhile. `over` is the target it waits over; the
  // reader choosing another device drops it.
  const pendingLocationDevice = useRef<{
    readonly device: EnvironmentId;
    readonly over: EnvironmentId | null;
  } | null>(null);
  const [savedDevicesLoaded, setSavedDevicesLoaded] = useState(hasSavedEnvironmentRegistryHydrated);
  // The devices a choice may move the target to, one id per line.
  const selectableDeviceIds = devices.choices
    .filter((choice) => !choice.disabled)
    .map((choice) => choice.environmentId)
    .join("\n");
  const showLocationDevice = useEffectEvent((environmentId: EnvironmentId) =>
    devices.select(environmentId),
  );
  useEffect(() => {
    if (!location || locationKey === null) return;
    // Only a listed device moves the target. An unknown one waits while the saved
    // devices load, and is written over after.
    const moveToLocationDevice = (environmentId: EnvironmentId): boolean => {
      if (!selectableDeviceIds.split("\n").includes(environmentId)) return false;
      showLocationDevice(environmentId);
      return true;
    };
    const devicesStillLoading = (): boolean => {
      if (savedDevicesLoaded || hasSavedEnvironmentRegistryHydrated()) return false;
      void waitForSavedEnvironmentRegistryHydration().then(() => setSavedDevicesLoaded(true));
      return true;
    };
    if (locationKey !== syncedLocationKey.current) {
      syncedLocationKey.current = locationKey;
      pendingLocationDevice.current = null;
      const { section, tab, device, view } = location.search;
      const state = useSettingsDialogStore.getState();
      const moveSection =
        section !== undefined && (section !== state.section || (tab ?? null) !== state.deviceTab);
      if (moveSection && section) state.setSection(section, tab ?? null);
      // A named device shows its own values unless the address says every device's.
      const moveView =
        !hosted &&
        device !== undefined &&
        sectionOffersAllDevices(resolveSettingsPageSection(section ?? state.section)) &&
        state.deviceView !== (view ?? "device");
      if (moveView) state.setDeviceView(view ?? "device");
      let moveDevice = false;
      if (!hosted && device !== undefined && device !== targetEnvironmentId) {
        moveDevice = moveToLocationDevice(device as EnvironmentId);
        if (!moveDevice && devicesStillLoading()) {
          pendingLocationDevice.current = {
            device: device as EnvironmentId,
            over: targetEnvironmentId,
          };
        }
      }
      if (moveSection || moveView || moveDevice) return;
    }
    const pending = pendingLocationDevice.current;
    if (pending) {
      if (pending.over !== targetEnvironmentId) {
        pendingLocationDevice.current = null;
      } else if (moveToLocationDevice(pending.device)) {
        pendingLocationDevice.current = null;
        return;
      } else if (!devicesStillLoading()) {
        pendingLocationDevice.current = null;
      }
    }
    if ((hosted && !roleFresh) || storeSection !== effectiveSection) return;
    const shownDevice =
      !hosted && usesDevice ? (pendingLocationDevice.current?.device ?? targetEnvironmentId) : null;
    const next: SettingsLocationSearch = {
      section: effectiveSection,
      ...(shownDevice ? { device: shownDevice } : {}),
      ...(shownDevice && allDevicesSection && deviceView === "all" ? { view: "all" } : {}),
      ...(normalizedTab ? { tab: normalizedTab } : {}),
    };
    const nextKey = settingsLocationKey(next);
    if (nextKey === locationKey) return;
    syncedLocationKey.current = nextKey;
    location.replace(next);
  }, [
    allDevicesSection,
    deviceView,
    effectiveSection,
    hosted,
    location,
    locationKey,
    normalizedTab,
    roleFresh,
    savedDevicesLoaded,
    selectableDeviceIds,
    storeSection,
    targetEnvironmentId,
    usesDevice,
  ]);

  // The command palette can ask for a row before this page mounts; a request
  // that arrives while it shows replaces any search in progress.
  const revealRequest = useSettingsSearchRevealStore((state) => state.request);
  const [searchTarget, setSearchTarget] = useState<SettingsSearchTarget | null>(revealRequest);
  if (revealRequest !== null && revealRequest !== searchTarget) {
    setSearchTarget(revealRequest);
    setSearchQuery("");
  }
  useEffect(() => {
    if (revealRequest) takeSettingsReveal(revealRequest);
  }, [revealRequest]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchEntries = useSettingsSearchEntries();
  const searchResults = filterSettingsSearchEntries(
    searchQuery,
    readSettingsSearchScope(pageTarget),
    searchEntries,
  );

  const [restoreSignal, setRestoreSignal] = useState(0);
  const handleRestored = useCallback(() => setRestoreSignal((value) => value + 1), []);

  const activeKey: NavKey =
    effectiveSection === "device" && targetEnvironmentId
      ? deviceNavKey(targetEnvironmentId)
      : (parentSection ?? effectiveSection);
  const panelKey = `${effectiveSection}:${usesDevice ? (targetEnvironmentId ?? "") : ""}`;
  // A device page's tab is a place of its own: its sections, its scroll, its reveal.
  const placeKey = normalizedTab ? `${panelKey}:${normalizedTab}` : panelKey;
  const subsections = useSettingsSubsections(placeKey, normalizedQuery.length > 0, searchTarget);
  const { contentRef: setSubsectionRoot } = subsections;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const setScrollRef = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element;
      setSubsectionRoot(element);
    },
    [setSubsectionRoot],
  );
  // A new section starts at its top; a search jump scrolls itself into place.
  const scrolledPlaceKey = useRef(placeKey);
  useLayoutEffect(() => {
    if (scrolledPlaceKey.current === placeKey) return;
    scrolledPlaceKey.current = placeKey;
    if (!searchTarget) scrollRef.current?.scrollTo({ top: 0 });
  }, [placeKey, searchTarget]);

  const selectSection = (section: SettingsPageSectionId) => {
    if (settingsSectionOpensHub(section, reach)) {
      // On the website the Hub account is a page of its own, never a section of this one.
      closeSettings();
      navigateHub({ kind: "account", section: "overview" });
      return;
    }
    setSearchTarget(null);
    setSearchQuery("");
    setSection(section);
  };
  const selectDevice = (environmentId: EnvironmentId) => {
    setSearchTarget(null);
    setSearchQuery("");
    setSection("device");
    devices.select(environmentId);
  };

  // Escape leaves settings unless something on the page wants the key first.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (hasOpenEscapeOwner()) return;
      if (isEditableTarget(event.target)) {
        if (event.target === searchInputRef.current && searchQuery) {
          setSearchQuery("");
          return;
        }
        (event.target as HTMLElement).blur();
        return;
      }
      leaveSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leaveSettings, searchQuery]);

  // "/" jumps to search from anywhere on the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const searching = normalizedQuery.length > 0;
  const targetLabel = target?.nodeLabel ?? null;
  const targetChoice =
    devices.choices.find((choice) => choice.environmentId === targetEnvironmentId) ?? null;
  const targetStatus = targetChoice?.status ?? null;
  const devicePage = effectiveSection === "device" && target !== null;
  const sectionTitle = t(`section.${effectiveSection}.title`);
  const activeLabel = devicePage
    ? (targetLabel ?? sectionTitle)
    : t(`section.${parentSection ?? effectiveSection}.title`);

  return (
    <SidebarInset
      data-slot="settings-page"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground"
    >
      <SettingsPartsProvider
        value={
          sharedRowsOnly
            ? {
                reach: sharedRowsReach,
                target: sharedRowsTarget.target,
                primaryEnvironmentId,
                onRestored: handleRestored,
                sharedRowsOnly,
              }
            : { reach, target, primaryEnvironmentId, onRestored: handleRestored }
        }
      >
        <SharedSettingsModeProvider value={sharedSettingsMode}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <header
              className={cn(
                "flex shrink-0 items-center gap-3 border-b border-border/70 pr-3 sm:pr-4",
                APP_SIDEBAR_CHROME_INSET_TRANSITION_CLASS,
                appSidebarCollapsed ? COLLAPSED_APP_SIDEBAR_CHROME_INSET_CLASS : "pl-4 sm:pl-5",
                isElectron
                  ? "drag-region h-[52px] wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+0.75rem)]"
                  : "h-14",
              )}
            >
              <h1 className="shrink-0 text-sm font-semibold tracking-tight">{t("page.title")}</h1>
              <div className="relative ml-auto w-full max-w-72 min-w-0 md:ml-6 md:max-w-80">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70"
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(event) => {
                    setSearchTarget(null);
                    setSearchQuery(event.target.value);
                  }}
                  placeholder={t("search.placeholder")}
                  aria-label={t("search.placeholder")}
                  className="h-8 w-full rounded-lg border border-transparent bg-muted/60 pr-9 pl-8 text-[13px] outline-hidden transition-[background-color,border-color,box-shadow] placeholder:text-muted-foreground/70 hover:bg-muted focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/20 [&::-webkit-search-cancel-button]:appearance-none"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label={t("search.clear")}
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                ) : (
                  <Kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">
                    /
                  </Kbd>
                )}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("page.close")}
                        className="text-muted-foreground hover:text-foreground"
                        onClick={leaveSettings}
                      >
                        <XIcon />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom">
                    {t.rich("page.closeTooltip", {
                      kbd: (chunks) => (
                        <Kbd key="kbd" className="ml-1">
                          {chunks}
                        </Kbd>
                      ),
                    })}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </header>

            <div className="flex min-h-0 min-w-0 flex-1">
              <SettingsNav
                sections={listedSections}
                devices={devices.choices}
                primaryEnvironmentId={primaryEnvironmentId}
                activeKey={activeKey}
                subsections={subsections}
                onSelectSection={selectSection}
                onSelectDevice={selectDevice}
              />
              <div
                ref={setScrollRef}
                className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
              >
                <div className="mx-auto w-full max-w-[52rem] px-5 pt-8 pb-24 sm:px-8 lg:px-10 lg:pt-10">
                  <CompactSectionPicker
                    sections={listedSections}
                    devices={devices.choices}
                    activeKey={activeKey}
                    activeLabel={activeLabel}
                    onSelectSection={selectSection}
                    onSelectDevice={selectDevice}
                  />
                  {searching ? (
                    <SearchResults
                      query={searchQuery.trim()}
                      results={searchResults}
                      deviceLabel={targetLabel}
                      onPick={(entry) => {
                        const destination = settingsSearchEntryDestination(entry, {
                          target: targetEnvironmentId,
                          primary: primaryEnvironmentId,
                        });
                        setSearchTarget(settingsSearchRevealTarget(entry));
                        setSearchQuery("");
                        setSection(destination.section, destination.deviceTab);
                        if (
                          destination.environmentId &&
                          destination.environmentId !== targetEnvironmentId
                        )
                          devices.select(destination.environmentId);
                      }}
                    />
                  ) : (
                    <div key={`${panelKey}:${restoreSignal}`} className="settings-panel-enter">
                      <header className={cn("min-w-0", parentSection ? "mb-4" : "mb-8")}>
                        {parentSection ? (
                          // The page inside has a heading of its own, which changes with its steps.
                          <Button
                            size="xs"
                            variant="ghost"
                            className="-ml-2 text-muted-foreground"
                            onClick={() => selectSection(parentSection)}
                          >
                            <ArrowLeftIcon aria-hidden />
                            {t(`section.${parentSection}.title`)}
                          </Button>
                        ) : devicePage ? (
                          <DevicePageHeader
                            device={targetChoice}
                            environmentId={targetEnvironmentId}
                            label={targetLabel ?? ""}
                          />
                        ) : (
                          <>
                            <h2 className="text-xl font-semibold tracking-[-0.015em] text-foreground">
                              {t(`section.${effectiveSection}.title`)}
                            </h2>
                            <p
                              className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground"
                              data-testid="settings-destination-description"
                            >
                              {t(`section.${effectiveSection}.description`)}
                              {settingsSectionAppOnly(effectiveSection) ? (
                                <SettingsChip icon={<AppWindowIcon aria-hidden />}>
                                  {t("page.thisApp")}
                                </SettingsChip>
                              ) : null}
                            </p>
                          </>
                        )}
                      </header>
                      {usesDevice &&
                      !devicePage &&
                      !(signInForApps && devices.choices.length < 2) ? (
                        <DeviceBar
                          model={devices}
                          allDevices={
                            allDevicesOffered
                              ? {
                                  selected: showAllDevices,
                                  select: () => setDeviceView("all"),
                                }
                              : null
                          }
                          onShowDevice={showDevice}
                        />
                      ) : null}
                      {devicePage && !settingsDeviceReady(target) && targetStatus === "offline" ? (
                        <SettingsDeviceOfflineBanner label={targetLabel ?? ""} />
                      ) : sharedRowsOnly ? (
                        <SharedRowsOnlyNotice
                          label={targetLabel ?? ""}
                          connected={settingsDeviceReady(target)}
                        />
                      ) : usesDevice && (!devicePage || !settingsDeviceReady(target)) ? (
                        <DeviceNotice
                          devicePage={devicePage}
                          section={effectiveSection}
                          reach={reach}
                          label={targetLabel}
                          environmentId={targetEnvironmentId}
                          connected={settingsDeviceReady(target)}
                          status={targetStatus}
                          machine={desktopWorkspaceMachine}
                        />
                      ) : null}
                      <Suspense fallback={<PanelFallback />}>
                        {effectiveSection === "device" ? (
                          <SettingsDevicePage
                            tab={deviceTab}
                            onTabChange={(tab: SettingsDevicePartId) => {
                              setSearchTarget(null);
                              setDeviceTab(tab);
                            }}
                          />
                        ) : (
                          <SettingsSectionPanel
                            section={effectiveSection}
                            devices={{
                              choices: devices.choices,
                              onOpen: selectDevice,
                              select: devices.select,
                            }}
                          />
                        )}
                      </Suspense>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </SharedSettingsModeProvider>
      </SettingsPartsProvider>
    </SidebarInset>
  );
}
