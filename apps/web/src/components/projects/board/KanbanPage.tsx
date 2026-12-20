import { useEffect, useMemo } from "react";
import { Columns3Icon, ListChecksIcon } from "lucide-react";
import { PAGE_BAR_CLASS, PAGE_BAR_TRAILING_WCO_INSET_CLASS } from "~/appChrome";
import { usePageLeadingInsetClass } from "~/hooks/usePageLeadingInsetClass";
import { useLogicalProjectSnapshots } from "~/hooks/useLogicalProjectSnapshots";
import {
  createRecentCheckoutKeysSelector,
  useRequestedEnvironment,
} from "~/hooks/useCheckoutResolution";
import { buildProjectCheckoutOptions, resolveProjectCheckout } from "~/projectCheckouts.logic";
import { useStore } from "~/store";
import { isElectron } from "~/env";
import { useHostedNodePageDemand } from "~/hostedHub/useHostedNodePageDemand";
import { usePrimaryEnvironmentId } from "~/environments/primary";
import { retainDesktopWorkspaceInteractiveScope } from "~/platform/desktopWorkspace";
import type { KanbanSearch } from "~/kanbanRoute";
import { cn } from "~/lib/utils";
import { ProjectCheckoutPicker } from "../../ProjectCheckoutPicker";
import { SidebarInset } from "../../ui/sidebar";
import { useProjectsLayoutStore } from "../projectsLayoutStore";
import { Kanban } from "./Kanban";

export function KanbanPage({
  search,
  onSearchChange,
}: {
  search: KanbanSearch;
  onSearchChange: (next: KanbanSearch, replace: boolean) => void;
}) {
  const inset = usePageLeadingInsetClass(true, "pl-4");
  const { rankedSnapshots } = useLogicalProjectSnapshots();
  const options = useMemo(() => buildProjectCheckoutOptions(rankedSnapshots), [rankedSnapshots]);
  const lastKey = useProjectsLayoutStore((s) => s.lastCheckoutKey);
  const recentKeys = useStore(useMemo(() => createRecentCheckoutKeysSelector(), []));
  const requested = useRequestedEnvironment(search.env);
  const resolution = resolveProjectCheckout({
    options,
    requested: search,
    requestedEnvironmentSync: requested.sync,
    lastKey,
    recentKeys,
  });
  const checkout = resolution.kind === "resolved" ? resolution.option : null;
  const primary = usePrimaryEnvironmentId();
  const environmentId = checkout?.environmentId;
  useHostedNodePageDemand(environmentId ?? null);
  useEffect(() => {
    if (isElectron && environmentId && environmentId !== primary)
      return retainDesktopWorkspaceInteractiveScope(environmentId);
  }, [primary, environmentId]);
  useEffect(() => {
    if (checkout && (!search.project || !search.env))
      onSearchChange({ ...search, env: checkout.environmentId, project: checkout.projectId }, true);
  }, [checkout, search, onSearchChange]);
  const list = search.view === "list";
  return (
    <SidebarInset
      data-slot="kanban-page"
      className="h-dvh min-h-0 min-w-0 overflow-hidden bg-background text-foreground"
    >
      <header className={cn(PAGE_BAR_CLASS, inset, "pr-4", PAGE_BAR_TRAILING_WCO_INSET_CLASS)}>
        <h1 className="shrink-0 text-sm font-semibold">Kanban</h1>
        <span aria-hidden className="text-muted-foreground/50">
          /
        </span>
        <ProjectCheckoutPicker
          current={checkout}
          options={options}
          onSelect={(option) => {
            useProjectsLayoutStore.getState().setLastCheckoutKey(option.key);
            onSearchChange(
              { view: search.view, env: option.environmentId, project: option.projectId },
              false,
            );
          }}
        />
        <div
          role="group"
          aria-label="Kanban view"
          className="ml-auto flex shrink-0 gap-1 rounded-lg bg-muted p-1 [-webkit-app-region:no-drag]"
        >
          {[
            { label: "Board", icon: Columns3Icon, isList: false },
            { label: "List", icon: ListChecksIcon, isList: true },
          ].map(({ label, icon: Icon, isList }) => (
            <button
              type="button"
              key={label}
              aria-pressed={list === isList}
              onClick={() => {
                if (list !== isList)
                  onSearchChange({ ...search, view: isList ? "list" : undefined }, false);
              }}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>
      </header>
      {checkout ? (
        <div key={checkout.key} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Kanban
            checkout={checkout}
            list={list}
            taskId={search.task}
            clearTask={() => onSearchChange({ ...search, task: undefined }, true)}
          />
        </div>
      ) : (
        <p role="status" className="m-auto p-6 text-sm text-muted-foreground">
          {resolution.kind === "waiting"
            ? "Connecting to the selected device…"
            : resolution.kind === "empty"
              ? "Add a project to start a board."
              : "This checkout is unavailable. Choose another project above."}
        </p>
      )}
    </SidebarInset>
  );
}
