import type { GitHubProjectBoardSnapshot } from "@ryco/contracts";
import { CalendarIcon, CircleDotIcon, GitPullRequestIcon } from "lucide-react";
import { useState } from "react";
import { openExternalLink } from "~/lib/openExternalLink";
import { boardColumns, safeCardUrl, type Card } from "./boardModel";

export const selectClass =
  "h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function BoardCard({ card }: { card: Card }) {
  const Icon = card.kind === "issue" ? CircleDotIcon : GitPullRequestIcon;
  const url = safeCardUrl(card.url);
  return (
    <li className="min-w-0 rounded-lg border border-border/70 bg-background p-3 shadow-xs">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon
          aria-label={card.kind === "issue" ? "Issue" : "Pull request"}
          className="size-3.5 shrink-0"
        />
        <span className="truncate">
          {card.repository} #{card.number}
        </span>
      </div>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              openExternalLink(url, "Unable to open card on GitHub");
            }
          }}
          className="mt-1 block rounded text-sm font-medium wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {card.title}
        </a>
      ) : (
        <p className="mt-1 text-sm font-medium wrap-anywhere">{card.title}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="max-w-full rounded bg-muted px-1.5 py-0.5 wrap-anywhere text-muted-foreground">
          {card.priority ?? "No priority"}
        </span>
        {card.dueDate ? (
          <time
            dateTime={card.dueDate}
            aria-label={`Due ${card.dueDate}`}
            className="inline-flex items-center gap-1 text-muted-foreground"
          >
            <CalendarIcon aria-hidden className="size-3" />
            {card.dueDate}
          </time>
        ) : null}
        {card.labels.map((label) => (
          <span
            key={label}
            className="max-w-full rounded-full border border-border px-1.5 wrap-anywhere text-muted-foreground"
          >
            {label}
          </span>
        ))}
      </div>
      {card.assignees.length ? (
        <p className="mt-1.5 text-xs wrap-anywhere text-muted-foreground">
          {card.assignees.map((name) => `@${name}`).join(", ")}
        </p>
      ) : null}
      {card.linkedPullRequests.map((pr) => {
        const href = safeCardUrl(pr.url);
        return href ? (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              openExternalLink(href, "Unable to open the linked pull request");
            }}
            className="mt-1 mr-2 inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GitPullRequestIcon aria-hidden className="size-3" />
            Linked PR #{pr.number}
          </a>
        ) : null;
      })}
    </li>
  );
}

export function BoardColumns({ snapshot }: { snapshot: GitHubProjectBoardSnapshot }) {
  const [filter, setFilter] = useState("all");
  const [order, setOrder] = useState("github");
  const groups = boardColumns(snapshot, filter, order === "priority");
  const visible = groups.reduce((n, [, cards]) => n + cards.length, 0);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/60 px-4 py-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Priority
          <select
            className={selectClass}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All priorities</option>
            {snapshot.priorities.map((name) => (
              <option key={name} value={`option:${name}`}>
                {name}
              </option>
            ))}
            <option value="missing">No priority</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Sort
          <select className={selectClass} value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="github">Source order</option>
            <option value="priority">Priority order</option>
          </select>
        </label>
        <span role="status" className="ml-auto text-xs text-muted-foreground">
          {visible} of {snapshot.cards.length} cards
        </span>
      </div>
      {visible === 0 ? (
        <p className="px-4 pt-3 text-sm text-muted-foreground">
          {snapshot.cards.length
            ? "No cards match this priority."
            : "This view has no accessible issues or pull requests."}
        </p>
      ) : null}
      <div
        role="region"
        aria-label="Status columns"
        tabIndex={0}
        className="flex min-h-0 min-w-0 flex-1 items-start gap-3 overflow-auto p-4 outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-ring"
      >
        {groups.map(([name, cards]) => (
          <section
            key={name === null ? "missing" : `status:${name}`}
            aria-label={name ?? "No status"}
            className="w-64 max-w-[85%] shrink-0 rounded-xl bg-muted/50 p-2"
          >
            <h3 className="flex items-baseline justify-between gap-2 px-1 pb-2 text-sm font-semibold wrap-anywhere">
              {name ?? "No status"}{" "}
              <span className="text-xs font-normal tabular-nums text-muted-foreground">
                {cards.length}
              </span>
            </h3>
            <ul className="space-y-2">
              {cards.map((card) => (
                <BoardCard key={card.id} card={card} />
              ))}
            </ul>
            {!cards.length ? <p className="px-1 text-xs text-muted-foreground">No cards</p> : null}
          </section>
        ))}
      </div>
    </>
  );
}
