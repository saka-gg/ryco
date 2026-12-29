import {
  BarChart3Icon,
  BlocksIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PanelLeftOpenIcon,
  FolderTreeIcon,
  InboxIcon,
  PanelLeftCloseIcon,
  SettingsIcon,
} from "lucide-react";
import React, { memo, useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams, useRouter } from "@tanstack/react-router";
import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { sidebarMessages } from "@ryco/client-runtime/i18n/messages/sidebar";
import { APP_BASE_NAME, APP_STAGE_LABEL, APP_VERSION } from "../../branding";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTranslation } from "../../i18n";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { useAccountIdentity, useAccountProfileRead } from "../../hostedHub/accountIdentity";
import { useShowsHubAccount } from "../../hostedHub/hubAccount";
import { openHubPage, type HubPageName } from "../../hostedHub/hubNavigation";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { preloadSettingsPage, SETTINGS_ROUTE_PATH } from "../../settingsRoute";
import {
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RycoLetterMark } from "../RycoLetterMark";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { useIdleLazyComponentReady } from "../../lib/idleLazyComponent";
import { preloadableLazy } from "../../lib/preloadableLazy";
import { cn } from "../../lib/utils";
import { stepNavigationHistory } from "../../lib/navigationHistory";
import type { SidebarMode } from "../../uiStateStore";

const SIDEBAR_HEADER_ACTION_CLASS_NAME =
  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground/70 outline-hidden ring-ring transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2";

/** Keep the end of the app's own history. Browser history.length includes other sites. */
export function NavigationHistoryButtons() {
  const t = useTranslation(sidebarMessages);
  const { history } = useRouter();
  const [end, setEnd] = useState(() => history.location.state.__TSR_index);
  const index = useLocation({ select: (location) => location.state.__TSR_index });
  useEffect(
    () =>
      history.subscribe(({ location, action }) => {
        const next = location.state.__TSR_index;
        setEnd((last) => (action.type === "PUSH" ? next : Math.max(last, next)));
      }),
    [history],
  );

  return (["back", "forward"] as const).map((direction) => {
    const back = direction === "back";
    const Icon = back ? ChevronLeftIcon : ChevronRightIcon;
    const label = t(back ? "header.back" : "header.forward");
    return (
      <button
        key={direction}
        type="button"
        aria-label={label}
        title={label}
        disabled={back ? !history.canGoBack() : index >= end}
        onClick={() => stepNavigationHistory(history, direction)}
        className={cn(
          SIDEBAR_HEADER_ACTION_CLASS_NAME,
          "pointer-events-auto size-7 justify-center disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent [-webkit-app-region:no-drag]",
        )}
      >
        <Icon className="size-4" />
      </button>
    );
  });
}

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
  mode,
  onModeChange,
}: {
  isElectron: boolean;
  mode: SidebarMode;
  onModeChange: (mode: SidebarMode) => void;
}) {
  const t = useTranslation(sidebarMessages);
  const { open, toggleSidebar } = useSidebar();
  const toggleLabel = t(open ? "header.hideSidebar" : "header.showSidebar");
  const nextMode = mode === "inbox" ? "projects" : "inbox";
  const ModeIcon = mode === "inbox" ? InboxIcon : FolderTreeIcon;

  const actionButtons = (
    <div className="sidebar-header-actions ml-auto flex shrink-0 items-center gap-0.5">
      <NavigationHistoryButtons />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={toggleLabel}
              onClick={toggleSidebar}
              className={SIDEBAR_HEADER_ACTION_CLASS_NAME}
            >
              {open ? (
                <PanelLeftCloseIcon className="size-3.5" />
              ) : (
                <PanelLeftOpenIcon className="size-3.5" />
              )}
            </button>
          }
        />
        <TooltipPopup side="bottom" sideOffset={2}>
          {toggleLabel}
        </TooltipPopup>
      </Tooltip>
    </div>
  );

  const brandRow = (
    <div className="@container/sidebar-header flex w-full min-w-0 items-center gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              aria-label={t("brand.goToThreads")}
              className="ml-1 flex shrink-0 cursor-pointer items-center rounded-md outline-hidden ring-ring transition-opacity hover:opacity-80 focus-visible:ring-2"
              to="/"
            >
              <RycoLetterMark className="h-4.5 text-foreground" />
            </Link>
          }
        />
        {/* The release stage moved off the header with the wordmark badge, so
            the tooltip carries it — a Dev or Nightly build still has to be
            identifiable without opening settings. */}
        <TooltipPopup side={open ? "bottom" : "right"} sideOffset={2}>
          {!open ? <div>{t("brand.goToThreads")}</div> : null}
          {t("brand.versionTooltip", {
            name: APP_BASE_NAME,
            stage: APP_STAGE_LABEL,
            version: APP_VERSION,
          })}
        </TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t(nextMode === "inbox" ? "mode.showInbox" : "mode.showProjects")}
              aria-pressed={mode === "inbox"}
              onClick={() => onModeChange(nextMode)}
              className={cn(
                "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md outline-hidden ring-ring transition-colors focus-visible:ring-2 [-webkit-app-region:no-drag]",
                mode === "inbox"
                  ? "bg-primary/10 text-primary hover:bg-primary/15"
                  : "text-muted-foreground/70 hover:bg-accent hover:text-foreground",
              )}
            >
              <ModeIcon className="size-4" />
            </button>
          }
        />
        <TooltipPopup side="bottom" sideOffset={2}>
          {t(nextMode === "inbox" ? "mode.switchToInbox" : "mode.switchToProjects")}
        </TooltipPopup>
      </Tooltip>
      {actionButtons}
    </div>
  );

  return isElectron ? (
    <SidebarHeader className="drag-region h-[52px] flex-row items-center gap-2 px-4 py-0 pl-[90px] pr-1 wco:h-[env(titlebar-area-height)] wco:pl-[calc(env(titlebar-area-x)+1em)]">
      {brandRow}
    </SidebarHeader>
  ) : (
    <SidebarHeader className="gap-3 px-3 py-2 sm:gap-2.5 sm:px-4 sm:py-3">{brandRow}</SidebarHeader>
  );
});

/**
 * The Hub's pages about the account: its own page (signing out, installing or
 * updating the app) and the connected apps. The desktop workspace has no
 * connection menu to carry them, so they are one row here, alongside Settings
 * in the footer.
 */
function SidebarHubAccountEntry() {
  const t = useTranslation(sidebarMessages);
  const { isMobile, setOpenMobile } = useSidebar();
  const identity = useAccountIdentity();
  useAccountProfileRead();
  const open = (page: HubPageName) => {
    if (isMobile) setOpenMobile(false);
    openHubPage(page);
  };
  return (
    <SidebarMenu className="flex-1">
      <SidebarMenuItem className="flex items-center gap-1">
        <SidebarMenuButton
          size="sm"
          aria-label={t("account.label", { handle: identity.handle })}
          title={identity.handle}
          className="h-8 min-w-0 flex-1 text-muted-foreground"
          onClick={() => open("account")}
        >
          <span
            aria-hidden
            className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-[10px] text-primary"
          >
            {identity.initial}
          </span>
          <span className="truncate">{identity.handle}</span>
        </SidebarMenuButton>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("account.apps")}
                onClick={() => open("apps")}
                className={cn(SIDEBAR_HEADER_ACTION_CLASS_NAME, "size-8 justify-center")}
              >
                <BlocksIcon className="size-3.5" />
              </button>
            }
          />
          <TooltipPopup side="top" sideOffset={2}>
            {t("account.apps")}
          </TooltipPopup>
        </Tooltip>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

// The pill shows only once something can be updated, so its planning, runner
// and dialog load in an idle slot after the shell instead of with it.
const LazySidebarUpdateEverythingPill = preloadableLazy(() =>
  import("./SidebarUpdateEverythingPill").then((module) => module.SidebarUpdateEverythingPill),
);

/** Loads the pill's chunk now; once it has, the footer mounts the pill on its first render. */
export const preloadSidebarUpdateEverythingPill = LazySidebarUpdateEverythingPill.preload;

function DeferredSidebarUpdateEverythingPill() {
  const ready = useIdleLazyComponentReady(LazySidebarUpdateEverythingPill, "Update pill");
  return ready ? <LazySidebarUpdateEverythingPill /> : null;
}

// Shown only while a machine runs low, so it loads in an idle slot like the update pill.
const LazySidebarHostPressureWarning = preloadableLazy(() =>
  import("./SidebarHostPressureWarning").then((module) => module.SidebarHostPressureWarning),
);

/** Loads the warning's chunk now; once it has, the sidebar mounts the warning on its first render. */
export const preloadSidebarHostPressureWarning = LazySidebarHostPressureWarning.preload;

function DeferredSidebarHostPressureWarning(props: { readonly environmentId: EnvironmentId }) {
  const ready = useIdleLazyComponentReady(LazySidebarHostPressureWarning, "Machine warning");
  return ready ? <LazySidebarHostPressureWarning environmentId={props.environmentId} /> : null;
}

/** The machine the warning watches: the open thread's node, else this app's own. */
function useHostPressureEnvironmentId(): EnvironmentId | null {
  const routeEnvironmentId = useParams({
    strict: false,
    select: (params) => resolveThreadRouteRef(params)?.environmentId ?? null,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return routeEnvironmentId ?? primaryEnvironmentId;
}

function SidebarUtilities() {
  const t = useTranslation(sidebarMessages);
  const { open, isMobile, setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  // hosted-capability: routed node
  const statisticsCapability = useHostedRpcCapability(WS_METHODS.serverGetStatistics, null);
  const openSettings = useSettingsDialogStore((s) => s.openSettings);
  const handleSettingsClick = useCallback(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
    openSettings();
  }, [isMobile, openSettings, setOpenMobile]);
  return (
    <div className="sidebar-utilities flex shrink-0 items-center gap-1">
      {statisticsCapability.allowed ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to="/statistics"
                aria-label={t("header.openStatistics")}
                aria-current={pathname === "/statistics" ? "page" : undefined}
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                }}
                className={cn(
                  SIDEBAR_HEADER_ACTION_CLASS_NAME,
                  "size-8 justify-center",
                  pathname === "/statistics" && "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
              >
                <BarChart3Icon className="size-3.5" />
              </Link>
            }
          />
          <TooltipPopup side={open ? "top" : "right"} sideOffset={2}>
            {t("header.statistics")}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t("header.settings")}
              aria-current={pathname === SETTINGS_ROUTE_PATH ? "page" : undefined}
              onClick={handleSettingsClick}
              // Settings opens imperatively, so intent preloading is ours:
              // the page chunk loads before the click instead of after it.
              onPointerEnter={preloadSettingsPage}
              onFocus={preloadSettingsPage}
              className={cn(
                SIDEBAR_HEADER_ACTION_CLASS_NAME,
                "size-8 justify-center",
                pathname === SETTINGS_ROUTE_PATH &&
                  "bg-sidebar-accent text-sidebar-accent-foreground",
              )}
            >
              <SettingsIcon className="size-3.5" />
            </button>
          }
        />
        <TooltipPopup side={open ? "top" : "right"} sideOffset={2}>
          {t("header.settings")}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const hostPressureEnvironmentId = useHostPressureEnvironmentId();
  // The web phone tier is frozen: it gets no new notices.
  const phone = usePresentationTier() === "phone";
  const showsHubAccount = useShowsHubAccount();
  return (
    <SidebarFooter className="gap-1">
      {hostPressureEnvironmentId !== null && !phone ? (
        <DeferredSidebarHostPressureWarning environmentId={hostPressureEnvironmentId} />
      ) : null}
      <DeferredSidebarUpdateEverythingPill />
      <div className="sidebar-footer-actions flex items-center justify-end gap-1">
        {showsHubAccount ? <SidebarHubAccountEntry /> : null}
        <SidebarUtilities />
      </div>
    </SidebarFooter>
  );
});
