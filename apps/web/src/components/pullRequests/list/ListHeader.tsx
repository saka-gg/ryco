import { pullRequestsMessages } from "@ryco/client-runtime/i18n/messages/pullRequests";
import { WS_METHODS } from "@ryco/contracts";
import { resolveChangeRequestPresentation } from "@ryco/shared/sourceControl";
import {
  ListFilterIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useState, type RefObject } from "react";
import {
  availablePullRequestOnlyOptions,
  PULL_REQUEST_FILTER_RESET,
  PULL_REQUEST_SORT_OPTIONS,
  PULL_REQUEST_STATE_OPTIONS,
  pullRequestFilterChips,
  resolvePullRequestsSort,
  resolvePullRequestsStateFilter,
  togglePullRequestLabelFilter,
} from "@ryco/client-runtime/state/pull-request-review";

import { useTranslation } from "~/i18n";
import { refreshPullRequestCheckout } from "../../../rpc/sourceControlAtoms";
import { isElectron } from "../../../env";
import { useHostedRpcCapability } from "../../../hostedHub/capabilities";
import { cn } from "../../../lib/utils";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../ui/menu";
import { ProjectCheckoutPicker } from "../../ProjectCheckoutPicker";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { CreatePullRequestDialog } from "../create/CreatePullRequestDialog";
import { changeRequestNoun } from "../create/createPullRequest.logic";
import type { CreatePullRequestTarget } from "../create/createPullRequestDialogStore";
import { PULL_REQUESTS_BAR_CLASS, usePullRequestsLeadingInsetClass } from "../PullRequestBar";
import { KeyHint } from "../primitives";
import { usePullRequestsPage } from "../PullRequestsPageContext";
import type {
  PullRequestsOnlyFilter,
  PullRequestsSort,
  PullRequestsStateFilter,
} from "../pullRequestsSearch";
import type { PullRequestListSearch } from "./usePullRequestListSearch";

export type PullRequestListVariant = "docked" | "drawer" | "fill";

/** Clears the macOS traffic lights (or the WCO origin) in the drawer, which overlays the window's corner. */
const DRAWER_LEADING_INSET_CLASS = isElectron
  ? "pl-[84px] wco:pl-[calc(env(titlebar-area-x)+0.75rem)]"
  : "pl-2.5";

const ICON_BUTTON_CLASS =
  "relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden transition-colors duration-(--app-motion-duration-chip) hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground";

/**
 * The list's 52px bar: one search field (led by the repository when there is
 * more than one to choose from), the filter menu and, where the host opens
 * change requests from Ryco, "New pull request". In the docked and fill
 * layouts it owns the window's top-left corner, so it carries the collapsed
 * sidebar inset and the drag region.
 */
export function ListHeader(props: {
  readonly variant: PullRequestListVariant;
  readonly search: PullRequestListSearch;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  /** Enter in the field with plain text: open the first row. */
  readonly onSubmit: () => void;
  /** ArrowDown in the field: move focus into the rows. */
  readonly onFocusRows: () => void;
}) {
  const { layout, repositories, repository, model, crossRepository } = usePullRequestsPage();
  const t = useTranslation(pullRequestsMessages);
  const leadingInset = usePullRequestsLeadingInsetClass(
    props.variant !== "drawer" && layout.leadingRegion === "list",
    "pl-2.5",
  );
  return (
    <header
      className={cn(
        PULL_REQUESTS_BAR_CLASS,
        "gap-1 pr-2",
        props.variant === "drawer" ? DRAWER_LEADING_INSET_CLASS : leadingInset,
      )}
    >
      <SearchField
        search={props.search}
        inputRef={props.inputRef}
        showHint={props.variant !== "drawer"}
        leaveOnEscape={props.variant !== "drawer"}
        leading={repositories.length > 1 || crossRepository ? <RepositorySwitcher /> : null}
        onSubmit={props.onSubmit}
        onFocusRows={props.onFocusRows}
      />
      {repository && !crossRepository && (
        <button
          type="button"
          className={cn(ICON_BUTTON_CLASS, "[-webkit-app-region:no-drag]")}
          aria-label={t("list.refresh")}
          title={t("list.refresh")}
          aria-busy={model.list.isFetching}
          onClick={() =>
            refreshPullRequestCheckout({
              environmentId: repository.environmentId,
              cwd: repository.cwd,
              reference: model.selection?.reference ?? null,
            })
          }
        >
          <RefreshCwIcon
            aria-hidden
            className={cn("size-3.5", model.list.isFetching && "motion-safe:animate-spin")}
          />
        </button>
      )}
      <FilterMenu />
      <NewPullRequestButton />
    </header>
  );
}

/**
 * A quiet icon button that opens the create dialog for the page's checkout.
 * Hidden where the host can't open change requests or the session can't.
 */
function NewPullRequestButton() {
  const t = useTranslation(pullRequestsMessages);
  const { repository, model, nav, crossRepository } = usePullRequestsPage();
  const allowed = useHostedRpcCapability(
    WS_METHODS.sourceControlCreateChangeRequest,
    repository?.environmentId ?? null,
  ).allowed;
  const [open, setOpen] = useState(false);
  const target = useMemo<CreatePullRequestTarget | null>(
    () =>
      repository
        ? {
            environmentId: repository.environmentId,
            cwd: repository.cwd,
            repositoryName: repository.name,
          }
        : null,
    [repository],
  );
  // All repositories has no one repository to open a pull request in.
  if (!target || !allowed || !model.capabilities.create.supported || crossRepository) return null;
  const label = t("list.newChangeRequest", {
    kind: changeRequestNoun(resolveChangeRequestPresentation(model.provider), t).singular,
  });
  const show = (number: number) => {
    setOpen(false);
    nav.selectPullRequest(number, { push: true });
  };
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label}
              aria-haspopup="dialog"
              className={ICON_BUTTON_CLASS}
              onClick={() => setOpen(true)}
            >
              <PlusIcon aria-hidden className="size-3.5" />
            </button>
          }
        />
        <TooltipPopup side="bottom" sideOffset={4}>
          {label}
        </TooltipPopup>
      </Tooltip>
      <CreatePullRequestDialog
        open={open}
        onOpenChange={setOpen}
        target={target}
        provider={model.provider}
        capabilities={model.capabilities}
        onCreated={(created) => show(created.number)}
        onOpenExisting={show}
      />
    </>
  );
}

function SearchField(props: {
  readonly search: PullRequestListSearch;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly showHint: boolean;
  /** Escape in an empty field returns focus to the rows (the drawer closes instead). */
  readonly leaveOnEscape: boolean;
  readonly leading: React.ReactNode;
  readonly onSubmit: () => void;
  readonly onFocusRows: () => void;
}) {
  const t = useTranslation(pullRequestsMessages);
  const { search } = props;
  const busy = search.server.isLoading;
  return (
    <div
      className={cn(
        // The whole field is clickable, so it never drags the window (Electron bar).
        "group/search flex h-8 min-w-0 flex-1 items-center rounded-lg bg-muted/80 text-muted-foreground transition-[background-color,box-shadow] duration-(--app-motion-duration-chip) [-webkit-app-region:no-drag]",
        "focus-within:bg-background focus-within:shadow-[inset_0_0_0_1px_var(--color-border),0_0_0_3px_--theme(--color-ring/12%)]",
      )}
    >
      {props.leading}
      <label className="flex h-full min-w-0 flex-1 cursor-text items-center gap-2 pr-1.5 pl-2.5">
        {busy ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin opacity-70" />
        ) : (
          <SearchIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
        )}
        <input
          ref={props.inputRef}
          type="text"
          value={search.text}
          spellCheck={false}
          autoComplete="off"
          aria-label={t("list.search")}
          placeholder={t("list.searchPlaceholder")}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70"
          onChange={(event) => search.setText(event.target.value)}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            // A pasted link opens right away; `#123` waits for Enter.
            if (/^\s*https?:\/\//iu.test(pasted) && search.openReference(pasted)) {
              event.preventDefault();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!search.openReference(search.text)) {
                // Let the rows catch up with what was typed, then open the first.
                search.flush();
                requestAnimationFrame(() => props.onSubmit());
              }
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              props.onFocusRows();
            } else if (event.key === "Escape" && search.text.length > 0) {
              // First Escape clears; the next one closes the drawer / leaves the field.
              event.preventDefault();
              event.stopPropagation();
              search.clear();
            } else if (event.key === "Escape" && props.leaveOnEscape) {
              // Back to the rows, so the page's single-key shortcuts work again.
              event.preventDefault();
              const input = event.currentTarget;
              props.onFocusRows();
              if (document.activeElement === input) input.blur();
            }
          }}
        />
        {search.text.length > 0 ? (
          <button
            type="button"
            aria-label={t("list.clearSearch")}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/80 outline-hidden hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              search.clear();
              props.inputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden className="size-3" />
          </button>
        ) : props.showHint ? (
          <KeyHint className="transition-opacity duration-(--app-motion-duration-chip) group-focus-within/search:opacity-0">
            /
          </KeyHint>
        ) : null}
      </label>
    </div>
  );
}

function RepositorySwitcher() {
  const t = useTranslation(pullRequestsMessages);
  const { repository, repositories, nav, crossRepository } = usePullRequestsPage();
  const allLabel = t("list.allRepositories");
  const name = crossRepository ? allLabel : repository?.name;
  return (
    <>
      <ProjectCheckoutPicker
        options={repositories}
        current={repository}
        onSelect={(option) => nav.selectRepository(option)}
        label={
          name ? t("list.repositoryTrigger", { repository: name }) : t("list.repositoryTriggerNone")
        }
        placeholder={t("list.findRepository")}
        empty={t("list.noRepositories")}
        fallback={t("list.repository")}
        className="ml-1 h-6 max-w-[42%] shrink-0 rounded-md pr-1 pl-1.5 text-xs text-foreground/80"
        all={{
          label: allLabel,
          hint: t("list.allRepositoriesHint"),
          selected: crossRepository != null,
          onSelect: () => nav.showAllRepositories(),
        }}
      />
      <span aria-hidden className="ml-1 h-4 w-px shrink-0 bg-border" />
    </>
  );
}

/** State, "only", labels, and sort; a dot on the button while any is off its default. */
function FilterMenu() {
  const t = useTranslation(pullRequestsMessages);
  const { nav, model, crossRepository } = usePullRequestsPage();
  const search = nav.search;
  const state = resolvePullRequestsStateFilter(search);
  const sort = resolvePullRequestsSort(search);
  const labels = crossRepository?.labels ?? model.list.labels;
  const selectedLabels = new Set(search.label ?? []);
  const active = pullRequestFilterChips(search, labels).length > 0;
  // Across repositories every row says how it involves you, and hosts differ in checks.
  const onlyOptions = availablePullRequestOnlyOptions(
    crossRepository
      ? { involvementSupported: true, checkRollup: true }
      : {
          involvementSupported: model.list.involvementSupported,
          checkRollup: model.capabilities.listCheckRollup,
        },
  );
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button type="button" aria-label={t("filter.button")} className={ICON_BUTTON_CLASS}>
                  <ListFilterIcon aria-hidden className="size-3.5" />
                  <span
                    aria-hidden
                    data-active={active}
                    className="pr-filter-dot absolute top-1.5 right-1.5 size-[5px] rounded-full bg-foreground/70"
                  />
                </button>
              }
            />
          }
        />
        <TooltipPopup side="bottom" sideOffset={4}>
          {t("filter.tooltip")}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" className="min-w-52">
        <MenuGroup>
          <MenuGroupLabel>{t("filter.show")}</MenuGroupLabel>
          <MenuRadioGroup
            value={state}
            onValueChange={(value) =>
              nav.setSearch({
                state: value === "open" ? undefined : (value as PullRequestsStateFilter),
              })
            }
          >
            {PULL_REQUEST_STATE_OPTIONS.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                {t(`filter.state.${option.value}`)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{t("filter.only")}</MenuGroupLabel>
          <MenuRadioGroup
            value={search.only ?? "any"}
            onValueChange={(value) =>
              nav.setSearch({
                only: value === "any" ? undefined : (value as PullRequestsOnlyFilter),
              })
            }
          >
            <MenuRadioItem value="any" closeOnClick>
              {t("filter.everything")}
            </MenuRadioItem>
            {onlyOptions.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                {t(`filter.only.${option.value}`)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {labels.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>
              {t("filter.labels")}
              {selectedLabels.size > 0 ? (
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {selectedLabels.size}
                </span>
              ) : null}
            </MenuSubTrigger>
            <MenuSubPopup className="max-h-80 min-w-48">
              {labels.map((label) => (
                <MenuCheckboxItem
                  key={label.name}
                  checked={selectedLabels.has(label.name)}
                  onCheckedChange={() =>
                    nav.setSearch({
                      label: togglePullRequestLabelFilter(search.label, label.name),
                    })
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rounded-full bg-muted-foreground/50"
                      style={label.color ? { backgroundColor: `#${label.color}` } : undefined}
                    />
                    <span className="truncate">{label.name}</span>
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{t("filter.sort")}</MenuGroupLabel>
          <MenuRadioGroup
            value={sort}
            onValueChange={(value) =>
              nav.setSearch({
                sort: value === "readiness" ? undefined : (value as PullRequestsSort),
              })
            }
          >
            {PULL_REQUEST_SORT_OPTIONS.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                {t(`filter.sort.${option.value}`)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {active ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => nav.setSearch(PULL_REQUEST_FILTER_RESET)}>
              {t("filter.reset")}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
