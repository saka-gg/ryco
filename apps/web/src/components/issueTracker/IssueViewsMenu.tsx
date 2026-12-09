import { BookmarkIcon, CheckIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn, randomUUID } from "~/lib/utils";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  applyIssueView,
  isIssueViewActive,
  ISSUE_VIEW_NAME_MAX,
  ISSUE_VIEWS_STORAGE_KEY,
  IssueViews,
  removeIssueView,
  saveIssueView,
  type IssueView,
} from "./issueViews";
import type { IssuesSearch } from "./issuesSearch";

const NO_VIEWS: ReadonlyArray<IssueView> = [];

/** The Issues page's saved views: apply one, save the current filters, delete. */
export function IssueViewsMenu(props: {
  readonly search: IssuesSearch;
  readonly onSearchChange: (next: IssuesSearch) => void;
}) {
  const [views, setViews] = useLocalStorage(ISSUE_VIEWS_STORAGE_KEY, NO_VIEWS, IssueViews);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const active = views.find((view) => isIssueViewActive(props.search, view)) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" aria-label="Saved views" />}>
        <BookmarkIcon />
        <span className="max-w-40 truncate">{active?.name ?? "Views"}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72">
        <div className="space-y-2">
          {views.length > 0 ? (
            <ul aria-label="Saved views" className="space-y-0.5">
              {views.map((view) => (
                <li key={view.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm hover:bg-accent",
                      active?.id === view.id && "font-medium",
                    )}
                    onClick={() => {
                      props.onSearchChange(applyIssueView(props.search, view));
                      setOpen(false);
                    }}
                  >
                    <CheckIcon
                      className={cn("size-3.5 shrink-0", active?.id !== view.id && "invisible")}
                    />
                    <span className="truncate">{view.name}</span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Delete ${view.name}`}
                    className="text-muted-foreground hover:text-destructive-foreground"
                    onClick={() => setViews((current) => removeIssueView(current, view.id))}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-1 text-muted-foreground text-xs">
              Save the current filters to come back to them in one click.
            </p>
          )}
          <form
            className="flex items-center gap-1.5 border-border/60 border-t pt-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim().length === 0) return;
              setViews((current) =>
                saveIssueView(current, { id: randomUUID(), name, search: props.search }),
              );
              setName("");
            }}
          >
            <Input
              aria-label="View name"
              placeholder="Name these filters"
              value={name}
              maxLength={ISSUE_VIEW_NAME_MAX}
              onChange={(event) => setName(event.target.value)}
              className="h-7 text-xs"
            />
            <Button type="submit" size="xs" disabled={name.trim().length === 0}>
              Save
            </Button>
          </form>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
