import { getRouteApi } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { AutomationsSearch } from "../automations/automationsSearch";
import { AutomationsPage } from "../automations/page/AutomationsPage";

const automationsRouteApi = getRouteApi("/automations");

export function AutomationsRoute(): ReactElement {
  // The route validates the search. The assertion breaks the lazy component/Route inference cycle.
  const search = automationsRouteApi.useSearch() as AutomationsSearch;
  const navigate = automationsRouteApi.useNavigate();
  return (
    <AutomationsPage
      search={search}
      onSearchChange={(next, options) =>
        void navigate({ search: next, replace: options?.replace ?? true })
      }
    />
  );
}
