import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { formatTime, localTimeZone } from "@ryco/shared/automationSchedule";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  ClockIcon,
  MessageSquareIcon,
  PlusIcon,
} from "lucide-react";
import type { ReactNode, Ref } from "react";

import { useTranslation } from "~/i18n";

import { ProjectFavicon } from "../../ProjectFavicon";
import type { SidebarProjectSnapshot } from "../../../sidebarProjectGrouping";
import { PAGE_BAR_CLASS, PAGE_BAR_TRAILING_WCO_INSET_CLASS } from "../../../appChrome";
import { usePageLeadingInsetClass } from "../../../hooks/usePageLeadingInsetClass";
import { cn } from "../../../lib/utils";
import { Menu, MenuPopup, MenuTrigger } from "../../ui/menu";
import { useAutomationProjectCounts } from "../data/useAutomationProjectCounts";
import { isChatsAutomationSnapshot } from "../data/chatsAutomationScope.logic";
import { Countdown } from "./Ticking";
import { ScheduleButton, Tip } from "./scheduleControls";
import { focusCheckedItemOnEntry } from "./menuFocus";
import type {
  DialogLimit,
  DialogQueueLine,
} from "@ryco/client-runtime/state/automations/dialogModel";
import { queueChangesLabel, queueRunsLabel } from "@ryco/client-runtime/state/automations/words";

export interface AutomationsPageHeaderProps {
  readonly project: SidebarProjectSnapshot;
  readonly projects: readonly SidebarProjectSnapshot[];
  /** The shown project's counts, live. */
  readonly currentCounts: { readonly schedules: number; readonly waiting: number };
  readonly editing: boolean;
  readonly limit: DialogLimit;
  /**
   * Why "New schedule" is off besides the limit — a hosted reader's role, or
   * no device of the project could be read — or null.
   */
  readonly lockedReason: string | null;
  /** The project lives on more than one device (the cap names the device). */
  readonly multiDevice: boolean;
  readonly queue: DialogQueueLine;
  readonly newButtonRef: Ref<HTMLButtonElement>;
  readonly onSwitchProject: (projectKey: string) => void;
  readonly onNew: (origin: HTMLElement) => void;
  /** A queue part was chosen: select that row. */
  readonly onShowRow: (rowKey: string) => void;
}

export function AutomationsPageHeader({ newButtonRef, ...props }: AutomationsPageHeaderProps) {
  const t = useTranslation(automationsMessages);
  const { project, limit, editing } = props;
  const name = project.displayName;
  const fullWhy = limit.allFull
    ? isChatsAutomationSnapshot(project)
      ? t("header.fullWithoutProject", { count: limit.perProject })
      : t("header.fullProject", { count: limit.perProject, project: name })
    : undefined;
  return (
    <AutomationsPageBar>
      <span className="ad-slash" aria-hidden="true">
        /
      </span>
      <ProjectSwitcher
        project={project}
        projects={props.projects}
        currentCounts={props.currentCounts}
        editing={editing}
        onSwitchProject={props.onSwitchProject}
      />
      <div className="ad-stats">
        {limit.show ? (
          <span className="ad-cap tnum" data-full={limit.full ? "" : undefined}>
            {props.multiDevice && limit.deviceLabel
              ? t("header.activeOnDevice", {
                  active: limit.active,
                  max: limit.perProject,
                  device: limit.deviceLabel,
                })
              : t("header.active", { active: limit.active, max: limit.perProject })}
          </span>
        ) : null}
        <span className="ad-sp" />
        <QueueLine queue={props.queue} editing={editing} onShowRow={props.onShowRow} />
        <Tip label={t("header.timesLocal")}>
          <span className="ad-tz">
            <ClockIcon aria-hidden="true" />
            {localTimeZone()}
          </span>
        </Tip>
      </div>
      <ScheduleButton
        className="ad-new"
        ref={newButtonRef}
        disabled={editing}
        off={limit.allFull}
        offReason={props.lockedReason}
        ariaDescription={fullWhy}
        tip={limit.allFull ? t("header.fullTip") : t("header.newTip")}
        ariaKeyShortcuts="N"
        dataAct="new"
        onAction={(event) => props.onNew(event.currentTarget)}
      >
        <PlusIcon />
        {t("empty.newSchedule")}
      </ScheduleButton>
    </AutomationsPageBar>
  );
}

export function AutomationsPageBar({ children }: { readonly children?: ReactNode }) {
  const t = useTranslation(automationsMessages);
  const leading = usePageLeadingInsetClass(true, "pl-4");
  return (
    <header
      className={cn(PAGE_BAR_CLASS, "ad-head pr-4", leading, PAGE_BAR_TRAILING_WCO_INSET_CLASS)}
    >
      <h1 className="ad-title">{t("header.title")}</h1>
      {children}
    </header>
  );
}

/** A project's favicon; "No project" shows a chat glyph (it has no folder of its own). */
function ScopeFavicon(props: { readonly project: SidebarProjectSnapshot }) {
  const { project } = props;
  if (isChatsAutomationSnapshot(project))
    return <MessageSquareIcon className="ad-fav" aria-hidden="true" />;
  return (
    <ProjectFavicon
      environmentId={project.environmentId}
      cwd={project.cwd}
      projectId={project.id}
      customAvatarContentHash={project.customAvatarContentHash ?? null}
      fallbackName={project.displayName}
      className="ad-fav"
    />
  );
}

function ProjectSwitcher(props: {
  readonly project: SidebarProjectSnapshot;
  readonly projects: readonly SidebarProjectSnapshot[];
  readonly currentCounts: { readonly schedules: number; readonly waiting: number };
  readonly editing: boolean;
  readonly onSwitchProject: (projectKey: string) => void;
}) {
  const t = useTranslation(automationsMessages);
  const { project } = props;
  const counts = useAutomationProjectCounts(props.projects);
  const face = (
    <>
      <ScopeFavicon project={project} />
      <span className="ad-trunc">{project.displayName}</span>
      <ChevronsUpDownIcon className="ad-switch-ic" aria-hidden="true" />
    </>
  );
  const label = t("header.switchProject", { project: project.displayName });
  // One draft at a time: the project can't change under an open editor.
  if (props.editing)
    return (
      <Tip label={t("header.saveFirst")}>
        <button type="button" className="ad-switch" aria-label={label} aria-disabled="true">
          {face}
        </button>
      </Tip>
    );
  return (
    <Menu onOpenChange={(open) => (open ? counts.request() : counts.cancel())}>
      <MenuTrigger
        render={<button type="button" className="ad-switch" aria-label={label} data-act="switch" />}
      >
        {face}
      </MenuTrigger>
      <MenuPopup
        align="start"
        className="ad-menu ad-switch-menu"
        aria-label={t("header.project")}
        onFocus={focusCheckedItemOnEntry}
      >
        <MenuPrimitive.RadioGroup
          value={project.projectKey}
          onValueChange={(value) => {
            if (typeof value === "string" && value !== project.projectKey)
              props.onSwitchProject(value);
          }}
        >
          {props.projects.map((candidate) => {
            const known =
              candidate.projectKey === project.projectKey
                ? props.currentCounts
                : (counts.counts.get(candidate.projectKey) ?? null);
            const n = known?.schedules ?? 0;
            const w = known?.waiting ?? 0;
            return (
              <MenuPrimitive.RadioItem
                key={candidate.projectKey}
                value={candidate.projectKey}
                closeOnClick
                className="ad-mi"
                // Typeahead matches the name, not the favicon's initials or the count.
                label={candidate.displayName}
                aria-label={
                  known
                    ? w
                      ? t("header.projectItemWaiting", {
                          project: candidate.displayName,
                          schedules: t("header.schedules", { count: n }),
                          waiting: t("header.runsWaiting", { count: w }),
                        })
                      : t("header.projectItem", {
                          project: candidate.displayName,
                          schedules: t("header.schedules", { count: n }),
                        })
                    : candidate.displayName
                }
              >
                <ScopeFavicon project={candidate} />
                <span className="ad-mi-t">
                  <span className="ad-mi-l ad-trunc">{candidate.displayName}</span>
                </span>
                <span className="ad-mi-a" aria-hidden="true">
                  {w ? <span className="ad-glyph" data-g="awaiting-approval" /> : null}
                  {known ? <span className="tnum">{n || "—"}</span> : null}
                </span>
                <span className="ad-mi-ck-slot">
                  <MenuPrimitive.RadioItemIndicator className="ad-mi-ck">
                    <CheckIcon aria-hidden="true" />
                  </MenuPrimitive.RadioItemIndicator>
                </span>
              </MenuPrimitive.RadioItem>
            );
          })}
        </MenuPrimitive.RadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/**
 * Runs waiting (time-boxed) · changes waiting (no deadline). Each part
 * selects that schedule; the selected one is left out of it.
 */
function QueueLine(props: {
  readonly queue: DialogQueueLine;
  readonly editing: boolean;
  readonly onShowRow: (rowKey: string) => void;
}) {
  const t = useTranslation(automationsMessages);
  const { runs, changes } = props.queue;
  if (!runs && !changes) return null;
  const off = props.editing || undefined;
  return (
    <div className="ad-queue" role="group" aria-label={t("header.waitingForYou")}>
      {runs ? (
        <button
          type="button"
          className="ad-q"
          data-act="q-run"
          aria-disabled={off}
          aria-label={queueRunsLabel(runs.count, runs.title, formatTime(runs.expiresAtMs), t)}
          onClick={() => {
            if (!props.editing) props.onShowRow(runs.first.key);
          }}
        >
          <span className="ad-glyph" data-g="awaiting-approval" aria-hidden="true" />
          <span>{t("header.runsWaiting", { count: runs.count })}</span>
          <span className="ad-q-sep" aria-hidden="true">
            ·
          </span>
          <Countdown className="ad-q-left tnum" expiresAtMs={runs.expiresAtMs} />
        </button>
      ) : null}
      {runs && changes ? <span className="ad-q-div" aria-hidden="true" /> : null}
      {changes ? (
        <button
          type="button"
          className="ad-q"
          data-act="q-prop"
          aria-disabled={off}
          aria-label={queueChangesLabel(changes.count, t)}
          onClick={() => {
            if (!props.editing) props.onShowRow(changes.first.key);
          }}
        >
          <span className="ad-glyph" data-g="pending-create" aria-hidden="true" />
          <span>{t("header.changesWaiting", { count: changes.count })}</span>
        </button>
      ) : null}
    </div>
  );
}
