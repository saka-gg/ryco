import {
  WORKSPACE_FILE_SEARCH_DEBOUNCE_MS,
  WORKSPACE_FILE_SEARCH_LIMIT,
  buildWorkspaceFileSearchRows,
  buildWorkspaceFileTree,
  countWorkspaceFiles,
  flattenWorkspaceFileTree,
  listEntriesSince,
  normalizeWorkspaceFileSearchQuery,
  workspaceFileBasename,
  type WorkspaceFileSearchRow,
  type WorkspaceFileTreeNode,
} from "@ryco/client-runtime/state/files";
import type { ProjectListEntriesResult } from "@ryco/contracts";

import { derived } from "../../bridge/source.ts";
import type { FilesT } from "./feature.ts";
import { folderOf, nameMatches } from "./model.ts";
import type { FilesPlace } from "./places.ts";

/** A list as old as this is asked for again when a screen opens. */
const FRESH_MS = 5_000;
const MAX_FOLDERS = 8;
const MAX_RECENT = 6;

interface Search {
  readonly query: string;
  readonly rows: ReadonlyArray<WorkspaceFileSearchRow> | null;
  /** The query `rows` answer. */
  readonly answered: string;
  readonly truncated: boolean;
  readonly busy: boolean;
  readonly failed: boolean;
}

interface Folder {
  result: ProjectListEntriesResult | null;
  tree: ReadonlyArray<WorkspaceFileTreeNode>;
  fileCount: number;
  loadedAt: number;
  failed: boolean;
  /** The read on its way. */
  loading: Promise<void> | null;
  expanded: ReadonlySet<string>;
  recent: ReadonlyArray<string>;
  search: Search | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Withdraws the search on its way. */
  searching: AbortController | null;
}

/** What this phone has read of each folder's list. In memory only: the names are the machine's. */
export function createFolders() {
  const folders = new Map<string, Folder>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  function folderAt(key: string): Folder {
    let folder = folders.get(key);
    if (folder === undefined) {
      folder = {
        result: null,
        tree: [],
        fileCount: 0,
        loadedAt: 0,
        failed: false,
        loading: null,
        expanded: new Set(),
        recent: [],
        search: null,
        timer: null,
        searching: null,
      };
    }
    // The one used last is kept longest.
    folders.delete(key);
    folders.set(key, folder);
    if (folders.size > MAX_FOLDERS) folders.delete(folders.keys().next().value!);
    return folder;
  }

  function load(place: FilesPlace): Promise<void> {
    const folder = folderAt(place.key);
    if (folder.loading !== null) return folder.loading;
    const { api } = place;
    if (api === null) return Promise.resolve();
    const read = listEntriesSince(api.projects.listEntries, place.cwd, folder.result).then(
      (result) => {
        if (result !== folder.result) {
          folder.result = result;
          folder.tree = buildWorkspaceFileTree(result.entries);
          folder.fileCount = countWorkspaceFiles(folder.tree);
        }
        folder.failed = false;
      },
      () => {
        folder.failed = true;
      },
    );
    folder.loading = read.finally(() => {
      folder.loading = null;
      folder.loadedAt = Date.now();
      changed();
    });
    return folder.loading;
  }

  function stopSearch(folder: Folder) {
    if (folder.timer !== null) clearTimeout(folder.timer);
    folder.timer = null;
    folder.searching?.abort();
    folder.searching = null;
  }

  function search(place: FilesPlace, typed: string): void {
    const folder = folderAt(place.key);
    const query = normalizeWorkspaceFileSearchQuery(typed);
    if (query === (folder.search?.query ?? "")) return;
    stopSearch(folder);
    if (query === "") {
      folder.search = null;
      return changed();
    }
    const { api } = place;
    const last = folder.search;
    folder.search = {
      query,
      rows: last?.rows ?? null,
      answered: last?.answered ?? "",
      truncated: last?.truncated ?? false,
      busy: api !== null,
      failed: api === null,
    };
    changed();
    if (api === null) return;
    folder.timer = setTimeout(() => {
      folder.timer = null;
      const asking = new AbortController();
      folder.searching = asking;
      const settle = (next: Partial<Search>) => {
        // Only the newest query's answer counts.
        if (asking.signal.aborted || folder.search?.query !== query) return;
        folder.searching = null;
        folder.search = { ...folder.search, ...next, busy: false };
        changed();
      };
      api.projects
        .searchEntries(
          { cwd: place.cwd, query, limit: WORKSPACE_FILE_SEARCH_LIMIT },
          { signal: asking.signal },
        )
        .then(
          ({ entries, truncated }) =>
            settle({
              rows: buildWorkspaceFileSearchRows(entries),
              answered: query,
              truncated,
              failed: false,
            }),
          () => settle({ rows: null, failed: true }),
        );
    }, WORKSPACE_FILE_SEARCH_DEBOUNCE_MS);
  }

  function searchAgain(place: FilesPlace, folder: Folder): void {
    const last = folder.search;
    if (last === null) return;
    stopSearch(folder);
    // What it found stays on screen until the new answer is there.
    folder.search = { ...last, query: "" };
    search(place, last.query);
  }

  return {
    read: (key: string): Folder => folderAt(key),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads the list if nothing recent is there. */
    ensure: (place: FilesPlace): void => {
      const folder = folderAt(place.key);
      if (folder.loading !== null || Date.now() - folder.loadedAt < FRESH_MS) return;
      void load(place);
    },
    /** Reads a list that was never read, as after `forget`, or is outdated. For every change of a store. */
    ensureRead: (place: FilesPlace): void => {
      const folder = folderAt(place.key);
      if (folder.loading !== null || folder.loadedAt !== 0) return;
      if (folder.search?.busy === false) searchAgain(place, folder);
      void load(place);
    },
    /** Files changed in a folder of the machine, or in any: whoever shows its list reads it again. */
    outdate: (environmentId: string, cwd: string | null): void => {
      for (const [key, folder] of [...folders]) {
        if (
          cwd === null ? !key.startsWith(`${environmentId}\n`) : key !== `${environmentId}\n${cwd}`
        )
          continue;
        const askAgain = () => {
          folder.loadedAt = 0;
          changed();
        };
        // The read on its way may have begun before the change.
        void (folder.loading?.then(askAgain) ?? askAgain());
      }
    },
    /** Drops what was read of a machine; an answer on its way brings nothing back. */
    forget: (environmentId: string): void => {
      for (const [key, folder] of [...folders]) {
        if (!key.startsWith(`${environmentId}\n`)) continue;
        stopSearch(folder);
        folders.delete(key);
      }
      changed();
    },
    refresh: async (place: FilesPlace): Promise<void> => {
      const folder = folderAt(place.key);
      searchAgain(place, folder);
      await load(place);
    },
    /** Another connection: the list may have changed while there was none. */
    reconnected: (place: FilesPlace): void => {
      const folder = folderAt(place.key);
      // One that was asked over the connection before may never be answered.
      if (folder.search?.failed || folder.search?.busy) searchAgain(place, folder);
      // A read over the connection before may still fail.
      void (folder.loading?.then(() => load(place)) ?? load(place));
    },
    toggle: (key: string, path: string): void => {
      const folder = folderAt(key);
      const expanded = new Set(folder.expanded);
      if (!expanded.delete(path)) {
        expanded.add(path);
        // A folder that holds nothing but one folder opens with it.
        let node = findNode(folder.tree, path);
        while (node?.children.length === 1 && node.children[0]!.kind === "directory") {
          node = node.children[0]!;
          expanded.add(node.path);
        }
      }
      folder.expanded = expanded;
      changed();
    },
    collapseAll: (key: string): void => {
      folderAt(key).expanded = new Set();
      changed();
    },
    search,
    opened: (key: string, path: string): void => {
      const folder = folderAt(key);
      if (folder.recent[0] === path) return;
      folder.recent = [path, ...folder.recent.filter((entry) => entry !== path)].slice(
        0,
        MAX_RECENT,
      );
      changed();
    },
  };
}

function findNode(
  nodes: ReadonlyArray<WorkspaceFileTreeNode>,
  path: string,
): WorkspaceFileTreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (path.startsWith(`${node.path}/`)) return findNode(node.children, path);
  }
  return null;
}

/** The rows, built again only when the tree, what is open, the search or the language changed. */
export function browserRows() {
  const tree = derived(
    ({
      nodes,
      expanded,
      t,
    }: {
      readonly nodes: ReadonlyArray<WorkspaceFileTreeNode>;
      readonly expanded: ReadonlySet<string>;
      readonly t: FilesT;
    }) =>
      flattenWorkspaceFileTree({ nodes, expanded }).map(({ node, depth }) => {
        const isFolder = node.kind === "directory";
        const isExpanded = isFolder && expanded.has(node.path);
        return {
          id: node.path,
          name: node.name,
          folder: null,
          isFolder,
          depth,
          isExpanded,
          matches: [],
          accessibilityLabel: t(isFolder ? "files.folder" : "files.file", { name: node.name }),
          accessibilityValue: isFolder ? t(isExpanded ? "files.expanded" : "files.collapsed") : "",
        };
      }),
  );
  const found = derived(
    ({
      rows,
      query,
      t,
    }: {
      readonly rows: ReadonlyArray<WorkspaceFileSearchRow>;
      readonly query: string;
      readonly t: FilesT;
    }) =>
      rows.map((row) => ({
        id: row.path,
        name: row.name,
        folder: row.parentPath ?? "",
        isFolder: row.kind === "directory",
        depth: 0,
        isExpanded: false,
        matches: nameMatches(row.path, query),
        accessibilityLabel: t(row.kind === "directory" ? "files.folder" : "files.file", {
          name: row.name,
        }),
        accessibilityValue: row.parentPath ?? "",
      })),
  );
  const recent = derived(
    ({ paths, t }: { readonly paths: ReadonlyArray<string>; readonly t: FilesT }) =>
      paths.map((path) => {
        const name = workspaceFileBasename(path);
        return {
          // Never a row's id in the tree, which is on the same screen: no path in it starts so.
          id: `/${path}`,
          path,
          name,
          folder: folderOf(path),
          accessibilityLabel: t("files.file", { name }),
        };
      }),
  );
  return { tree, found, recent };
}

export type Folders = ReturnType<typeof createFolders>;
