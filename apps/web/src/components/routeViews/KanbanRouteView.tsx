import { getRouteApi } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { KanbanPage } from "../projects/board/KanbanPage";
import type { KanbanSearch } from "../../kanbanRoute";

const kanbanRouteApi = getRouteApi("/kanban");

/** The `/kanban` route body, loaded by the route file through `lazyRouteComponent`. */
export function KanbanRoute(): ReactElement {
  // The generated file-route registration validates this shape at runtime.
  // The assertion breaks the lazy component/Route declaration inference cycle.
  const search = kanbanRouteApi.useSearch() as KanbanSearch;
  const navigate = kanbanRouteApi.useNavigate();
  return (
    <KanbanPage
      search={search}
      onSearchChange={(next, replace) => void navigate({ search: next, replace })}
    />
  );
}
