import { createRequire } from "node:module";

import { expect, it } from "vite-plus/test";

import { LINK_ROUTE_NAMES, resolveLink } from "../src/features/navigation/model/links.ts";
import { MAIN_TAB_NAMES, MAIN_TABS } from "../src/features/navigation/model/mainTabs.ts";
import { MVP_ALL_ROOT_ROUTES } from "../src/features/navigation/model/routeTable.ts";

interface ParsedRoute {
  readonly name: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly state?: { readonly routes: ReadonlyArray<ParsedRoute> };
}

/** The link parser the Expo app uses, on the same table. */
function reactNavigation(path: string): ParsedRoute | undefined {
  const mobile = createRequire(new URL("../../../apps/mobile/package.json", import.meta.url));
  const native = createRequire(mobile.resolve("@react-navigation/native"));
  const { getStateFromPath } = native("@react-navigation/core") as {
    getStateFromPath(
      path: string,
      config: unknown,
    ): { readonly routes: ReadonlyArray<ParsedRoute> } | undefined;
  };
  const screens: Record<string, unknown> = Object.fromEntries(
    Object.entries(MVP_ALL_ROOT_ROUTES).map(([name, route]) => [name, route.linking]),
  );
  screens.Home = {
    path: "",
    screens: Object.fromEntries(MAIN_TAB_NAMES.map((name) => [name, MAIN_TABS[name].linking])),
  };
  const route = getStateFromPath(path, { screens })?.routes.at(-1);
  return route?.name === "Home" ? route.state?.routes[0] : route;
}

it("opens every route of the table at the link React Navigation opens it at", () => {
  const links = [
    ...MAIN_TAB_NAMES.map((name) => ({ name: name as string, link: MAIN_TABS[name].linking })),
    ...LINK_ROUTE_NAMES.flatMap((name) => {
      const filled = (value: (parameter: string) => string) =>
        MVP_ALL_ROOT_ROUTES[name].linking.replace(/:(\w+)(\?|\(\.\+\))?/gu, (_, parameter) =>
          value(parameter as string),
        );
      return [
        { name: name as string, link: filled((parameter) => `${parameter}-1`) },
        {
          name: name as string,
          link: `${filled((parameter) => `a%20${parameter}%2B`)}?tab=x&q=a+b`,
        },
      ];
    }),
  ];
  for (const { name, link } of links) {
    const ours = resolveLink(`ryco-native://${link}`);
    const theirs = reactNavigation(link);
    expect(theirs?.name, link).toBe(name);
    expect(ours.kind === "tab" ? ours.tab : ours.kind === "route" ? ours.route : null, link).toBe(
      name,
    );
    expect("parameters" in ours ? ours.parameters : null, link).toEqual(theirs?.params ?? {});
  }
  for (const link of ["threads/env", "nowhere", "settings/nothing/here", "todo/scheduled/a"]) {
    const theirs = reactNavigation(link)?.name;
    const ours = resolveLink(`ryco-native://${link}`);
    expect(ours.kind === "route" ? ours.route : "NotFound", link).toBe(theirs);
  }
});
