import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  defaultStringifySearch,
  RouterProvider,
} from "@tanstack/react-router";
import { expect } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../../../rpc/atomRegistry";
import { LOCAL_ENV, RYCO_LOCAL } from "../../../projects/testing/projectFixtures";
import { AutomationsRoute } from "../../../routeViews/AutomationsRouteView";
import { SidebarProvider } from "../../../ui/sidebar";
import { parseAutomationsSearch, type AutomationsSearch } from "../../automationsSearch";
import { AutomationsPage } from "../AutomationsPage";

/** The same routed page for schedule, editor and webhook tests, with in-memory navigation. */
export async function renderAutomationsPage(
  options: {
    readonly search?: AutomationsSearch;
    readonly editorComponent?: Parameters<typeof AutomationsPage>[0]["editorComponent"];
  } = {},
) {
  await page.viewport(1340, 820);
  const { editorComponent } = options;
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/automations",
    validateSearch: parseAutomationsSearch,
    component: editorComponent
      ? function WithTestEditor() {
          const search = route.useSearch();
          const navigate = route.useNavigate();
          return (
            <AutomationsPage
              editorComponent={editorComponent}
              search={search}
              onSearchChange={(next, settings) =>
                void navigate({ search: next, replace: settings?.replace ?? true })
              }
            />
          );
        }
      : AutomationsRoute,
  });
  const projects = createRoute({
    getParentRoute: () => root,
    path: "/projects",
    component: () => <h1>Projects</h1>,
  });
  const thread = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: () => <h1>Thread</h1>,
  });
  const search = options.search ?? { env: LOCAL_ENV, project: RYCO_LOCAL };
  const router = createRouter({
    routeTree: root.addChildren([route, projects, thread]),
    history: createMemoryHistory({
      initialEntries: [`/automations${defaultStringifySearch({ ...search })}`],
    }),
  });
  const screen = await render(
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );
  const main = screen.getByRole("main");
  await expect.element(main).toBeVisible();
  return { main, router };
}
