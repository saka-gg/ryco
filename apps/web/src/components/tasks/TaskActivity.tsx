import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { useRouter } from "@tanstack/react-router";
import { ExternalLinkIcon, GitPullRequestIcon, MessageSquareIcon } from "lucide-react";
import { useTranslation, type Translator } from "~/i18n";
import { buildPullRequestLocation } from "~/pullRequestsRoute";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { BoardCard, BoardChat, BoardReview } from "./taskBoard.logic";

const LINK =
  "flex min-w-0 items-center gap-1.5 break-words text-left hover:underline disabled:no-underline disabled:text-muted-foreground";
type TaskTranslator = Translator<typeof tasksMessages.source>;

export function chatStatus(t: TaskTranslator, status: BoardChat["status"]) {
  if (status === "unavailable") return t("board.unknown");
  if (status === "failed") return t("board.failed");
  return t(`chatStatus.${status}`);
}

/** The visible task chats and live pull request checks on both board surfaces. */
export function TaskActivity({ card }: { card: BoardCard }) {
  const t = useTranslation(tasksMessages);
  const router = useRouter({ warn: false });
  return (
    <>
      {card.chats.length > 0 ? (
        <section className="space-y-2">
          <h3 className="font-medium">{t("board.chats")}</h3>
          {card.chats.map((chat) => (
            <div key={chat.key}>
              <button
                type="button"
                disabled={!chat.canOpen}
                className={LINK}
                onClick={() =>
                  void router?.navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      scopeThreadRef(chat.environmentId, chat.threadId),
                    ),
                  })
                }
              >
                <MessageSquareIcon className="size-3.5 shrink-0" />
                {chat.title || (chat.machineLabel ? t("chat.fallbackLabel") : t("board.elsewhere"))}
              </button>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {[
                  chatStatus(t, chat.status),
                  chat.machineLabel,
                  chat.branch,
                  chat.live || !chat.machineLabel ? null : t("board.coverage.waiting"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {chat.worktreePath ? (
                <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
                  {chat.worktreePath}
                </p>
              ) : null}
              {chat.error ? (
                <p className="text-xs text-destructive wrap-anywhere">{chat.error}</p>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      {card.reviews.length > 0 ? (
        <section className="space-y-2">
          <h3 className="font-medium">{t("board.reviews")}</h3>
          {card.reviews.map((review) => (
            <Review key={review.key} review={review} />
          ))}
        </section>
      ) : null}
    </>
  );
}

function Review({ review }: { readonly review: BoardReview }) {
  const t = useTranslation(tasksMessages);
  const router = useRouter({ warn: false });
  const { machine, number, projectId, watch } = review;
  const open = (tab: "conversation" | "checks") => {
    if (projectId && machine.connected)
      void router?.navigate(
        buildPullRequestLocation({ environmentId: machine.environmentId, projectId, number, tab }),
      );
  };
  const inApp = projectId && machine.connected;
  const label = `#${number}${review.title ? ` · ${review.title}` : ""}`;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 wrap-anywhere">
        <GitPullRequestIcon className="size-3.5 shrink-0" />
        {inApp ? (
          <button type="button" className={LINK} onClick={() => open("conversation")}>
            {label}
          </button>
        ) : review.url && /^https?:\/\//i.test(review.url) ? (
          <a href={review.url} target="_blank" rel="noreferrer" className={LINK}>
            {label}
            <ExternalLinkIcon className="size-3" />
          </a>
        ) : (
          label
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {machine.label} · {t(`board.pr.${review.state ?? "unknown"}`)}
        {watch?.conflicting ? <span className="text-warning">{t("board.conflict")}</span> : null}
        {watch && watch.failingChecks > 0 ? (
          <span className="text-destructive">
            {t("board.checksFailed", { count: watch.failingChecks })}
          </span>
        ) : watch?.passed ? (
          t("board.checksPassed")
        ) : null}
        {inApp ? (
          <button type="button" className="underline" onClick={() => open("checks")}>
            {t("board.checks")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
