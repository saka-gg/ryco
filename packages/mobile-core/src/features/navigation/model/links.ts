import { routeFilePathParam } from "@ryco/client-runtime/state/files";

import { isWorkspaceDeepLink } from "../../access/model/appAccess.ts";
import {
  extractPairingToken,
  extractPairingUrlFromQrPayload,
} from "../../connection/model/pairing.ts";
import { rewriteIncomingSharePath } from "./incomingSharePath.ts";
import { MAIN_TAB_NAMES, MAIN_TABS, type MainTabName, rewriteLegacyTabPath } from "./mainTabs.ts";
import { MVP_ALL_ROOT_ROUTES, type MvpAnyRootRouteName } from "./routeTable.ts";

/** Every screen a link can name. Home is the tabs, and NotFound is what is left. */
export type LinkRouteName = Exclude<MvpAnyRootRouteName, "Home" | "NotFound">;

export const LINK_ROUTE_NAMES = (Object.keys(MVP_ALL_ROOT_ROUTES) as MvpAnyRootRouteName[]).filter(
  (name): name is LinkRouteName => name !== "Home" && name !== "NotFound",
);

type LinkParameters = Readonly<Record<string, string>>;

export type LinkTarget =
  | { readonly kind: "tab"; readonly tab: MainTabName; readonly parameters: LinkParameters }
  | { readonly kind: "route"; readonly route: LinkRouteName; readonly parameters: LinkParameters }
  /** A machine's pairing link, for the screen that adds one. */
  | { readonly kind: "pairing"; readonly link: string }
  | { readonly kind: "unknown" };

/** What to do with a link that arrives before the workspace is open. */
export type LockedLinkPolicy = "wait" | "open" | "ignore";

interface Segment {
  /** A word to find, or null for a parameter. */
  readonly literal: string | null;
  readonly name: string;
  readonly optional: boolean;
  /** Takes every segment that is left, a file's path. */
  readonly rest: boolean;
}

/** The table's three parameter forms: `:name`, `:name?` and `:name(.+)`. */
function parsePattern(linking: string): ReadonlyArray<Segment> {
  return linking.split("/").map((part) => {
    const [, name, suffix] = /^:(\w+)(\?|\(\.\+\))?$/u.exec(part) ?? [];
    if (name === undefined) {
      if (/[:?(*]/u.test(part)) throw new Error(`The link ${linking} uses an unknown form.`);
      return { literal: part, name: "", optional: false, rest: false };
    }
    return { literal: null, name, optional: suffix === "?", rest: suffix === "(.+)" };
  });
}

/** Words before parameters, position by position, so `issues/new` is not an issue's number. */
function compareSpecificity(left: ReadonlyArray<Segment>, right: ReadonlyArray<Segment>): number {
  const weight = (segment: Segment | undefined) =>
    segment === undefined ? 3 : segment.literal !== null ? 0 : segment.rest ? 2 : 1;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = weight(left[index]) - weight(right[index]);
    if (difference !== 0) return difference;
  }
  return 0;
}

const PATTERNS = LINK_ROUTE_NAMES.map((route) => ({
  route,
  segments: parsePattern(MVP_ALL_ROOT_ROUTES[route].linking),
})).toSorted((left, right) => compareSpecificity(left.segments, right.segments));

function matchPattern(
  pattern: ReadonlyArray<Segment>,
  path: ReadonlyArray<string>,
): Record<string, string> | null {
  const parameters: Record<string, string> = {};
  for (const [index, segment] of pattern.entries()) {
    const value = path[index];
    if (value === undefined) {
      if (segment.optional) continue;
      return null;
    }
    if (segment.literal !== null) {
      if (segment.literal !== value) return null;
    } else if (segment.rest) {
      parameters[segment.name] = path.slice(index).join("/");
      return parameters;
    } else {
      parameters[segment.name] = value;
    }
  }
  return path.length > pattern.length ? null : parameters;
}

/** The path of an app link and its query: `ryco://threads/a/b?x=1` is `threads/a/b` and `x=1`. */
function splitLink(link: string): { readonly path: string; readonly query: string } {
  const bare = link
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .replace(/#.*$/su, "");
  const rewritten = rewriteLegacyTabPath(rewriteIncomingSharePath(bare));
  const [path = "", ...query] = rewritten.split("?");
  return { path, query: query.join("?") };
}

function decodeSegments(path: string): ReadonlyArray<string> | null {
  try {
    return path
      .split("/")
      .filter((segment) => segment !== "")
      .map(decodeURIComponent);
  } catch {
    return null;
  }
}

/** The first value of each key; a parameter of the path wins over the query's. */
function withQuery(query: string, parameters: LinkParameters): LinkParameters {
  const merged: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(query)) merged[key] ??= value;
  return { ...merged, ...parameters };
}

function pairingLinkOf(link: string): string | null {
  try {
    const pairing = extractPairingUrlFromQrPayload(link);
    // `<scheme>://pair?host=…#token=…`, or a link that wraps a machine's own.
    const isPairLink = /^[a-z][a-z0-9+.-]*:\/\/\/?pair(?:[/?#]|$)/iu.test(link.trim());
    return pairing !== link.trim() || (isPairLink && extractPairingToken(link) !== null)
      ? pairing
      : null;
  } catch {
    return null;
  }
}

/**
 * Where a link leads: the paths of the route table, the tabs, and pairing links.
 * React Navigation does this for the Expo app; `test/linkParity.test.ts` holds
 * the two to one answer.
 */
export function resolveLink(link: string): LinkTarget {
  const pairing = pairingLinkOf(link);
  if (pairing !== null) return { kind: "pairing", link: pairing };

  const { path, query } = splitLink(link);
  const segments = decodeSegments(path);
  if (segments === null) return { kind: "unknown" };

  const tab = MAIN_TAB_NAMES.find((name) => MAIN_TABS[name].linking === segments.join("/"));
  if (tab !== undefined) return { kind: "tab", tab, parameters: withQuery(query, {}) };

  for (const { route, segments: pattern } of PATTERNS) {
    const parameters = matchPattern(pattern, segments);
    if (parameters === null) continue;
    if (parameters.path !== undefined) {
      // A workspace file: nothing outside the workspace may be named.
      const file = routeFilePathParam(parameters.path);
      if (file === null) return { kind: "unknown" };
      parameters.path = file;
    }
    return { kind: "route", route, parameters: withQuery(query, parameters) };
  }
  return { kind: "unknown" };
}

/** The first run has two screens of its own; workspace links wait until it is over. */
export function lockedLinkPolicy(link: string, target: LinkTarget): LockedLinkPolicy {
  if (target.kind === "pairing") return "open";
  if (target.kind === "route" && (target.route === "Access" || target.route === "ConnectionsNew")) {
    return "open";
  }
  return target.kind !== "unknown" && isWorkspaceDeepLink(link) ? "wait" : "ignore";
}
