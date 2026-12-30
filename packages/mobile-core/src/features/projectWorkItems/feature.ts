import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectWorkItemsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectWorkItems";
import type { WorkItemDetail, WorkItemSummary } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { EXPLORER_SEARCH_LIMIT, explorerSearchResults } from "@ryco/shared/sourceControlSearch";

import {
  CommandFailure,
  implementFeature,
  type Feature,
  type TopicValue,
} from "../../bridge/implement.ts";
import { relativeTime } from "../../model/relativeTime.ts";
import type { PhoneCore } from "../../runtime.ts";
import { explorerResource, type ExplorerCheckout } from "../projectExplorer/resource.ts";
import { addIssueTask, issueTaskLabel } from "../projectExplorer/task.ts";
import { commentBodyToSend } from "../projectIssues/model.ts";
import { projectWorkItemsContract } from "./contract.ts";
import {
  deriveWorkItemDetail,
  deriveWorkItemDetailItems,
  isJiraConfigured,
  normalizeWorkItemKey,
  planWorkItemSearch,
  stateOptions,
  transitionLabel,
  translatedWorkItemRow,
  workItemWebUrl,
  WORK_ITEM_LIST_LIMIT,
} from "./model.ts";

type Topics = typeof projectWorkItemsContract.topics;
type ListParams = Topics["list"]["params"]["Type"];
type DetailParams = Topics["detail"]["params"]["Type"];
type DetailValue = TopicValue<Topics["detail"]>;
const text = () => i18n.translator(i18n.getSnapshot(), mobileProjectWorkItemsMessages);
const time = (ms: number | null) => (ms === null ? null : relativeTime(new Date(ms).toISOString()));

/** Jira only. The same work-item API also serves other trackers. */
function jiraItems(rows: ReadonlyArray<WorkItemSummary>) {
  const items = new Map<string, WorkItemSummary>();
  for (const row of rows) {
    const key = normalizeWorkItemKey(row.key);
    if (row.provider === "jira" && key) items.set(key, row.key === key ? row : { ...row, key });
  }
  return [...items.values()];
}

async function loadList(target: ExplorerCheckout, params: ListParams, isCurrent: () => boolean) {
  const { client, projectId } = target;
  const { state, attempt, searchAll } = params;
  const query = params.query.trim();
  const list = await target.list(JSON.stringify([state, attempt]), async () => {
    const link = await client.atlassian.getProjectLink({ projectId });
    if (!isJiraConfigured(link)) return null;
    if (!target.allows(WS_METHODS.workItemsList)) throw new Error(text()("changed"));
    return jiraItems(
      await client.workItems.list({ projectId, state, limit: WORK_ITEM_LIST_LIMIT }),
    );
  });
  const plan = planWorkItemSearch({
    items: list ?? [],
    state,
    query,
    settledQuery: query,
    searchAll,
  });
  let matches: ReadonlyArray<WorkItemSummary> | null = null;
  let failed = false;
  // Another topic may still need the list, but only this reading can send its search text.
  if (list && plan.searchHost && isCurrent()) {
    try {
      if (!target.allows(WS_METHODS.workItemsSearch)) throw new Error(text()("changed"));
      matches = jiraItems(
        await client.workItems.search({ projectId, state, query, limit: EXPLORER_SEARCH_LIMIT }),
      );
    } catch {
      // Keep any local matches if the optional wider search failed.
      failed = true;
    }
  }
  // Older nodes may ignore the filter. Apply the same state rules locally to both sets.
  const wrongState =
    matches &&
    planWorkItemSearch({ items: matches, state, query: "", settledQuery: "" }).local.length !==
      matches.length;
  return {
    linked: list !== null,
    searchAll: plan.canSearchAll,
    rows: explorerSearchResults(plan, matches, state),
    limited: matches && matches.length >= EXPLORER_SEARCH_LIMIT,
    wrongState,
    failed,
  };
}

function detailRows(
  view: ReturnType<typeof deriveWorkItemDetail> | null,
): DetailValue["lists"]["rows"] {
  const t = text();
  const seen = new Set<string>();
  return deriveWorkItemDetailItems(view, t).map((entry) => {
    // Two linked repositories can both have pull request #1.
    let id = entry.key;
    let index = 1;
    while (seen.has(id)) id = entry.key + "-" + index++;
    seen.add(id);
    const { kind } = entry;
    switch (kind) {
      case "description":
        return { id, content: { kind, body: entry.body } };
      case "section":
        return { id, content: { kind, title: entry.title, detail: entry.detail } };
      case "note":
        return { id, content: { kind, text: entry.text } };
      case "comment":
        return {
          id,
          content: {
            kind,
            author: entry.row.author,
            time: time(entry.row.atMs),
            body: entry.row.body,
          },
        };
      case "linked":
        return {
          id,
          content: {
            kind,
            number: "#" + entry.change.number,
            title: entry.change.title,
            status: t(`state.${entry.change.state}`),
            url: workItemWebUrl(entry.change.url),
          },
        };
    }
  });
}

function checkedKey(input: string, params: DetailParams, detail: WorkItemDetail) {
  const key = normalizeWorkItemKey(params.key);
  if (!key || input !== key || detail.provider !== "jira" || detail.key.toUpperCase() !== key) {
    throw new CommandFailure("failed", text()("changed"));
  }
  return key;
}

export function projectWorkItemsFeature(core: PhoneCore): Feature {
  const resource = explorerResource(core, "work-items");
  return implementFeature(projectWorkItemsContract, {
    topics: {
      list: (params) => {
        const query = params.query.trim();
        const reader = resource.open(params, {
          kind: "list",
          methods: [WS_METHODS.atlassianGetProjectLink, WS_METHODS.workItemsList],
          delayMs: query && !params.searchAll ? 250 : 0,
          load: (target, isCurrent) => loadList(target, params, isCurrent),
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem } = reader.read();
            const t = text();
            const linked = value?.linked === true;
            const error = problem ?? (value?.failed ? t("searchFailed") : null);
            const rows =
              value?.rows.map((item) => {
                const { key, updatedAtMs, ...row } = translatedWorkItemRow(item, t);
                return {
                  id: key,
                  ...row,
                  updated: time(updatedAtMs),
                  accessibilityLabel: t("row", { key, title: row.title, state: row.stateLabel }),
                };
              }) ?? [];
            const empty =
              loading || error || rows.length
                ? null
                : !linked
                  ? { title: t("unlinked"), detail: t("unlinkedDetail") }
                  : {
                      title: t(query ? "noMatches" : "empty"),
                      detail: t(query ? "noMatchesDetail" : "emptyDetail"),
                    };
            return {
              state: {
                title: t("title"),
                linked,
                filters: stateOptions(t).map(({ value, label }) => ({
                  id: value,
                  label,
                  selected: value === params.state,
                })),
                search: t("search"),
                searchAll: linked && value?.searchAll ? t("searchAll") : null,
                notice: value?.wrongState
                  ? t("mismatch")
                  : value?.limited
                    ? t("limited", { limit: EXPLORER_SEARCH_LIMIT })
                    : null,
                loading: loading ? t(query ? "searching" : "loading") : null,
                problem: error,
                retry: error ? t("retry") : null,
                empty,
              },
              lists: { rows },
            };
          },
        };
      },
      detail: (params) => {
        const key = normalizeWorkItemKey(params.key);
        const reader = resource.open(params, {
          kind: "detail",
          methods: [WS_METHODS.workItemsGet],
          load: async ({ client, projectId }) => {
            if (!key) throw new Error(text()("invalid"));
            const detail = await client.workItems.get({ projectId, key, fullContent: true });
            checkedKey(key, params, detail);
            return detail;
          },
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem, revision, busy, can } = reader.read();
            const t = text();
            const view = value && deriveWorkItemDetail(value, t);
            const url = view && workItemWebUrl(view.url);
            const transitions =
              view && can(WS_METHODS.workItemsTransition)
                ? view.transitions.map((transition) => {
                    const label = transitionLabel(transition);
                    return {
                      id: transition.id,
                      label,
                      question: t("question", { transition: label }),
                      detail: t("moveDetail", { key: view.key }),
                      confirm: t("move"),
                    };
                  })
                : [];
            return {
              state: {
                title: key ?? t("title"),
                header: view && {
                  key: key ?? view.key,
                  title: view.title,
                  stateLabel: view.stateLabel,
                  tone: view.tone,
                  fields: view.fields,
                  labels: view.labels,
                  url,
                  open: url ? t("open") : null,
                },
                revision,
                loading: key && loading ? t("loadingDetail") : null,
                problem: key ? problem : t("invalid"),
                retry: key && problem ? t("retry") : null,
                busy: busy ? t("busy") : null,
                moveTo: transitions.length ? t("moveTo") : null,
                transitions,
                comment: view && can(WS_METHODS.workItemsAddComment) ? t("comment") : null,
                draft: t("draft"),
                send: t("send"),
                cancel: t("cancel"),
                task: can(WS_METHODS.serverCreateLocalTask) ? issueTaskLabel(params, value) : null,
              },
              lists: { rows: detailRows(view) },
            };
          },
        };
      },
    },
    commands: {
      comment: (input) =>
        resource.write<DetailParams, {}, WorkItemDetail>(
          input,
          WS_METHODS.workItemsAddComment,
          async (target, params, detail) => {
            const key = checkedKey(input.key, params, detail);
            const body = commentBodyToSend(input.body);
            if (!body) throw new CommandFailure("failed", text()("blank"));
            await target.client.workItems.addComment({ projectId: target.projectId, key, body });
            return {};
          },
          text()("commentFailed"),
          "detail",
        ),
      transition: (input) =>
        resource.write<DetailParams, {}, WorkItemDetail>(
          input,
          WS_METHODS.workItemsTransition,
          async (target, params, detail) => {
            const key = checkedKey(input.key, params, detail);
            const transition = detail.transitions.find(
              (action) => action.id === input.transitionId,
            );
            if (!transition) throw new CommandFailure("failed", text()("changed"));
            await target.client.workItems.transition({
              projectId: target.projectId,
              key,
              transitionId: transition.id,
            });
            return {};
          },
          text()("transitionFailed"),
          "detail",
        ),
      addTask: (input) =>
        resource.write<DetailParams, { taskId: string | null }, WorkItemDetail>(
          input,
          WS_METHODS.serverCreateLocalTask,
          async (target, params, detail) => {
            checkedKey(input.key, params, detail);
            return addIssueTask(core, target, detail);
          },
          text()("taskFailed"),
          "detail",
        ),
    },
  });
}
