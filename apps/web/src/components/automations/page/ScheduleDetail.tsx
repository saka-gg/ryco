/**
 * The selected schedule: its heading and actions, the read-only sentence
 * (when + where), the model line, warnings, the blocks waiting on the user,
 * When, Prompt and the run history. Every fact once.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import {
  activeScheduleCount,
  runsInWords,
  isScheduleActive,
  isSchedulePaused,
  scheduleModelLabel,
  type ScheduleRow,
} from "@ryco/client-runtime/state/agentControl";
import type { AgentControlAutomationDefinition, ServerProvider } from "@ryco/contracts";
import { clockChange, phrase, validateScheduleDefinition } from "@ryco/shared/automationSchedule";
import {
  BanIcon,
  CircleAlertIcon,
  ClockIcon,
  EllipsisVerticalIcon,
  FilePenIcon,
  PauseIcon,
  PlayIcon,
} from "lucide-react";
import { useId } from "react";

import { useTranslation } from "~/i18n";

import { useSharingPrivacy } from "../../../sharingMode";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { runtimeModeConfig } from "../../chat/sessionPolicyPresentation";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import type { ProjectAutomationsCheckout } from "../data/useProjectAutomations";
import { useScheduleChats } from "../data/useProjectChats";
import { ActiveRunBlock, DueRunBlock, LapsedBlock, ProposalBlock, hasBlocks } from "./DetailBlocks";
import { RunHistory } from "./RunHistory";
import { useScheduleWords } from "../scheduleWords";
import { RelativeTime } from "./Ticking";
import { ScheduleButton, Tip, type ScheduleActions } from "./scheduleControls";
import type { DialogRow } from "@ryco/client-runtime/state/automations/dialogModel";
import { detailVerb, scheduleWhenLine } from "@ryco/client-runtime/state/automations/words";
import { heartbeatChatWords } from "./heartbeatChats.logic";
import { WebhookPanel } from "./webhook/WebhookPanel";

/** The prompt clamps to three lines past this many characters. */
const PROMPT_CLAMP_CHARS = 220;

/**
 * "Runs **every 2 hours until Oct 20** in **the main checkout** on **This
 * device**." — the read-only sentence the editor turns into tokens. A
 * heartbeat names its chat: "in **an existing chat** called **Fix CI**".
 */
export function ScheduleSentence(props: {
  readonly verb: string;
  readonly definition: AgentControlAutomationDefinition;
  readonly deviceLabel: string;
  readonly nowMs: number;
  /** What a heartbeat's chat reads as (`heartbeatChatWords`). */
  readonly chat: string | null;
}) {
  const t = useTranslation(automationsMessages);
  const ex = props.definition.execution;
  return (
    <p className="ad-sentence-ro">
      {props.verb} <b>{phrase(props.definition.schedule, props.nowMs)}</b> {t("sentence.in")}{" "}
      <b>{runsInWords(ex, t)}</b>
      {ex.target !== undefined && props.chat ? (
        <>
          {" "}
          {t("sentence.called")} <b>{props.chat}</b>
        </>
      ) : null}
      {ex.target === undefined && ex.envMode === "worktree" && ex.baseRef ? (
        <>
          {" "}
          {t("sentence.off")} <b className="ad-ref">{ex.baseRef}</b>
        </>
      ) : null}{" "}
      {t.rich("detail.onDevice", { device: <b key="device">{props.deviceLabel}</b> })}
    </p>
  );
}

/** Provider mark, model (with effort) · permissions. */
export function ScheduleModelLine(props: {
  readonly definition: AgentControlAutomationDefinition;
  readonly providers: readonly ServerProvider[];
}) {
  const t = useTranslation(automationsMessages);
  const ex = props.definition.execution;
  const provider = props.providers.find(
    (candidate) => candidate.instanceId === ex.modelSelection.instanceId,
  );
  return (
    <p className="ad-meta">
      {provider ? (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={provider.displayName ?? provider.instanceId}
          className="ad-prov"
          iconClassName="size-3.5"
        />
      ) : null}
      <span>{scheduleModelLabel(ex.modelSelection, props.providers, { effort: true })}</span>
      <span className="ad-sep" aria-hidden="true">
        ·
      </span>
      <span>{runtimeModeConfig[ex.runtimeMode].label}</span>
      {props.definition.runPolicy === "run-without-asking" ? (
        <>
          <span className="ad-sep" aria-hidden="true">
            ·
          </span>
          <span>{t("detail.runsWithoutAsking")}</span>
        </>
      ) : null}
    </p>
  );
}

export interface ScheduleDetailProps {
  readonly item: DialogRow;
  readonly checkout: ProjectAutomationsCheckout;
  /** The checkout's rows (retry rules). */
  readonly scheduleRows: readonly ScheduleRow[];
  readonly projectName: string;
  readonly nowMs: number;
  readonly historyOpen: boolean;
  readonly promptOpen: boolean;
  readonly focusRunId: string | null;
  readonly actions: ScheduleActions;
}

export function ScheduleDetail(props: ScheduleDetailProps) {
  const t = useTranslation(automationsMessages);
  const words = useScheduleWords();
  const { item, checkout, nowMs, actions } = props;
  const row = item.row;
  const automation = row.automation;
  const def = row.def;
  const ex = def.execution;
  // Only a heartbeat names a chat; any other schedule needs no chat list.
  const chats = useScheduleChats(
    ex.target === undefined ? null : checkout.environmentId,
    checkout.projectId,
  );
  const privacy = useSharingPrivacy();
  const resumeWhyId = useId();
  const providers = checkout.providers.length ? checkout.providers : undefined;
  const lockedReason = checkout.disabledReason;
  const validation = validateScheduleDefinition(def, nowMs, providers ? { providers } : {});
  const paused = isSchedulePaused(automation);
  // Resuming is a save with `enabled` flipped, so the save rules apply.
  const resume = paused
    ? validateScheduleDefinition({ ...def, enabled: true }, nowMs, {
        activeCount: activeScheduleCount(checkout.snapshot),
        editingActive: false,
        projectName: props.projectName,
        ...(providers ? { providers } : {}),
      })
    : null;
  const modelGone = !!resume?.errors.model;
  const whenLine = scheduleWhenLine(row, nowMs, t, words);
  const dst = automation?.enabled && automation.nextRunAt ? clockChange(def.schedule, nowMs) : null;
  const longPrompt = ex.prompt.length > PROMPT_CLAMP_CHARS;

  return (
    <>
      <header className="ad-dh">
        <div className="ad-dh-t">
          <h2 className="ad-dtitle">{row.title || t("detail.untitled")}</h2>
          {row.state === "paused" ? (
            <span className="ad-chip">
              <PauseIcon aria-hidden="true" />
              {t("detail.paused")}
            </span>
          ) : row.state === "finished" ? (
            <span className="ad-chip">{t("detail.finished")}</span>
          ) : null}
        </div>
        <div className="ad-dh-x">
          {/* A paused schedule whose model is gone gets one edit action, not two. */}
          {row.state !== "lapsed" && !modelGone ? (
            <ScheduleButton
              tip={t("detail.editTip")}
              offReason={lockedReason}
              ariaKeyShortcuts="E"
              dataAct="edit"
              onAction={() => actions.edit(item, "title")}
            >
              <FilePenIcon />
              {t("detail.edit")}
            </ScheduleButton>
          ) : null}
          {automation && !automation.cancelled ? (
            <>
              {/* A webhook schedule has no next run but takes requests until paused. */}
              {isScheduleActive(automation) ? (
                <ScheduleButton
                  offReason={lockedReason}
                  dataAct="pause"
                  onAction={() => actions.pause(item)}
                >
                  <PauseIcon />
                  {t("detail.pause")}
                </ScheduleButton>
              ) : paused && modelGone ? (
                <ScheduleButton
                  offReason={lockedReason}
                  dataAct="resume-model"
                  onAction={() => actions.edit(item, "model")}
                >
                  <FilePenIcon />
                  {t("detail.editModelToResume")}
                </ScheduleButton>
              ) : paused && resume?.errors.limit ? (
                <ScheduleButton
                  off
                  ariaDescribedBy={resumeWhyId}
                  dataAct="resume"
                  onAction={() => undefined}
                >
                  <PlayIcon />
                  {t("detail.resume")}
                </ScheduleButton>
              ) : paused ? (
                <ScheduleButton
                  offReason={lockedReason}
                  dataAct="resume"
                  onAction={() => actions.resume(item)}
                >
                  <PlayIcon />
                  {t("detail.resume")}
                </ScheduleButton>
              ) : null}
              <MoreActions item={item} lockedReason={lockedReason} actions={actions} />
            </>
          ) : null}
        </div>
      </header>
      <ScheduleSentence
        verb={detailVerb(row.state, t)}
        definition={def}
        deviceLabel={checkout.deviceLabel}
        nowMs={nowMs}
        chat={ex.target ? heartbeatChatWords(chats, ex.target.threadId, t, privacy) : null}
      />
      <ScheduleModelLine definition={def} providers={checkout.providers} />
      {validation.errors.model ? (
        <p className="ad-warnline">
          <CircleAlertIcon aria-hidden="true" />
          <span>{validation.errors.model}</span>
          {paused ? null : (
            <button
              type="button"
              className="ad-link"
              data-act="warn-edit"
              onClick={() => actions.edit(item, "model")}
            >
              {t("detail.editModel")}
            </button>
          )}
        </p>
      ) : resume?.errors.limit ? (
        <p className="ad-warnline" id={resumeWhyId}>
          <CircleAlertIcon aria-hidden="true" />
          <span>{resume.errors.limit}</span>
        </p>
      ) : null}
      {checkout.error && checkout.snapshot ? (
        <p className="ad-warnline" role="status">
          <CircleAlertIcon aria-hidden="true" />
          <span>{checkout.error}</span>
        </p>
      ) : null}
      {hasBlocks(row) ? (
        <div className="ad-blks">
          <ProposalBlock
            item={item}
            nowMs={nowMs}
            actions={actions}
            lockedReason={lockedReason}
            providers={checkout.providers}
          />
          <LapsedBlock item={item} nowMs={nowMs} actions={actions} lockedReason={lockedReason} />
          <DueRunBlock item={item} nowMs={nowMs} actions={actions} lockedReason={lockedReason} />
          <ActiveRunBlock row={row} deviceLabel={checkout.deviceLabel} />
        </div>
      ) : null}
      <section className="ad-sec ad-when">
        <h3 className="ad-sec-h">{t("detail.when")}</h3>
        <p className="ad-when-p">
          {whenLine.kind === "quiet" ? (
            <span className="ad-muted">{whenLine.text}</span>
          ) : whenLine.kind === "first" ? (
            <>
              {t.rich("detail.firstRun", { at: <b key="at">{whenLine.at}</b> })}
              {whenLine.tail ? <span className="ad-muted"> · {whenLine.tail}</span> : null}
            </>
          ) : (
            <>
              {t.rich("detail.nextRun", { at: <b key="at">{whenLine.at}</b> })}{" "}
              <span className="ad-muted tnum">
                · <RelativeTime atMs={whenLine.nextRunAt} />
              </span>
              {whenLine.tail ? <span className="ad-muted"> · {whenLine.tail}</span> : null}
            </>
          )}
        </p>
        {dst ? (
          <p className="ad-note">
            <ClockIcon aria-hidden="true" />
            <span>{dst.text}</span>
          </p>
        ) : null}
      </section>
      {def.schedule.kind === "webhook" ? (
        automation && !automation.cancelled ? (
          <WebhookPanel
            key={`${checkout.key}|${automation.automationId}`}
            environmentId={checkout.environmentId}
            projectId={checkout.projectId}
            automationId={automation.automationId}
            refreshKey={`${automation.revision}|${automation.enabled}|${row.runs.length}|${row.lastRun?.run.runId ?? ""}`}
            lockedReason={lockedReason}
          />
        ) : !automation ? (
          <section className="ad-sec ad-hook">
            <h3 className="ad-sec-h">{t("webhook.heading")}</h3>
            <p className="ad-muted ad-hook-p">{t("detail.webhookPending")}</p>
          </section>
        ) : null
      ) : null}
      <section className="ad-sec">
        <h3 className="ad-sec-h">{t("editor.prompt")}</h3>
        <p className="ad-prompt" data-clamped={longPrompt && !props.promptOpen ? "" : undefined}>
          {ex.prompt}
        </p>
        {longPrompt ? (
          <button
            type="button"
            className="ad-link"
            data-act="toggle-prompt"
            onClick={() => actions.togglePrompt(item.key)}
          >
            {props.promptOpen ? t("detail.showLess") : t("detail.showAll")}
          </button>
        ) : null}
      </section>
      {automation ? (
        <RunHistory
          item={item}
          scheduleRows={props.scheduleRows}
          nowMs={nowMs}
          showAll={props.historyOpen}
          focusRunId={props.focusRunId}
          lockedReason={lockedReason}
          actions={actions}
        />
      ) : null}
    </>
  );
}

/** ⋮ — one destructive action, proposed like everything else. */
function MoreActions(props: {
  readonly item: DialogRow;
  readonly lockedReason: string | null;
  readonly actions: ScheduleActions;
}) {
  const t = useTranslation(automationsMessages);
  const hintId = useId();
  return (
    <Menu>
      <Tip label={props.lockedReason}>
        <MenuTrigger
          disabled={!!props.lockedReason}
          render={
            <button
              type="button"
              className="ad-icon-btn"
              aria-label={t("detail.moreActions")}
              data-act="more"
            />
          }
        >
          <EllipsisVerticalIcon aria-hidden="true" />
        </MenuTrigger>
      </Tip>
      <MenuPopup align="end" className="ad-menu">
        <MenuItem
          variant="destructive"
          className="ad-mi2"
          aria-label={t("detail.cancelSchedule")}
          aria-describedby={hintId}
          onClick={() => props.actions.cancel(props.item)}
        >
          <BanIcon aria-hidden="true" />
          <span className="ad-mi-t">
            <span className="ad-mi-l">{t("detail.cancelSchedule")}</span>
            <span className="ad-mi-h" id={hintId}>
              {t("detail.cancelHint")}
            </span>
          </span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
