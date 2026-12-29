import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTaskSourceMessages } from "@ryco/client-runtime/i18n/messages/mobileTaskSource";
import { PULL_REQUESTS_LIST_LIMIT } from "@ryco/client-runtime/state/pull-request-review";
import type { DraftWorktreeSource } from "@ryco/client-runtime/state/composer";
import { WorkItemProviderError } from "@ryco/contracts/work-items";
import * as Schema from "effect/Schema";

import type { TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import { hostReason } from "../pullRequests/presentation.ts";
import { createSync, type ScreenView } from "../pullRequests/view.ts";
import type { newTaskContract } from "./contract.ts";
import type { NewTaskForm } from "./form.ts";
import {
  branchSourceRows,
  filterSourceRows,
  issueSourceRows,
  NEW_TASK_SOURCE_KINDS,
  pullRequestSourceRows,
  workItemSourceRows,
  type NewTaskSourceKind,
  type NewTaskSourceRow,
} from "./model/newTaskSourceModel.ts";
import type { TaskSourceReads } from "./sourceReads.ts";

type SourcesValue = TopicValue<(typeof newTaskContract)["topics"]["sources"]>;

const isWorkItemError = Schema.is(WorkItemProviderError);
const SEARCH_LIMIT = 50;
const SEARCH_DELAY_MS = 250;
/** A search the page has nothing for asks the host from here on. */
const HOST_SEARCH_MIN_CHARS = 2;

export interface TaskSourceBrowser extends ScreenView {
  readonly read: () => SourcesValue;
  readonly showKind: (kind: NewTaskSourceKind) => void;
  readonly search: (query: string) => void;
  /** Starts the task from this row. False: it is not in the list any more. */
  readonly pick: (id: string) => boolean;
}

export const taskSourceText = () => i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages);

const keyOfSource = (source: DraftWorktreeSource) =>
  source.kind === "workItem" ? `workItem:${source.key}` : `${source.kind}:${source.number}`;

/**
 * What a task can start from, while its picker is open: one list per kind, read from the chosen
 * project's machine. The last known list shows at once and is read again behind it; typing narrows
 * it here, and asks the host when nothing here matches.
 */
export function openTaskSourceBrowser(
  { pullRequests }: Pick<PhoneCore, "pullRequests">,
  sourceReads: TaskSourceReads,
  form: NewTaskForm,
): TaskSourceBrowser {
  const { supervisor, apis, reads, sourceControl } = pullRequests;
  const { source: chosen, worktree: place, baseBranch: base } = form.read().state;
  const kind = createCell<NewTaskSourceKind>(
    chosen?.kind ?? (place.kind === "new" && base !== "" ? "branch" : "pr"),
  );
  const query = createCell("");
  const listeners = new Set<() => void>();
  let answer: {
    readonly key: string;
    readonly rows: ReadonlyArray<NewTaskSourceRow>;
    readonly error: string | null;
  } | null = null;
  let searching: { readonly key: string; readonly timer: ReturnType<typeof setTimeout> } | null =
    null;
  let closed = false;

  function target() {
    const { project, environment } = form.read();
    return {
      environmentId: project?.environmentId ?? null,
      projectId: project?.id ?? null,
      cwd: project?.cwd ?? null,
      connected: environment?.connectionState === "connected",
    };
  }

  const sync = createSync(follow, () => {
    for (const listener of [...listeners]) listener();
  });
  const deps = { supervisor, isFocused: () => true, onChange: () => sync() };
  const pages = {
    branch: createMobileQueryReader(sourceControl.vcsRefsQuery, deps),
    pr: createMobileQueryReader(reads.pullRequestListQuery, deps),
    issue: createMobileQueryReader(sourceReads.issuesQuery, deps),
    workItem: createMobileQueryReader(sourceReads.workItemsQuery, deps),
  };

  const branchRows = derived(
    ({ data }: { readonly data: ReturnType<typeof pages.branch.read>["data"] }) =>
      data && branchSourceRows(data.refs),
  );
  const pullRows = derived(
    ({ data }: { readonly data: ReturnType<typeof pages.pr.read>["data"] }) =>
      data && pullRequestSourceRows(data),
  );
  const issueRows = derived(
    ({ data }: { readonly data: ReturnType<typeof pages.issue.read>["data"] }) =>
      data && issueSourceRows(data),
  );
  const workItemRows = derived(
    ({ data }: { readonly data: ReturnType<typeof pages.workItem.read>["data"] }) =>
      data && workItemSourceRows(data),
  );
  const matching = derived(
    (input: { readonly rows: ReadonlyArray<NewTaskSourceRow>; readonly query: string }) =>
      filterSourceRows(input.rows, input.query),
  );

  function pageOf() {
    switch (kind.read()) {
      case "branch": {
        const page = pages.branch.read();
        return { page, rows: branchRows({ data: page.data }) };
      }
      case "pr": {
        const page = pages.pr.read();
        return { page, rows: pullRows({ data: page.data }) };
      }
      case "issue": {
        const page = pages.issue.read();
        return { page, rows: issueRows({ data: page.data }) };
      }
      case "workItem": {
        const page = pages.workItem.read();
        return { page, rows: workItemRows({ data: page.data }) };
      }
    }
  }

  /** The search the host is asked for; null while this list answers. */
  function hostSearchKey(): string | null {
    const { environmentId, cwd, connected } = target();
    const { rows } = pageOf();
    const words = query.read().trim();
    return connected &&
      rows !== null &&
      words.length >= HOST_SEARCH_MIN_CHARS &&
      matching({ rows, query: words }).length === 0
      ? JSON.stringify([environmentId, cwd, kind.read(), words])
      : null;
  }

  async function askHost(): Promise<ReadonlyArray<NewTaskSourceRow>> {
    const { environmentId, projectId, cwd } = target();
    const words = query.read().trim();
    if (environmentId === null || projectId === null || cwd === null) return [];
    const wanted = { cwd, query: words, limit: SEARCH_LIMIT };
    if (kind.read() === "branch") {
      return branchSourceRows((await apis.ensure(environmentId).vcs.listRefs(wanted)).refs);
    }
    const client = supervisor.read(environmentId)?.client;
    if (!client) return [];
    switch (kind.read()) {
      case "pr":
        return pullRequestSourceRows(await client.sourceControl.searchChangeRequests(wanted));
      case "issue":
        return issueSourceRows(await client.sourceControl.searchIssues(wanted));
      default:
        return workItemSourceRows(await client.workItems.search({ ...wanted, projectId }));
    }
  }

  function followSearch() {
    const key = hostSearchKey();
    if (key === (searching?.key ?? null)) return;
    if (searching) clearTimeout(searching.timer);
    searching = null;
    if (key === null || answer?.key === key) return;
    const timer = setTimeout(() => {
      const settle = (rows: ReadonlyArray<NewTaskSourceRow>, error: string | null) => {
        if (closed || hostSearchKey() !== key) return;
        answer = { key, rows, error };
        searching = null;
        sync();
      };
      void askHost().then(
        (rows) => settle(rows, null),
        (cause: unknown) => settle([], reasonOf(cause)),
      );
    }, SEARCH_DELAY_MS);
    searching = { key, timer };
  }

  function follow() {
    const { environmentId, projectId, cwd } = target();
    const shown = kind.read();
    const checkout = { environmentId, cwd };
    pages.branch.show({ ...checkout, enabled: shown === "branch" }, environmentId);
    pages.pr.show(
      {
        ...checkout,
        state: "open",
        limit: PULL_REQUESTS_LIST_LIMIT,
        enabled: shown === "pr",
      },
      environmentId,
    );
    pages.issue.show({ ...checkout, projectId, enabled: shown === "issue" }, environmentId);
    pages.workItem.show({ ...checkout, projectId, enabled: shown === "workItem" }, environmentId);
    followSearch();
  }

  const reasonOf = (cause: unknown) => {
    if (isWorkItemError(cause)) {
      // Its sentence is in `detail`; the message is empty.
      return cause.operation === "workItems.resolveProject"
        ? taskSourceText()("jiraLink", { reason: cause.detail })
        : cause.detail;
    }
    const said = (cause as Error)?.message;
    return typeof said === "string" && said.trim() !== ""
      ? hostReason(said)
      : taskSourceText()("failedDetail");
  };

  /** The rows on screen now: the page's, or what the host found. */
  function visible() {
    const { rows } = pageOf();
    const key = hostSearchKey();
    if (key !== null) return answer?.key === key ? answer.rows : [];
    return rows === null ? [] : matching({ rows, query: query.read().trim() });
  }

  const rowsOf = derived(
    (input: { readonly rows: ReadonlyArray<NewTaskSourceRow>; readonly selected: string | null }) =>
      input.rows.map((row) => ({
        id: row.key,
        title: row.title,
        detail: row.detail,
        selected: row.key === input.selected,
      })),
  );

  function read(): SourcesValue {
    const t = taskSourceText();
    const shown = kind.read();
    const { page, rows } = pageOf();
    const { connected } = target();
    const { source, worktree, baseBranch } = form.read().state;
    const key = hostSearchKey();
    const asking = key !== null && answer?.key !== key;
    const found = visible();
    const words = query.read().trim();
    const loading = asking || (rows === null && page.error === null && connected);
    const failure = key !== null && answer?.key === key ? answer.error : null;
    const empty = (): SourcesValue["state"]["empty"] => {
      if (found.length > 0 || loading) return null;
      const retry = t("retry");
      if (failure !== null) return { title: t("failed"), detail: failure, retry };
      if (rows === null) {
        return connected
          ? { title: t("failed"), detail: page.error ? reasonOf(page.error) : "", retry }
          : { title: t("offline"), detail: t("offlineDetail"), retry: null };
      }
      return words === ""
        ? { title: t(`empty.${shown}`), detail: t("emptyDetail"), retry: null }
        : { title: t("noMatch", { query: words }), detail: t("noMatchDetail"), retry: null };
    };
    const note = () => {
      if (rows === null) return null;
      if (!connected) return t("savedOffline");
      if (page.error) return t("savedFailed", { reason: reasonOf(page.error) });
      return page.savedAt === null ? null : t("saved");
    };
    return {
      state: {
        title: t("title"),
        kinds: NEW_TASK_SOURCE_KINDS.map((entry) => ({
          kind: entry.kind,
          label: t(`kind.${entry.kind}`),
        })),
        kind: shown,
        symbol: NEW_TASK_SOURCE_KINDS.find((entry) => entry.kind === shown)?.icon ?? "circle",
        searchPrompt: t(`search.${shown}`),
        loading,
        note: note(),
        empty: empty(),
      },
      lists: {
        rows: rowsOf({
          rows: found,
          selected: source
            ? keyOfSource(source)
            : worktree.kind === "new" && baseBranch !== ""
              ? `branch:${baseBranch}`
              : null,
        }),
      },
    };
  }

  const stop = subscribeAll([form.subscribe, kind.subscribe, query.subscribe, i18n.subscribe], () =>
    sync(),
  );
  sync();

  return {
    read,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnScreen: () => undefined,
    refresh: async () => {
      answer = null;
      const { environmentId, cwd } = target();
      if (kind.read() === "pr") {
        reads.requestFreshPullRequestList({
          environmentId,
          cwd,
          state: "open",
          limit: PULL_REQUESTS_LIST_LIMIT,
        });
      }
      await pages[kind.read()].read().refetch();
      sync();
    },
    showKind: (next) => {
      if (next === kind.read()) return;
      query.write("");
      kind.write(next);
    },
    search: (text) => query.write(text),
    pick: (id) => {
      const row = visible().find((entry) => entry.key === id);
      if (row === undefined) return false;
      return row.kind === "branch" ? form.chooseBranch(row.branch) : form.chooseSource(row.source);
    },
    close: () => {
      closed = true;
      stop();
      if (searching) clearTimeout(searching.timer);
      for (const page of Object.values(pages)) page.stop();
    },
  };
}
