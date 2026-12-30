import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { mobileFileSearchMessages } from "@ryco/client-runtime/i18n/messages/mobileFileSearch";
import {
  CONTENT_SEARCH_MAX_LOADED_MATCHES,
  DEFAULT_CONTENT_SEARCH_OPTIONS,
  type WorkspaceContentSearchSnapshot,
} from "@ryco/client-runtime/state/files";
import type { ProjectContentMatch } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";
import { previewRuns, searchRows, searchView } from "./model.ts";

const match: ProjectContentMatch = {
  path: "src/login.ts",
  lineNumber: 9,
  preview: "log in",
  ranges: [{ start: 0, end: 3 }],
};
const ready: WorkspaceContentSearchSnapshot = {
  query: "log",
  options: DEFAULT_CONTENT_SEARCH_OPTIONS,
  status: "ready",
  matches: [match],
  hasMore: false,
  loadingMore: false,
  timedOut: false,
  stoppedEarly: false,
  partial: false,
  capped: false,
  error: null,
};

describe("find in files results", () => {
  it("keeps one header per path and stable, unique keys when later pages repeat lines", () => {
    const first = [match, { ...match, path: "src:9:0" }];
    const before = searchRows(first);
    const after = searchRows([...first, { ...match, preview: "log on" }, match]);
    expect(after.map((row) => row.kind)).toEqual([
      "file",
      "match",
      "match",
      "match",
      "file",
      "match",
    ]);
    expect(after[0]).toMatchObject({ group: { name: "login.ts", parentPath: "src" } });
    expect(new Set(after.map((row) => row.key)).size).toBe(after.length);
    expect(after.map((row) => row.key)).toEqual(
      expect.arrayContaining(before.map((row) => row.key)),
    );
  });

  it("preserves UTF-16 characters across highlight boundaries and overlapping ranges", () => {
    expect(previewRuns("a🌲🌳z", [{ start: 2, end: 4 }])).toEqual([
      { text: "a", match: false },
      { text: "🌲🌳", match: true },
      { text: "z", match: false },
    ]);
    const runs = previewRuns("a🌲🌳z", [
      { start: 3, end: 42 },
      { start: 1, end: 4 },
    ]);
    expect(runs.map((run) => run.text).join("")).toBe("a🌲🌳z");
    expect(previewRuns("", [])).toEqual([]);
  });
});

describe("find in files labels", () => {
  it("distinguishes idle, too short, searching and empty", () => {
    expect(searchView(null)).toMatchObject({ status: null, empty: null, footer: null });
    expect(searchView({ ...ready, status: "tooShort", matches: [] }).footer).toContain("two");
    expect(searchView({ ...ready, status: "searching" }).status).toBe("Searching…");
    expect(searchView({ ...ready, matches: [] })).toMatchObject({
      status: "0 matches",
      empty: "No matches",
    });
    expect(searchView(ready).status).toBe("1 match");
  });

  it("offers only the action the controller can take next", () => {
    const next = { ...ready, hasMore: true };
    expect(searchView(next)).toMatchObject({
      status: "1+ matches",
      more: "Load more matches",
      keepSearching: null,
    });
    const paused = { ...next, matches: [], timedOut: true, stoppedEarly: true };
    expect(searchView(paused)).toMatchObject({
      more: null,
      keepSearching: "Keep searching",
      empty: null,
    });
    expect(searchView({ ...paused, loadingMore: true })).toMatchObject({
      status: "Searching…",
      more: null,
      keepSearching: null,
    });
    const capped = {
      ...next,
      capped: true,
      matches: Array.from({ length: CONTENT_SEARCH_MAX_LOADED_MATCHES }, () => match),
    };
    expect(searchView(capped)).toMatchObject({
      footer: "Showing the first 2,000 matches.",
      more: null,
    });
    expect(searchView({ ...capped, partial: true }).footer).toBe(
      "Only part of this workspace was searched.",
    );
  });

  it("shows a localized reason for each kind of retry without echoing machine details", async () => {
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      const t = i18n.translator(i18n.getSnapshot(), mobileFileSearchMessages);
      const failure = {
        ...ready,
        status: "error",
        hasMore: true,
        error: { reason: "failed", message: "Permission denied in /private/work" },
      } as const;
      expect(searchView({ ...failure, matches: [] }, t)).toMatchObject({
        error: "Die Dateien konnten nicht durchsucht werden.",
        retry: "Erneut versuchen",
        more: null,
      });
      expect(searchView(failure, t).error).toBe("Weitere Treffer konnten nicht geladen werden.");
      const cursor = searchView({ ...failure, error: { ...failure.error, reason: "cursor" } }, t);
      expect(cursor.error).toContain("von vorn");
      expect(JSON.stringify(cursor)).not.toContain("private");
    } finally {
      await i18n.select(previous);
    }
  });
});
