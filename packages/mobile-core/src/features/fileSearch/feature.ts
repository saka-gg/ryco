import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFileSearchMessages } from "@ryco/client-runtime/i18n/messages/mobileFileSearch";
import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import {
  createWorkspaceContentSearch,
  DEFAULT_CONTENT_SEARCH_OPTIONS,
  normalizeWorkspaceRelativePath,
  selectProjectContentSearchSupported,
  type WorkspaceContentSearch,
  type ContentSearchOptions,
} from "@ryco/client-runtime/state/files";
import type { ProjectContentMatch } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import {
  failureOf,
  implementFeature,
  type Feature,
  type TopicValue,
} from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createPlaces, type FilesScopeParams } from "../files/places.ts";
import { fileSearchContract } from "./contract.ts";
import { previewRuns, searchRows, searchView } from "./model.ts";

type Page = TopicValue<(typeof fileSearchContract)["topics"]["page"]>;
const text = () => i18n.translator(i18n.getSnapshot(), mobileFileSearchMessages);
const failure = failureOf(fileSearchContract.commands.query);
const keyOf = ({ environmentId, threadId, projectId }: FilesScopeParams) =>
  JSON.stringify([environmentId, threadId, projectId]);
const noMatches: readonly ProjectContentMatch[] = [];

function results({
  matches,
  t,
}: {
  readonly matches: readonly ProjectContentMatch[];
  readonly t: ReturnType<typeof text>;
}): Page["lists"]["rows"] {
  return searchRows(matches).map((row) => {
    if (row.kind === "file")
      return {
        id: row.key,
        kind: row.kind,
        path: row.group.path,
        name: row.group.name,
        parent: row.group.parentPath,
        line: null,
        lineLabel: null,
        runs: [],
      };
    const { path, lineNumber, preview, ranges } = row.match;
    return {
      id: row.key,
      kind: row.kind,
      path,
      name: null,
      parent: null,
      line: lineNumber,
      lineLabel: t("line", { number: lineNumber }),
      runs: previewRuns(preview, ranges),
    };
  });
}

export function fileSearchFeature(core: PhoneCore): Feature {
  const places = createPlaces(core);
  const lifecycle = core.platform.appLifecycle;
  const live = (scope: FilesScopeParams) => places.live(scope, WS_METHODS.projectsSearchContent);
  type Live = NonNullable<ReturnType<typeof live>>;
  const supported = (place: Live) =>
    selectProjectContentSearchSupported(readEnvironmentServerConfig(place.environmentId) ?? null);
  const same = (left: Live, right: Live | null) =>
    left.key === right?.key && left.api === right.api && left.shell === right.shell;
  // Unlike the folder tree, a query belongs to one screen's scope. Two chats can share a path.
  function session(scope: FilesScopeParams) {
    const listeners = new Set<() => void>();
    const rowsOf = derived(results);
    let source: { readonly place: Live; readonly search: WorkspaceContentSearch } | null = null;
    let owner: string | null = null;
    let query = "";
    let options: ContentSearchOptions = DEFAULT_CONTENT_SEARCH_OPTIONS;
    let stop = () => {};
    const changed = () => {
      for (const callback of [...listeners]) callback();
    };
    function dispose() {
      source?.search.dispose();
      source = null;
    }
    function sync() {
      const place = live(scope);
      if (
        !place ||
        !supported(place) ||
        !lifecycle.isForeground() ||
        (source && !same(source.place, place))
      )
        dispose();
      // A moved checkout is a new search. Never send text intended for the old workspace.
      if (owner !== null && places.read(scope)?.key !== owner) {
        owner = null;
        query = "";
        options = DEFAULT_CONTENT_SEARCH_OPTIONS;
      }
      if (place && supported(place) && !source && lifecycle.isForeground()) {
        owner = place.key;
        const search = createWorkspaceContentSearch({
          cwd: place.cwd,
          query,
          options,
          search: async (request, { signal }) => {
            // The controller runs this on a later microtask, including after a page request.
            if (
              signal.aborted ||
              !same(place, live(scope)) ||
              !supported(place) ||
              !lifecycle.isForeground()
            )
              throw new Error(text()("invalid"));
            const page = await place.api.projects.searchContent(request, { signal });
            return {
              ...page,
              matches: page.matches.filter(
                (match) =>
                  !match.path.includes("\0") &&
                  normalizeWorkspaceRelativePath(match.path) === match.path,
              ),
            };
          },
        });
        source = { place, search };
        search.subscribe(changed);
      }
      changed();
    }
    return {
      read(): Page {
        const t = text();
        const place = live(scope);
        const missing = !places.read(scope);
        const unsupported = place && !supported(place);
        const valid = !!(
          place &&
          !unsupported &&
          source &&
          same(source.place, place) &&
          lifecycle.isForeground()
        );
        const snapshot = valid ? (source?.search.getSnapshot() ?? null) : null;
        const { wholeWord: wholeWordLabel, ...view } = searchView(snapshot, t);
        return {
          state: {
            ...view,
            ...options,
            wholeWordLabel,
            clear: t("clear"),
            query: missing ? "" : query,
            problem: missing
              ? t("missing")
              : !place
                ? t("offline")
                : unsupported
                  ? t("unsupported")
                  : null,
            problemDetail: unsupported ? t("unsupportedDetail") : null,
          },
          lists: { rows: rowsOf({ matches: snapshot?.matches ?? noMatches, t }) },
        };
      },
      subscribe(notify: () => void) {
        listeners.add(notify);
        if (listeners.size === 1) {
          stop = subscribeAll(
            [
              () =>
                registerEnvironmentDevicePurge((id) => {
                  if (id !== scope.environmentId) return;
                  dispose();
                  query = "";
                  options = DEFAULT_CONTENT_SEARCH_OPTIONS;
                  sync();
                }),
              () =>
                core.checkoutChanges.subscribe((id, cwd) => {
                  if (
                    !source ||
                    id !== scope.environmentId ||
                    (cwd !== null && source.place.cwd !== cwd)
                  )
                    return;
                  dispose();
                  sync();
                }),
              places.subscribe,
              subscribeEnvironmentServerConfigs,
              core.settings.subscribeConnections,
              i18n.subscribe,
              (callback) => lifecycle.subscribe(() => callback()),
            ],
            sync,
          );
          sync();
        }
        return () => {
          listeners.delete(notify);
          if (listeners.size) return;
          stop();
          dispose();
          active.delete(keyOf(scope));
        };
      },
      apply(run: (search: WorkspaceContentSearch) => void) {
        if (
          !source ||
          !same(source.place, live(scope)) ||
          !supported(source.place) ||
          !lifecycle.isForeground()
        )
          throw failure("failed", text()("invalid"));
        run(source.search);
        changed();
        return {};
      },
      setQuery(raw: string) {
        return this.apply((search) => {
          query = raw;
          search.setQuery(raw);
        });
      },
      setOptions(next: ContentSearchOptions) {
        return this.apply((search) => {
          options = next;
          search.setOptions(options);
        });
      },
    };
  }
  const active = new Map<string, ReturnType<typeof session>>();
  const current = (scope: FilesScopeParams) => {
    const state = active.get(keyOf(scope));
    if (!state) throw failure("failed", text()("invalid"));
    return state;
  };
  return implementFeature(fileSearchContract, {
    topics: {
      page: (scope) => {
        const key = keyOf(scope);
        const held = active.get(key) ?? session(scope);
        return {
          read: held.read,
          subscribe: (notify) => {
            active.set(key, held);
            return held.subscribe(notify);
          },
        };
      },
    },
    commands: {
      query: async (payload) => current(payload).setQuery(payload.query),
      options: async (payload) =>
        current(payload).setOptions({
          caseSensitive: payload.caseSensitive,
          wholeWord: payload.wholeWord,
        }),
      more: async (ref) => current(ref).apply((search) => search.loadMore()),
      keepSearching: async (ref) => current(ref).apply((search) => search.keepSearching()),
      retry: async (ref) => current(ref).apply((search) => search.retry()),
    },
  });
}
