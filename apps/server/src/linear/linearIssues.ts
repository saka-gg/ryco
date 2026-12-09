/**
 * Linear's GraphQL documents and the pure mapping from its issues to the
 * tracker model the Issues page reads. The network side lives in
 * `LinearService`; everything here is testable with fixtures.
 */
import {
  ISSUE_DETAIL_BODY_MAX_BYTES,
  ISSUE_DETAIL_COMMENT_BODY_MAX_BYTES,
  ISSUE_DETAIL_MAX_COMMENTS,
  ISSUE_LIST_MAX_LIMIT,
  type IssueDetail,
  type IssueSummary,
  type WorkItemState,
  type WorkItemStateFilter,
} from "@ryco/contracts";
import { truncateUtf8 } from "@ryco/shared/utf8Truncate";
import { DateTime, Option, Schema } from "effect";

export const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";

const ISSUE_FIELDS = `
  id
  identifier
  title
  url
  priority
  priorityLabel
  createdAt
  updatedAt
  state { name type }
  team { key }
  assignee { name displayName }
  creator { name displayName }
  labels(first: 20) { nodes { name color } }
`;

export const LINEAR_VIEWER_QUERY = `query RycoLinearViewer {
  viewer { name displayName }
  organization { name }
  teams(first: 100) { nodes { id key name } }
}`;

export const LINEAR_ISSUES_QUERY = `query RycoLinearIssues($first: Int!, $filter: IssueFilter) {
  issues(first: $first, filter: $filter, orderBy: updatedAt) {
    nodes {${ISSUE_FIELDS}}
  }
}`;

export const LINEAR_ISSUE_QUERY = `query RycoLinearIssue($id: String!) {
  issue(id: $id) {${ISSUE_FIELDS}
    description
    comments(first: ${ISSUE_DETAIL_MAX_COMMENTS}) {
      nodes { id body createdAt updatedAt user { name displayName } }
    }
  }
}`;

export const LINEAR_COMMENT_CREATE_MUTATION = `mutation RycoLinearCommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success }
}`;

const LinearUser = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
});

export const LinearIssueNode = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  priority: Schema.optional(Schema.NullOr(Schema.Number)),
  priorityLabel: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.optional(Schema.NullOr(Schema.String)),
        type: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  team: Schema.optional(Schema.NullOr(Schema.Struct({ key: Schema.String }))),
  assignee: Schema.optional(Schema.NullOr(LinearUser)),
  creator: Schema.optional(Schema.NullOr(LinearUser)),
  labels: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            color: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        ),
      }),
    ),
  ),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  comments: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            body: Schema.String,
            createdAt: Schema.String,
            updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
            user: Schema.optional(Schema.NullOr(LinearUser)),
          }),
        ),
      }),
    ),
  ),
});
export type LinearIssueNode = typeof LinearIssueNode.Type;

const LinearGraphQLError = Schema.Struct({
  message: Schema.String,
  extensions: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        code: Schema.optional(Schema.NullOr(Schema.String)),
        userPresentableMessage: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

/** Every Linear response: `data` on success, `errors` on failure (on 200 or 400). */
export const linearResponse = <S extends Schema.Top>(data: S) =>
  Schema.Struct({
    data: Schema.optional(Schema.NullOr(data)),
    errors: Schema.optional(Schema.Array(LinearGraphQLError)),
  });

export const LinearViewerData = Schema.Struct({
  viewer: LinearUser,
  organization: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
  teams: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String }),
    ),
  }),
});
export type LinearViewerData = typeof LinearViewerData.Type;

export const LinearIssuesData = Schema.Struct({
  issues: Schema.Struct({ nodes: Schema.Array(LinearIssueNode) }),
});

export const LinearIssueData = Schema.Struct({ issue: Schema.NullOr(LinearIssueNode) });

export const LinearCommentCreateData = Schema.Struct({
  commentCreate: Schema.Struct({ success: Schema.Boolean }),
});

/** Linear's own words for an error, preferring the message it writes for people. */
export function linearErrorDetail(
  errors: ReadonlyArray<typeof LinearGraphQLError.Type> | undefined,
): string | null {
  const first = errors?.[0];
  if (!first) return null;
  const code = first.extensions?.code ?? null;
  if (code === "AUTHENTICATION_ERROR") return "Linear rejected the API key.";
  if (code === "RATELIMITED") return "Linear's rate limit was reached. Try again in a minute.";
  return first.extensions?.userPresentableMessage?.trim() || first.message;
}

/**
 * Personal API keys (`lin_api_…`) go in the header as they are; OAuth access
 * tokens take the `Bearer` scheme.
 */
export function linearAuthorizationHeader(apiKey: string): string {
  return apiKey.startsWith("lin_api_") ? apiKey : `Bearer ${apiKey}`;
}

/** Linear's workflow state types onto the shared states. */
export function linearState(type: string | null | undefined): WorkItemState {
  switch (type) {
    case "triage":
    case "backlog":
    case "unstarted":
      return "open";
    case "started":
      return "in_progress";
    case "completed":
      return "done";
    case "canceled":
      return "closed";
    default:
      return "unknown";
  }
}

function stateTypeFilter(state: WorkItemStateFilter): Record<string, unknown> | null {
  switch (state) {
    case "open":
      return { type: { nin: ["completed", "canceled"] } };
    case "in_progress":
      return { type: { in: ["started"] } };
    case "done":
      return { type: { in: ["completed"] } };
    case "closed":
      return { type: { in: ["completed", "canceled"] } };
    case "all":
      return null;
  }
}

const IDENTIFIER_PATTERN = /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/;

/** `ENG-12` as a team key and number, or null. */
export function parseLinearIdentifier(
  value: string,
): { readonly teamKey: string; readonly number: number } | null {
  const match = IDENTIFIER_PATTERN.exec(value.trim());
  if (!match) return null;
  const number = Number(match[2]);
  return Number.isSafeInteger(number) && number > 0
    ? { teamKey: match[1]!.toUpperCase(), number }
    : null;
}

/** The `IssueFilter` for a list read: a state, and a text search over title, description and key. */
export function buildLinearIssueFilter(input: {
  readonly state: WorkItemStateFilter;
  readonly query?: string | undefined;
  readonly teamKeys?: ReadonlyArray<string> | undefined;
}): Record<string, unknown> | null {
  const clauses: Array<Record<string, unknown>> = [];
  const state = stateTypeFilter(input.state);
  if (state) clauses.push({ state });
  if (input.teamKeys && input.teamKeys.length > 0) {
    clauses.push({ team: { key: { in: [...input.teamKeys] } } });
  }
  const query = input.query?.trim();
  if (query) {
    const text: Array<Record<string, unknown>> = [
      { title: { containsIgnoreCase: query } },
      { description: { containsIgnoreCase: query } },
    ];
    const identifier = parseLinearIdentifier(query);
    if (identifier) {
      text.push({
        and: [{ team: { key: { eq: identifier.teamKey } } }, { number: { eq: identifier.number } }],
      });
    }
    clauses.push({ or: text });
  }
  if (clauses.length === 0) return null;
  return clauses.length === 1 ? clauses[0]! : { and: clauses };
}

export function sanitizeLinearLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(ISSUE_LIST_MAX_LIMIT, Math.trunc(limit)));
}

function personName(user: typeof LinearUser.Type | null | undefined): string | null {
  const name = user?.displayName?.trim() || user?.name?.trim();
  return name ? name : null;
}

function optionDate(value: string | null | undefined): Option.Option<DateTime.Utc> {
  if (!value) return Option.none();
  return DateTime.make(value).pipe(Option.map(DateTime.toUtc));
}

function nonBlank(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function mapLinearIssueSummary(node: LinearIssueNode): IssueSummary | null {
  const identifier = nonBlank(node.identifier);
  const title = nonBlank(node.title);
  if (!identifier || !title) return null;
  const stateName = nonBlank(node.state?.name);
  const scope = nonBlank(node.team?.key);
  const author = personName(node.creator);
  const assignee = personName(node.assignee);
  // Linear's priority 0 is "No priority": not worth a badge.
  const priority = node.priority ? nonBlank(node.priorityLabel) : undefined;
  return {
    tracker: "linear",
    key: identifier,
    displayKey: identifier,
    title,
    url: node.url,
    state: linearState(node.state?.type),
    ...(stateName ? { stateName } : {}),
    ...(scope ? { scope } : {}),
    ...(author ? { author } : {}),
    assignees: assignee ? [assignee] : [],
    labels: (node.labels?.nodes ?? []).flatMap((label) => {
      const name = nonBlank(label.name);
      if (!name) return [];
      const color = nonBlank(label.color)?.replace(/^#/, "");
      return [{ name, ...(color ? { color } : {}) }];
    }),
    ...(priority ? { priority } : {}),
    createdAt: optionDate(node.createdAt),
    updatedAt: optionDate(node.updatedAt),
  };
}

export function mapLinearIssueDetail(node: LinearIssueNode): IssueDetail | null {
  const summary = mapLinearIssueSummary(node);
  if (!summary) return null;
  const body = truncateUtf8(node.description ?? "", ISSUE_DETAIL_BODY_MAX_BYTES);
  let truncated = body.truncated;
  const comments = (node.comments?.nodes ?? [])
    .flatMap((comment) => {
      const createdAt = optionDate(comment.createdAt);
      if (Option.isNone(createdAt)) return [];
      const text = truncateUtf8(comment.body, ISSUE_DETAIL_COMMENT_BODY_MAX_BYTES);
      if (text.truncated) truncated = true;
      const updatedAt = optionDate(comment.updatedAt);
      return [
        {
          id: comment.id,
          author: personName(comment.user) ?? "Linear",
          body: text.value,
          createdAt: createdAt.value,
          ...(Option.isSome(updatedAt) ? { updatedAt: updatedAt.value } : {}),
        },
      ];
    })
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
    );
  return {
    ...summary,
    commentsCount: node.comments?.nodes.length ?? 0,
    body: body.value,
    comments,
    truncated,
  };
}
