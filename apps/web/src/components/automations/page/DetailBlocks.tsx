/**
 * The detail's blocks — things waiting on the user, one hairline box each,
 * never nested: a proposed schedule change (dashed), a proposal that expired
 * undecided, the run waiting for approval (its one countdown, its one
 * Approve, a draining line), and a run being started.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { diffScheduleDefinitions, type ScheduleRow } from "@ryco/client-runtime/state/agentControl";
import type { ServerProvider } from "@ryco/contracts";
import { formatTime } from "@ryco/shared/automationSchedule";
import { ChevronRightIcon } from "lucide-react";

import { useTranslation } from "~/i18n";

import { runtimeModeConfig } from "../../chat/sessionPolicyPresentation";
import { useScheduleWords } from "../scheduleWords";
import { Countdown, DrainLine } from "./Ticking";
import { ScheduleButton, type ScheduleActions } from "./scheduleControls";
import type { DialogRow } from "@ryco/client-runtime/state/automations/dialogModel";
import {
  approveProposalLabel,
  lapsedWords,
  proposalNote,
  proposalHead,
  rejectProposalLabel,
  runStatusLabel,
} from "@ryco/client-runtime/state/automations/words";

interface BlockProps {
  readonly item: DialogRow;
  readonly nowMs: number;
  readonly actions: ScheduleActions;
  /** Why changes are off on this device (a hosted reader's role), or null. */
  readonly lockedReason: string | null;
}

const runtimeModeLabel = (mode: keyof typeof runtimeModeConfig) => runtimeModeConfig[mode].label;

/** A schedule change waiting for the user. Neutral: one dashed hairline, no fill. */
export function ProposalBlock(
  props: BlockProps & { readonly providers: readonly ServerProvider[] },
) {
  const t = useTranslation(automationsMessages);
  const words = useScheduleWords();
  const { item, nowMs, actions } = props;
  const proposal = item.row.proposal;
  if (!proposal) return null;
  const head = proposalHead(proposal.kind, t);
  const diff =
    proposal.kind === "edit" && proposal.before && proposal.after
      ? diffScheduleDefinitions(
          proposal.before,
          proposal.after,
          {
            nowMs,
            runtimeModeLabel,
            providers: props.providers,
          },
          t,
          words,
        )
      : [];
  const note = proposalNote(proposal, item.row.automation, nowMs, t, words);
  const aside =
    Number.isFinite(proposal.expiresAtMs) && proposal.expiresAtMs > nowMs
      ? t("blocks.expires", { time: formatTime(proposal.expiresAtMs) })
      : "";
  return (
    <section className="ad-blk ad-blk-prop" aria-label={head}>
      <div className="ad-blk-h">
        <span className="ad-glyph" data-g="pending-create" aria-hidden="true" />
        <b>{head}</b>
        {aside ? <span className="ad-blk-aside tnum">{aside}</span> : null}
      </div>
      {diff.length ? (
        <dl className="ad-diff">
          {diff.map((change) => (
            <div key={change.key} className="ad-diff-row">
              <dt>{change.label}</dt>
              <dd>
                {change.before !== null ? (
                  <>
                    <s>{change.before}</s>
                    <ChevronRightIcon className="ad-diff-arrow" aria-hidden="true" />
                    <span className="sr-only">{t("blocks.changesTo")}</span>
                  </>
                ) : null}
                <span>{change.after}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? <p className="ad-blk-p">{note}</p> : null}
      <div className="ad-blk-x">
        <ScheduleButton
          tone="primary"
          offReason={props.lockedReason}
          dataAct="approve-prop"
          onAction={() => actions.approveProposal(item)}
        >
          {approveProposalLabel(proposal.kind, t)}
        </ScheduleButton>
        <ScheduleButton
          tone="quiet"
          offReason={props.lockedReason}
          dataAct="reject-prop"
          onAction={() => actions.rejectProposal(item)}
        >
          {rejectProposalLabel(proposal.kind, t)}
        </ScheduleButton>
      </div>
    </section>
  );
}

/** A proposal that expired undecided: say so, offer to propose it again. */
export function LapsedBlock(props: BlockProps) {
  const t = useTranslation(automationsMessages);
  const { item, actions } = props;
  const lapsed = item.row.lapsed;
  if (!lapsed) return null;
  const words = lapsedWords(lapsed.kind, t);
  return (
    <section className="ad-blk ad-blk-lapsed" aria-label={t("blocks.proposalExpired")}>
      <div className="ad-blk-h">
        <span className="ad-glyph" data-g="lapsed" aria-hidden="true" />
        <b>{words.title}</b>
        <span className="ad-blk-aside tnum">{formatTime(lapsed.expiresAtMs)}</span>
      </div>
      <p className="ad-blk-p">{words.body}</p>
      <div className="ad-blk-x">
        <ScheduleButton
          offReason={props.lockedReason}
          dataAct="repropose"
          onAction={(event) => actions.repropose(item, event.currentTarget)}
        >
          {t("blocks.proposeAgain")}
        </ScheduleButton>
        <ScheduleButton
          tone="quiet"
          dataAct="dismiss-lapsed"
          onAction={() => actions.dismissLapsed(item)}
        >
          {words.dismiss}
        </ScheduleButton>
      </div>
    </section>
  );
}

/**
 * The due run. The sentence above already says where it runs; this block
 * owns the one countdown and the one Approve. Neutral until the last 2 min.
 */
export function DueRunBlock(props: BlockProps) {
  const t = useTranslation(automationsMessages);
  const words = useScheduleWords();
  const { item, nowMs, actions } = props;
  const due = item.row.dueRun;
  if (!due) return null;
  const expires = formatTime(due.expiresAtMs);
  return (
    <section className="ad-blk ad-blk-due" aria-label={t("blocks.runWaiting")}>
      <div className="ad-blk-h">
        <span className="ad-glyph" data-g="awaiting-approval" aria-hidden="true" />
        <b>{t("blocks.runFor", { when: words.when(due.scheduledForMs, nowMs) })}</b>
        <span
          className="ad-blk-aside tnum"
          role="timer"
          aria-label={t("blocks.expires", { time: expires })}
        >
          {t("blocks.expires", { time: expires })} ·{" "}
          <Countdown className="ad-blk-cd" expiresAtMs={due.expiresAtMs} />
        </span>
      </div>
      <p className="ad-blk-p">
        {due.coalescedOccurrences
          ? t.rich("blocks.missedRuns", {
              count: due.coalescedOccurrences,
              b: (chunks) => <b key="b">{chunks}</b>,
            })
          : t("blocks.approvingStarts")}
      </p>
      <div className="ad-blk-x">
        <ScheduleButton
          tone="primary"
          offReason={props.lockedReason}
          dataAct="approve-run"
          onAction={() => actions.approveRun(item)}
        >
          {t("blocks.approveRun")}
        </ScheduleButton>
        <ScheduleButton
          tone="quiet"
          offReason={props.lockedReason}
          dataAct="reject-run"
          onAction={() => actions.rejectRun(item)}
        >
          {t("blocks.reject")}
        </ScheduleButton>
      </div>
      <DrainLine expiresAtMs={due.expiresAtMs} />
    </section>
  );
}

/** A run past approval whose thread is being started. */
export function ActiveRunBlock(props: { readonly row: ScheduleRow; readonly deviceLabel: string }) {
  const t = useTranslation(automationsMessages);
  const active = props.row.activeRun;
  if (!active) return null;
  const status = active.run.status;
  return (
    <section className="ad-blk ad-blk-run">
      <span className="ad-glyph" data-g="running" aria-hidden="true" />
      <b>{runStatusLabel(status, t)}</b>
      <span className="ad-muted">
        {status === "approved"
          ? t("blocks.handingTo", { device: props.deviceLabel })
          : t("blocks.creatingOn", { device: props.deviceLabel })}
      </span>
    </section>
  );
}

/** Whether a row has any block to show. */
export function hasBlocks(row: ScheduleRow): boolean {
  return !!(row.proposal || row.lapsed || row.dueRun || row.activeRun);
}
