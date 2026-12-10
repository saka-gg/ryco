import {
  BarChart3Icon,
  FolderTreeIcon,
  InboxIcon,
  PanelLeftCloseIcon,
  SettingsIcon,
} from "lucide-react";
import React, { memo, useCallback, useEffect } from "react";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { sidebarMessages } from "@ryco/client-runtime/i18n/messages/sidebar";
import { APP_BASE_NAME, APP_STAGE_LABEL, APP_VERSION } from "../../branding";
import { isHostedHubMode } from "../../env";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTranslation } from "../../i18n";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { loadAccountProfile, useAccountIdentity } from "../../hostedHub/accountIdentity";
import { navigateHub } from "../../hostedHub/hubRoutes";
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
import type { SidebarMode } from "../../uiStateStore";

const SIDEBAR_HEADER_ACTION_CLASS_NAME =
  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground/70 outline-hidden ring-ring transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2";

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
  const { isMobile, setOpenMobile, toggleSidebar } = useSidebar();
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
  const nextMode = mode === "inbox" ? "projects" : "inbox";
  const ModeIcon = mode === "inbox" ? InboxIcon : FolderTreeIcon;

  const actionButtons = (
    <div className="ml-auto flex shrink-0 items-center gap-0.5">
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
                  // Reserve narrow headers for the mode, settings, and collapse controls.
                  "@max-[10rem]/sidebar-header:hidden",
                  pathname === "/statistics" && "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
              >
                <BarChart3Icon className="size-3.5" />
              </Link>
            }
          />
          <TooltipPopup side="bottom" sideOffset={2}>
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
                pathname === SETTINGS_ROUTE_PATH &&
                  "bg-sidebar-accent text-sidebar-accent-foreground",
              )}
            >
              <SettingsIcon className="size-3.5" />
            </button>
          }
        />
        <TooltipPopup side="bottom" sideOffset={2}>
          {t("header.settings")}
        </TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t("header.hideSidebar")}
              onClick={toggleSidebar}
              className={SIDEBAR_HEADER_ACTION_CLASS_NAME}
            >
              <PanelLeftCloseIcon className="size-3.5" />
            </button>
          }
        />
        <TooltipPopup side="bottom" sideOffset={2}>
          {t("header.hideSidebar")}
        </TooltipPopup>
      </Tooltip>
    </div>
  );

  const brandRow = (
    <div className="@container/sidebar-header flex w-full min-w-0 items-center gap-2">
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
        <TooltipPopup side="bottom" sideOffset={2}>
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
    <SidebarHeader className="drag-region h-[52px] flex-row items-center gap-2 px-4 py-0 pl-[90px] wco:h-[env(titlebar-area-height)] wco:pl-[calc(env(titlebar-area-x)+1em)]">
      {brandRow}
    </SidebarHeader>
  ) : (
    <SidebarHeader className="gap-3 px-3 py-2 sm:gap-2.5 sm:px-4 sm:py-3">{brandRow}</SidebarHeader>
  );
});

/**
 * The hosted account's page — signing out, installing or updating the app — on
 * the Hub. The desktop workspace has no connection menu to carry them, so they
 * are one entry here, the way Settings is one entry in the header.
 */
function SidebarHubAccountEntry() {
  const t = useTranslation(sidebarMessages);
  const { isMobile, setOpenMobile } = useSidebar();
  const identity = useAccountIdentity();
  useEffect(() => loadAccountProfile(), []);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          size="sm"
          aria-label={t("account.label", { handle: identity.handle })}
          className="text-muted-foreground"
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            navigateHub({ kind: "account", section: "overview" });
          }}
        >
          <span
            aria-hidden
            className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-[10px] text-primary"
          >
            {identity.initial}
          </span>
          <span className="truncate">{identity.handle}</span>
        </SidebarMenuButton>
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

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const hostPressureEnvironmentId = useHostPressureEnvironmentId();
  // The web phone tier is frozen: it gets no new notices.
  const phone = usePresentationTier() === "phone";
  return (
    <SidebarFooter className="p-2">
      {hostPressureEnvironmentId !== null && !phone ? (
        <DeferredSidebarHostPressureWarning environmentId={hostPressureEnvironmentId} />
      ) : null}
      <DeferredSidebarUpdateEverythingPill />
      {isHostedHubMode() ? <SidebarHubAccountEntry /> : null}
    </SidebarFooter>
  );
});
