import {
  type ChangeRequest,
  type AgentControlSpecialist,
  type ProjectEntry,
  type ProviderDriverKind,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
  type SourceControlIssueSummary,
} from "@ryco/contracts";
import { BotIcon, CircleDotIcon, GitBranchIcon } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef } from "react";

import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import { cn } from "~/lib/utils";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "../ui/command";
import { VscodeEntryIcon } from "./VscodeEntryIcon";

export type ComposerCommandItem =
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: ProjectEntry["kind"];
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand | `delegate-${AgentControlSpecialist}`;
      draftText?: string;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      provider: ProviderDriverKind;
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      provider: ProviderDriverKind;
      skill: ServerProviderSkill;
      /** Where the skill comes from ("App", "Project"), if known. */
      sourceLabel?: string | null;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "source-control-issue";
      summary: SourceControlIssueSummary;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "source-control-pr";
      summary: ChangeRequest;
      label: string;
      description: string;
    };

type ComposerCommandGroup = {
  id: string;
  label: string | null;
  items: ComposerCommandItem[];
};

function SkillGlyph(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className}
      aria-hidden="true"
    >
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </svg>
  );
}

function groupCommandItems(
  items: ComposerCommandItem[],
  triggerKind: ComposerTriggerKind | null,
  groupSlashCommandSections: boolean,
): ComposerCommandGroup[] {
  if (triggerKind === "skill") {
    return items.length > 0 ? [{ id: "skills", label: "Skills", items }] : [];
  }
  if (triggerKind !== "slash-command" || !groupSlashCommandSections) {
    return [{ id: "default", label: null, items }];
  }

  const builtInItems = items.filter((item) => item.type === "slash-command");
  const providerItems = items.filter((item) => item.type === "provider-slash-command");

  const groups: ComposerCommandGroup[] = [];
  if (builtInItems.length > 0) {
    groups.push({ id: "built-in", label: "Built-in", items: builtInItems });
  }
  if (providerItems.length > 0) {
    groups.push({ id: "provider", label: "Provider", items: providerItems });
  }
  return groups;
}

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  groupSlashCommandSections?: boolean;
  emptyStateText?: string;
  /** Replaces the default loading line while `isLoading` and nothing is listed. */
  loadingText?: string | undefined;
  /** The latest request failed: shown instead of the empty text, or under stale items. */
  errorText?: string | undefined;
  onRetry?: (() => void) | undefined;
  /** A note under the items (for example, results from part of the workspace). */
  footnote?: string | undefined;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () =>
      groupCommandItems(props.items, props.triggerKind, props.groupSlashCommandSections ?? true),
    [props.groupSlashCommandSections, props.items, props.triggerKind],
  );

  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue) => {
        props.onHighlightedItemChange(
          typeof highlightedValue === "string" ? highlightedValue : null,
        );
      }}
    >
      <div
        ref={listRef}
        className="selection-glass-surface relative overflow-hidden rounded-xl border"
      >
        {/* The upward-anchored mention/command menu caps at 18rem (max-h-72)
            but clamps to the visible viewport height published by the
            visual-viewport adapter, minus a 12.5rem allowance for the composer
            region it anchors above (prompt editor, footer row, paddings, and
            the anchor gap), so an open software keyboard cannot clip it. The
            4.5rem floor keeps the menu usable when the visible height is
            smaller than the allowance (phone landscape with the keyboard
            open). Without a keyboard the variable is unset and the 9999px
            fallback never engages, preserving the historical 18rem cap on
            every viewport.

            The phone tier takes a 1rem larger allowance: its composer control
            row carries 44px touch targets rather than the 28px `xs` controls
            the desktop row uses, so the region this menu anchors above is
            exactly that much taller. Without it the menu keeps its height and
            is pushed off the top of the visible viewport instead. */}
        <CommandList className="max-h-[clamp(4.5rem,calc(var(--app-visible-viewport-height,9999px)-12.5rem),18rem)] phone:max-h-[clamp(4.5rem,calc(var(--app-visible-viewport-height,9999px)-13.5rem),18rem)]">
          {groups.map((group, groupIndex) => (
            <div key={group.id}>
              {groupIndex > 0 ? <CommandSeparator className="my-0.5" /> : null}
              <CommandGroup>
                {group.label ? (
                  <CommandGroupLabel className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/55">
                    {group.label}
                  </CommandGroupLabel>
                ) : null}
                {group.items.map((item) => (
                  <ComposerCommandMenuItem
                    key={item.id}
                    item={item}
                    resolvedTheme={props.resolvedTheme}
                    isActive={props.activeItemId === item.id}
                    onHighlight={props.onHighlightedItemChange}
                    onSelect={props.onSelect}
                  />
                ))}
              </CommandGroup>
            </div>
          ))}
        </CommandList>
        {props.items.length === 0 ? (
          <div className="px-3 py-2">
            {props.triggerKind === "skill" ? (
              <CommandGroup>
                <CommandGroupLabel className="px-0 pt-0 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/55">
                  Skills
                </CommandGroupLabel>
                <p className="text-muted-foreground/70 text-xs">
                  {props.isLoading
                    ? (props.loadingText ?? "Searching workspace skills...")
                    : (props.emptyStateText ??
                      "No skills found. Try / to browse provider commands.")}
                </p>
              </CommandGroup>
            ) : props.errorText !== undefined && !props.isLoading ? (
              <ComposerCommandMenuError text={props.errorText} onRetry={props.onRetry} />
            ) : (
              <>
                <p className="text-muted-foreground/70 text-xs">
                  {props.isLoading
                    ? (props.loadingText ?? "Searching workspace files...")
                    : (props.emptyStateText ??
                      (props.triggerKind === "path"
                        ? "No matching files or folders."
                        : "No matching command."))}
                </p>
                {/* "No matches" from part of the workspace must say so. */}
                {props.footnote !== undefined && !props.isLoading ? (
                  <p className="mt-1 text-[11px] text-muted-foreground/70">{props.footnote}</p>
                ) : null}
              </>
            )}
          </div>
        ) : props.errorText !== undefined && !props.isLoading ? (
          <div className="border-t px-3 py-1.5">
            <ComposerCommandMenuError text={props.errorText} onRetry={props.onRetry} />
          </div>
        ) : props.footnote !== undefined ? (
          <p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground/70">
            {props.footnote}
          </p>
        ) : null}
      </div>
    </Command>
  );
});

function ComposerCommandMenuError(props: { text: string; onRetry: (() => void) | undefined }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p role="alert" className="text-destructive text-xs">
        {props.text}
      </p>
      {props.onRetry ? (
        <button
          type="button"
          className="shrink-0 rounded-sm px-1 text-foreground text-xs underline-offset-2 hover:underline"
          // Keep focus (and the open menu) in the prompt editor.
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onRetry}
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  item: ComposerCommandItem;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const skillSourceLabel = props.item.type === "skill" ? (props.item.sourceLabel ?? null) : null;

  return (
    <CommandItem
      value={props.item.id}
      data-composer-item-id={props.item.id}
      className={cn(
        "cursor-pointer select-none gap-2 hover:bg-transparent hover:text-inherit data-highlighted:bg-transparent data-highlighted:text-inherit",
        props.isActive && "bg-accent! text-accent-foreground!",
      )}
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(props.item.id);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        props.onSelect(props.item);
      }}
    >
      {props.item.type === "path" ? (
        <VscodeEntryIcon
          pathValue={props.item.path}
          kind={props.item.pathKind}
          theme={props.resolvedTheme}
        />
      ) : null}
      {props.item.type === "slash-command" ? (
        <BotIcon className="size-4 shrink-0 text-muted-foreground/80" />
      ) : null}
      {props.item.type === "provider-slash-command" ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground/80">
          <SkillGlyph className="size-3.5" />
        </span>
      ) : null}
      {props.item.type === "skill" ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground/80">
          <SkillGlyph className="size-3.5" />
        </span>
      ) : null}
      {props.item.type === "source-control-issue" ? (
        <CircleDotIcon className="size-4 shrink-0 text-muted-foreground/80" />
      ) : null}
      {props.item.type === "source-control-pr" ? (
        <GitBranchIcon className="size-4 shrink-0 text-muted-foreground/80" />
      ) : null}
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0">{props.item.label}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground/70 text-xs">
          {props.item.description}
        </span>
      </span>
      {skillSourceLabel ? (
        <span className="shrink-0 pl-2 text-muted-foreground/70 text-xs">{skillSourceLabel}</span>
      ) : null}
    </CommandItem>
  );
});
