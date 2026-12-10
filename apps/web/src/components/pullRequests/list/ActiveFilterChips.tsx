import { pullRequestsMessages } from "@ryco/client-runtime/i18n/messages/pullRequests";
import { XIcon } from "lucide-react";
import { useMemo, useState } from "react";
import {
  PULL_REQUEST_FILTER_RESET,
  pullRequestFilterChips,
  type PullRequestFilterChip,
} from "@ryco/client-runtime/state/pull-request-review";
import { useTranslation, type Translator } from "~/i18n";

import { cn } from "../../../lib/utils";
import { usePullRequestsPage } from "../PullRequestsPageContext";
import type { PullRequestsSearch } from "../pullRequestsSearch";

const CHIP_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground outline-hidden transition-colors duration-(--app-motion-duration-chip) hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** A chip's label in the language showing; label chips keep the label's own name. */
function chipLabel(
  chip: PullRequestFilterChip,
  search: Pick<PullRequestsSearch, "state" | "only">,
  t: Translator<typeof pullRequestsMessages.source>,
): string {
  if (chip.key === "state" && search.state !== undefined) {
    return search.state === "all" ? t("chips.allStates") : t(`filter.state.${search.state}`);
  }
  if (chip.key === "only" && search.only !== undefined) return t(`filter.only.${search.only}`);
  if (chip.key === "sort") return t("filter.sort.updated");
  return chip.label;
}

/**
 * Filters that are off their default, each removable, plus "Clear". Quiet text
 * buttons rather than pills; the row folds open and shut with the disclosure
 * motion, keeping its last chips on screen while it closes.
 */
export function ActiveFilterChips() {
  const t = useTranslation(pullRequestsMessages);
  const { nav, model, crossRepository } = usePullRequestsPage();
  const labels = crossRepository?.labels ?? model.list.labels;
  const chips = useMemo(
    () =>
      pullRequestFilterChips(nav.search, labels).map((chip) => ({
        ...chip,
        label: chipLabel(chip, nav.search, t),
      })),
    [labels, nav.search, t],
  );
  // The last chips shown, remembered during render, so the row closes on them.
  const [lastChips, setLastChips] = useState<ReadonlyArray<PullRequestFilterChip>>(chips);
  if (chips.length > 0 && chips !== lastChips) setLastChips(chips);
  const open = chips.length > 0;
  const shown = open ? chips : lastChips;
  return (
    <div
      data-open={open}
      aria-hidden={open ? undefined : true}
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-(--app-motion-duration-stack) ease-(--app-motion-spring-gentle)",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          role="group"
          aria-label={t("chips.label")}
          className="flex flex-wrap items-center gap-x-0.5 gap-y-1 pt-2 pr-1.5 pb-0.5 pl-2.5"
        >
          {shown.map((chip) => (
            <button
              key={chip.key}
              type="button"
              aria-label={t("chips.remove", { filter: chip.label })}
              className={CHIP_CLASS}
              onClick={() => nav.setSearch(chip.clear)}
            >
              {chip.key.startsWith("label:") ? (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-muted-foreground/50"
                  style={chip.color ? { backgroundColor: `#${chip.color}` } : undefined}
                />
              ) : null}
              <span className="text-foreground/80">{chip.label}</span>
              <XIcon aria-hidden className="size-3 opacity-60" />
            </button>
          ))}
          {shown.length > 1 ? (
            <button
              type="button"
              className={cn(CHIP_CLASS, "text-muted-foreground/80")}
              onClick={() => nav.setSearch(PULL_REQUEST_FILTER_RESET)}
            >
              {t("chips.clear")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
