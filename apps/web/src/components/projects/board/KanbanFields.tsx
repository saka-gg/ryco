import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { taskLinkFromSource } from "@ryco/client-runtime/state/tasks";
import { useSourceControlIssueAssignees } from "~/rpc/useSourceControl";
import { Popover, PopoverTrigger, PopoverPopup } from "../../ui/popover";
import { SourcePickerPanel, preloadSourceItemTabs } from "../../chat/SourcePickerPanel";
import { useSourcePickerState } from "../../chat/sourcePickerState";
import { useId, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Input } from "../../ui/input";
import { buttonVariants } from "../../ui/button";
import { BoardAutocomplete } from "./BoardAutocomplete";
import { LinkedItem } from "./KanbanCard";
import { cardLink, type Board, type Card } from "./kanbanModel";
import { labelColor } from "./kanbanColors";

type Field = "tags" | "assignees" | "links";
const labels = { tags: "Tags", assignees: "Assignees", links: "Links" };
const placeholders = {
  tags: "Add a tag",
  assignees: "Name or username",
  links: "GitHub issue, pull request or Jira URL",
};

export function KanbanField({
  name,
  item,
  board,
  checkout,
}: {
  name: Field;
  checkout: ProjectCheckoutOption;
  item: Card | undefined;
  board: Board | undefined;
}) {
  const [values, setValues] = useState<readonly string[]>(item?.[name] ?? []);
  const [draft, setDraft] = useState("");
  const id = useId();
  const [lookup, setLookup] = useState(false);
  const candidates = useSourceControlIssueAssignees({
    cwd: checkout.cwd,
    environmentId: checkout.environmentId,
    enabled: name === "assignees" && lookup,
  });
  const suggestions = new Set(name === "assignees" ? board?.members : []);
  if (name === "assignees" && lookup)
    for (const candidate of candidates.data ?? []) suggestions.add(candidate.login);
  if (name !== "links") {
    for (const column of board?.columns ?? [])
      for (const card of column.cards) for (const value of card[name] ?? []) suggestions.add(value);
    for (const value of values) suggestions.delete(value);
  }
  const input = draft.trim();
  const invalid = name === "links" && input !== "" && !cardLink(input);
  function add(raw: string) {
    const next = raw.trim();
    if (!next || invalid) return;
    if (!values.includes(next)) setValues([...values, next]);
    setDraft("");
  }
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-1">
        <label htmlFor={id}>{labels[name]}</label>
        {name === "links" ? (
          <PickLink
            checkout={checkout}
            onPick={(url) => {
              if (!values.includes(url)) setValues([...values, url]);
            }}
          />
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        {name === "links" ? (
          <Input
            nativeInput
            id={id}
            type="url"
            name={name}
            value={draft}
            aria-invalid={invalid}
            className="min-w-0 flex-1"
            placeholder={placeholders[name]}
            autoComplete="off"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                add(draft);
              }
            }}
          />
        ) : (
          <div className="min-w-0 flex-1">
            <BoardAutocomplete
              id={id}
              name={name}
              value={draft}
              options={[...suggestions]}
              placeholder={placeholders[name]}
              onFocus={() => {
                if (name === "assignees" && checkout.repositoryProvider === "github")
                  setLookup(true);
              }}
              onChange={setDraft}
              onAdd={add}
            />
          </div>
        )}
        <button
          type="button"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          onClick={() => add(draft)}
          aria-label={"Add to " + labels[name]}
          disabled={!input || invalid}
        >
          <PlusIcon className="size-4" />
        </button>
      </div>
      {invalid ? (
        <p role="alert" className="text-xs text-destructive">
          Paste an HTTPS GitHub issue, pull request or Jira link.
        </p>
      ) : null}
      {values.length ? (
        <div className="flex flex-wrap gap-1">
          {values.map((value) => {
            const link = name === "links" ? cardLink(value) : null;
            return (
              <span
                key={value}
                className={
                  "inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-xs " +
                  (name === "links" ? "bg-muted" : labelColor(value))
                }
              >
                <input type="hidden" name={name} value={value} />
                {link ? (
                  <LinkedItem checkout={checkout} link={link} />
                ) : (
                  <span className="truncate" title={value}>
                    {value}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={"Remove " + value}
                  onClick={() => setValues(values.filter((entry) => entry !== value))}
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function PickLink({
  checkout,
  onPick,
}: {
  checkout: ProjectCheckoutOption;
  onPick: (url: string) => void;
}) {
  const state = useSourcePickerState("issues");
  const [open, setOpen] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) preloadSourceItemTabs();
        setUnsupported(false);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        type="button"
        className="text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        Browse issues and PRs
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        className="w-[30rem] overflow-hidden p-0"
        viewportClassName="p-0"
        aria-label="Project links"
      >
        <SourcePickerPanel
          itemsOnly
          state={state}
          repository={checkout}
          onSelect={(source) => {
            const link = taskLinkFromSource(source);
            if (!link || !("url" in link) || !link.url || !cardLink(link.url)) {
              setUnsupported(true);
              return;
            }
            onPick(link.url);
            setOpen(false);
          }}
        />
        {unsupported ? (
          <p role="alert" className="p-2 text-xs text-destructive">
            Choose a GitHub issue, GitHub pull request or Jira issue with an HTTPS link.
          </p>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
