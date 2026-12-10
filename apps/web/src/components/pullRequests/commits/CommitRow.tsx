import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
} from "lucide-react";
import { memo } from "react";

import { useTranslation } from "~/i18n";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { openExternalLink } from "../../../lib/openExternalLink";
import { cn } from "../../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { ActorAvatar, CheckStateGlyph, RelativeTime } from "../primitives";
import { ROW_HOVER_REVEAL_CLASS, ROW_ICON_BUTTON_CLASS } from "../checks/checksUi";
import type { CommitListCommit, CommitListForcePush } from "./commitsModel";

/**
 * One commit: checks glyph, headline, author, short sha (click copies), time.
 * The row itself scopes Files to the commit; a force-push sits in sequence as
 * a muted line between the commits it replaced and the ones it brought.
 */

const TIME_CLASS = "w-9 shrink-0 text-right text-xs text-muted-foreground";

function useCopySha() {
  const t = useTranslation(pullRequestsChangesMessages);
  const { copyToClipboard } = useCopyToClipboard<void>({
    onCopy: () =>
      toastManager.add(
        stackedThreadToast({ type: "success", title: t("commits.copiedSha"), timeout: 1600 }),
      ),
  });
  return copyToClipboard;
}

function isoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

export const CommitRow = memo(function CommitRow(props: {
  readonly commit: CommitListCommit;
  /** Files is currently scoped to this commit. */
  readonly scoped: boolean;
  /** The commit on the host, when its URL scheme is known. */
  readonly commitUrl: string | null;
  /** The host's name, for "Open on …". */
  readonly hostName: string;
  /** Scope Files to the commit; null where the host has no single-commit diffs. */
  readonly onScope: ((oid: string) => void) | null;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const { commit, commitUrl, onScope } = props;
  const copySha = useCopySha();
  const overall = commit.checks ?? "none";
  const summary = (
    <>
      <CheckStateGlyph
        overall={overall}
        label={commit.checks ? t(`checksOverall.${commit.checks}`) : t("commits.noChecksReported")}
      />
      <span className="min-w-0 truncate text-[13px] text-foreground">
        {commit.headline || t("commits.noMessage")}
      </span>
    </>
  );
  return (
    <li data-commit-oid={commit.oid} className="border-b border-border/60">
      <div
        className={cn(
          "group/row relative flex h-10 items-center gap-2.5 rounded-md pr-1 pl-1 transition-colors duration-(--app-motion-duration-chip)",
          props.scoped ? "bg-accent/70" : "hover:bg-foreground/[0.025]",
        )}
      >
        {onScope ? (
          <button
            type="button"
            aria-current={props.scoped || undefined}
            title={t("commits.showChangesIn", { sha: commit.shortOid })}
            onClick={() => onScope(commit.oid)}
            className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch text-left outline-hidden before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring focus-visible:before:ring-inset"
          >
            {summary}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch">{summary}</div>
        )}
        {commit.author ? (
          <span className="relative flex min-w-0 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <ActorAvatar
              login={commit.author}
              avatarUrl={commit.avatarUrl ?? undefined}
              size={16}
            />
            <span className="max-w-32 truncate @max-[36rem]/reader:hidden">{commit.author}</span>
          </span>
        ) : null}
        <button
          type="button"
          title={t("commits.copySha")}
          aria-label={t("commits.copyShaOf", { sha: commit.shortOid })}
          onClick={() => copySha(commit.oid)}
          className="relative shrink-0 rounded-[4px] px-1 font-mono text-[11px] text-muted-foreground outline-hidden transition-colors duration-(--app-motion-duration-chip) hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {commit.shortOid}
        </button>
        <RelativeTime value={isoOrNull(commit.atMs)} className={TIME_CLASS} />
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={t("runs.actions", { name: commit.shortOid })}
                className={cn(ROW_ICON_BUTTON_CLASS, ROW_HOVER_REVEAL_CLASS)}
              >
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            }
          />
          <MenuPopup align="end" className="min-w-48">
            {onScope ? (
              <MenuItem onClick={() => onScope(commit.oid)}>
                <FileDiffIcon aria-hidden />
                {t("commits.showChanges")}
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => copySha(commit.oid)}>
              <CopyIcon aria-hidden />
              {t("commits.copySha")}
            </MenuItem>
            {commitUrl ? (
              <MenuItem onClick={() => openExternalLink(commitUrl, t("commits.openFailed"))}>
                <ExternalLinkIcon aria-hidden />
                {t("runs.openOn", { host: props.hostName })}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </li>
  );
});

function Sha(props: { readonly oid: string | null }) {
  const t = useTranslation(pullRequestsChangesMessages);
  return (
    <code className="font-mono text-[11px] text-foreground/75">
      {props.oid ? props.oid.slice(0, 7) : t("commits.unknownSha")}
    </code>
  );
}

/** "sak0a force-pushed e8d2c47 → 19be4f7": history was rewritten here. */
export const ForcePushMarker = memo(function ForcePushMarker(props: {
  readonly push: CommitListForcePush;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const { push } = props;
  return (
    <li className="border-b border-border/60">
      <div className="flex h-9 items-center gap-2.5 pr-1 pl-1 text-xs text-muted-foreground">
        <RefreshCwIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span className="min-w-0 flex-1 truncate">
          {t.rich("commits.forcePushed", {
            actor: push.actor ? (
              <span key="actor" className="text-foreground/80">
                {push.actor}
              </span>
            ) : (
              t("commits.someone")
            ),
            before: <Sha key="before" oid={push.beforeOid} />,
            after: <Sha key="after" oid={push.afterOid} />,
            arrow: (chunks) => (
              <span key="arrow" aria-hidden>
                {chunks}
              </span>
            ),
            sr: (chunks) => (
              <span key="sr" className="sr-only">
                {chunks}
              </span>
            ),
          })}
        </span>
        <RelativeTime value={isoOrNull(push.atMs)} className={TIME_CLASS} />
        <span aria-hidden className="size-6 shrink-0" />
      </div>
    </li>
  );
});
