import { LINK_ROUTE_NAMES } from "../src/features/navigation/model/links.ts";
import {
  MVP_ALL_ROOT_ROUTES,
  type MvpRouteDescriptor,
} from "../src/features/navigation/model/routeTable.ts";
import { enumCase, HEADER, member, type SwiftFile } from "./swiftContract.ts";

function presentationOf({ ios }: MvpRouteDescriptor): string {
  switch (ios.presentation) {
    case "card":
      return ".push";
    case "fullScreenModal":
      return ".fullScreen";
    case "formSheet":
      return `.sheet(detents: [${(ios.sheetAllowedDetents ?? [1]).join(", ")}])`;
  }
}

/** The route table's iOS presentations, so the app does not keep a second list of them. */
export function routePresentationsSource(): SwiftFile {
  const cases = LINK_ROUTE_NAMES.map((name) => {
    const route: MvpRouteDescriptor = MVP_ALL_ROOT_ROUTES[name];
    return { swift: member(enumCase(name)), presentation: presentationOf(route), route };
  });
  const solid = cases.filter(({ route }) => route.headerPreset === "solid");
  return {
    name: "RoutePresentations.swift",
    content:
      `${HEADER}/// How a screen comes up: \`ios\` in \`features/navigation/model/routeTable.ts\`.\n` +
      `public enum RoutePresentation: Hashable, Sendable {\n  case push\n` +
      `  /// Fractions of the screen's height, lowest first.\n  case sheet(detents: [Double])\n  case fullScreen\n}\n\n` +
      `extension NavigationRouteName {\n  public var presentation: RoutePresentation {\n    switch self {\n` +
      cases
        .filter(({ presentation }) => presentation !== ".push")
        .map(({ swift, presentation }) => `    case .${swift}: ${presentation}\n`)
        .join("") +
      `    default: .push\n    }\n  }\n\n` +
      `  /// Whether content may not show through the navigation bar: code and terminals scroll under it.\n` +
      `  public var hasSolidBar: Bool {\n    switch self {\n    case\n${solid
        .map(({ swift }) => `      .${swift}`)
        .join(",\n")}:\n      true\n    default: false\n    }\n  }\n}\n`,
  };
}
