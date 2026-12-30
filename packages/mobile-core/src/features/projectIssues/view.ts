import type { SourceControlIssueDetail, SourceControlIssueSummary } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { EXPLORER_SEARCH_LIMIT } from "@ryco/shared/sourceControlSearch";

import type { TopicValue } from "../../bridge/implement.ts";
import { relativeTime } from "../../model/relativeTime.ts";
import type { ExplorerCheckout } from "../projectExplorer/resource.ts";
import type { projectIssuesContract } from "./contract.ts";
import {
  ISSUE_LIST_LIMIT,
  assigneeOptions,
  deriveIssueDetail,
  deriveIssueDetailItems,
  deriveIssueListScreen,
  issueLabelChips,
  issueStateLabel,
  issueText,
  planIssueSearch,
} from "./model.ts";

type Topics = typeof projectIssuesContract.topics;
type ListParams = Topics["list"]["params"]["Type"];
type Detail = TopicValue<Topics["detail"]>;
const time = (ms: number | null) => (ms === null ? null : relativeTime(new Date(ms).toISOString()));

/** Host pages can overlap. Keep the latest value for each bridge row ID. */
function distinct<T extends { readonly id: string }>(rows: readonly T[]) {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

export async function loadList(
  target: ExplorerCheckout,
  params: ListParams,
  isCurrent: () => boolean,
) {
  const { cwd, client } = target;
  const { state, attempt, searchAll } = params;
  const query = params.query.trim();
  const items = await target.list(JSON.stringify([state, attempt]), () =>
    client.sourceControl.listIssues({ cwd, state, limit: ISSUE_LIST_LIMIT }),
  );
  if (!isCurrent()) return null;
  const plan = planIssueSearch({ items, query, state, settledQuery: query, searchAll });
  const supported = target.allows(WS_METHODS.sourceControlSearchIssues);
  let matches: ReadonlyArray<SourceControlIssueSummary> | null = null;
  if (plan.searchHost && supported) {
    // Failure of a wider search must not discard the local matches.
    try {
      matches = await client.sourceControl.searchIssues({
        cwd,
        state,
        query,
        limit: EXPLORER_SEARCH_LIMIT,
      });
    } catch {
      matches = null;
    }
  }
  return { items, plan, supported, matches };
}

export function listView(value: Awaited<ReturnType<typeof loadList>>, params: ListParams) {
  const t = issueText();
  if (!value) return { rows: [], searchAll: null, notice: null, empty: null };
  const { items, plan, supported, matches } = value;
  const screen = deriveIssueListScreen(
    {
      list: { data: items, isLoading: false, error: null },
      search: { data: matches, isLoading: false, error: null },
      query: params.query,
      state: params.state,
      plan,
    },
    t,
  );
  const rows = screen.rows.map((row) => {
    const number = String(row.number);
    const stateLabel = issueStateLabel(row.state, t);
    return {
      id: row.key,
      number,
      title: row.title,
      author: row.author,
      state: row.state,
      stateLabel,
      updated: time(row.updatedAtMs),
      labels: row.labels,
      moreLabels: row.moreLabels,
      comments: row.comments,
      accessibilityLabel: t("row", { number, title: row.title, state: stateLabel }),
    };
  });
  const wrongState = params.state !== "all" && matches?.some((row) => row.state !== params.state);
  const failed = plan.searchHost && matches === null;
  const notice = failed
    ? t(supported ? "searchFailed" : "searchUnsupported")
    : wrongState
      ? t("otherStates")
      : matches && matches.length >= EXPLORER_SEARCH_LIMIT
        ? t("limited", { limit: String(EXPLORER_SEARCH_LIMIT) })
        : null;
  return {
    rows: distinct(rows),
    notice,
    searchAll: plan.canSearchAll && supported ? t("searchAll") : null,
    empty:
      !failed && screen.status === "empty"
        ? { title: screen.emptyTitle, detail: screen.emptyDetail }
        : null,
  };
}

export function detailView(detail: SourceControlIssueDetail | null): {
  header: Detail["state"]["header"];
  rows: Detail["lists"]["rows"];
} {
  if (!detail) return { header: null, rows: [] };
  const t = issueText();
  const view = deriveIssueDetail(detail, t);
  const h = view.header;
  const url = /^https?:\/\//iu.test(h.url) ? h.url : null;
  const linkedPullRequests = h.linkedPullRequests
    .filter((number) => Number.isSafeInteger(number) && number > 0)
    .map(String);
  const header = {
    number: String(h.number),
    title: h.title,
    author: h.author,
    updated: time(h.updatedAtMs),
    labels: h.labels,
    state: h.state,
    stateLabel: h.stateLabel,
    url,
    open: url ? t("openOn", { host: h.hostName }) : null,
    linked: linkedPullRequests.length ? t("linked") : null,
    linkedPullRequests,
    assigned: h.assignees.length
      ? t("assigned", { people: h.assignees.map((login) => `@${login}`).join(", ") })
      : null,
  };
  const seen = new Set<string>();
  const rows: Detail["lists"]["rows"] = deriveIssueDetailItems(view, t).map((item) => {
    // A host comment ID can coincide with a generated fallback for another comment.
    let id = item.key;
    let index = 1;
    while (seen.has(id)) id = item.key + "-" + index++;
    seen.add(id);
    const { kind } = item;
    switch (kind) {
      case "section":
        return { id, content: { kind, title: item.title, detail: item.detail } };
      case "comment":
        return {
          id,
          content: {
            kind,
            author: item.row.author,
            body: item.row.body,
            time: time(item.row.atMs),
          },
        };
      case "body":
        return { id, content: { kind, body: item.body } };
      case "note":
        return { id, content: { kind, text: item.text } };
    }
  });
  return { header, rows };
}

/** Labels and assignees are independent. A missing picker never blocks basic creation. */
export async function issueChoices({ client, cwd, allows }: ExplorerCheckout) {
  const [labels, assignees] = await Promise.allSettled([
    allows(WS_METHODS.sourceControlListIssueLabels)
      ? client.sourceControl.listIssueLabels({ cwd })
      : [],
    allows(WS_METHODS.sourceControlListIssueAssignees)
      ? client.sourceControl.listIssueAssignees({ cwd })
      : [],
  ]);
  return {
    partial: labels.status === "rejected" || assignees.status === "rejected",
    labels: distinct(
      issueLabelChips(labels.status === "fulfilled" ? labels.value : []).map((chip) => ({
        name: chip.name,
        colors: chip.colors,
        id: chip.name,
      })),
    ),
    assignees: distinct(
      assigneeOptions(assignees.status === "fulfilled" ? assignees.value : []).map(
        ({ login, label }) => ({ id: login, label }),
      ),
    ),
  };
}
