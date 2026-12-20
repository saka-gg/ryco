import { parseGitHubProjectView } from "@ryco/shared/gitHubProjectView";
import { tmpdir } from "node:os";
import { Clock, Effect, Redacted, Schema } from "effect";
import {
  type GitHubProjectBoardCard,
  type GitHubProjectBoardInput,
  type GitHubProjectBoardSnapshot,
  SourceControlProviderError,
  type SourceControlProviderErrorReason,
} from "@ryco/contracts";
import type { VcsProcessShape } from "../vcs/VcsProcess.ts";

// Each request goes through gh on the selected node. Do not retain tokens or private snapshots.
// Variables (including the saved filter) go on stdin, not in command lines or logs.
const fail = (detail: string, reason: SourceControlProviderErrorReason = "failed") =>
  new SourceControlProviderError({
    provider: "github",
    operation: "getGitHubProjectBoard",
    detail,
    reason,
  });

const nameNode = Schema.Struct({ name: Schema.String });
const nullable = Schema.NullOr;
const nodes = <S extends Schema.Top>(schema: S) =>
  Schema.Struct({ nodes: Schema.Array(nullable(schema)) });
const field = Schema.Struct({
  name: Schema.optional(Schema.String),
  dataType: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(nameNode)),
});
const viewer = Schema.Struct({ id: Schema.String, login: Schema.String });
const pageInfo = Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: nullable(Schema.String) });
const stamp = {
  id: Schema.String,
  filter: nullable(Schema.String),
  updatedAt: Schema.String,
};
const metadataSchema = Schema.Struct({
  data: Schema.Struct({
    viewer,
    owner: nullable(
      Schema.Struct({
        projectV2: nullable(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            fields: Schema.Struct({ ...nodes(field).fields, pageInfo }),
            view: nullable(
              Schema.Struct({
                ...stamp,
                name: Schema.String,
                layout: Schema.String,
                verticalGroupByFields: nullable(nodes(field)),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
});
const issueContent = Schema.Struct({
  __typename: Schema.Literals(["Issue", "PullRequest"]),
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  number: Schema.Int,
  title: Schema.String,
  labels: nullable(nodes(nameNode)),
  assignees: nodes(Schema.Struct({ login: Schema.String })),
  linked: Schema.optional(
    nullable(
      nodes(
        Schema.Struct({
          number: Schema.Int,
          repository: Schema.Struct({ nameWithOwner: Schema.String }),
        }),
      ),
    ),
  ),
});
const content = nullable(
  Schema.Union([issueContent, Schema.Struct({ __typename: Schema.Literal("DraftIssue") })]),
);
const item = Schema.Struct({
  id: Schema.String,
  isArchived: Schema.Boolean,
  content,
  status: nullable(Schema.Struct({ name: Schema.optional(nullable(Schema.String)) })),
  priority: nullable(Schema.Struct({ name: Schema.optional(nullable(Schema.String)) })),
  due: nullable(Schema.Struct({ date: Schema.optional(nullable(Schema.String)) })),
});
const pageSchema = Schema.Struct({
  data: Schema.Struct({
    viewer,
    node: nullable(
      Schema.Struct({
        id: Schema.String,
        view: nullable(Schema.Struct(stamp)),
        items: Schema.Struct({ ...nodes(item).fields, pageInfo }),
      }),
    ),
  }),
});
const fieldFragment =
  "... on ProjectV2Field { name dataType } ... on ProjectV2SingleSelectField { name dataType options { name } }";
const contentFragment = `repository { nameWithOwner } number title labels(first:25) { nodes { name } } assignees(first:25) { nodes { login } }`;
const pageQuery = `query RycoBoardItems($id:ID!, $view:Int!, $filter:String!, $cursor:String, $status:String!, $priority:String!, $date:String!) {
  viewer { id login }
  node(id:$id) { ... on ProjectV2 {
    id view(number:$view) { id filter updatedAt }
    items(first:40, after:$cursor, query:$filter, archivedStates:[NOT_ARCHIVED], orderBy:{field:POSITION,direction:ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { id isArchived
        status: fieldValueByName(name:$status) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        priority: fieldValueByName(name:$priority) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        due: fieldValueByName(name:$date) { ... on ProjectV2ItemFieldDateValue { date } }
        content { __typename
          ... on PullRequest { ${contentFragment} }
          ... on Issue { ${contentFragment} linked: closedByPullRequestsReferences(first:25,includeClosedPrs:true) {
            nodes { number repository { nameWithOwner } }
          } }
        }
      }
    }
  } }
}`;

const repoName = /^[a-z\d][a-z\d-]*\/[\w.-]+$/iu;
function cardFrom(node: typeof item.Type): GitHubProjectBoardCard | null {
  const c = node.content;
  if (
    node.isArchived ||
    !c ||
    c.__typename === "DraftIssue" ||
    !repoName.test(c.repository.nameWithOwner) ||
    c.number <= 0
  )
    return null;
  const repository = c.repository.nameWithOwner;
  const kind = c.__typename === "Issue" ? "issue" : "pr";
  return {
    id: node.id,
    kind,
    repository,
    number: c.number,
    title: c.title,
    url: `https://github.com/${repository}/${kind === "issue" ? "issues" : "pull"}/${c.number}`,
    status: node.status?.name ?? null,
    priority: node.priority?.name ?? null,
    dueDate: node.due?.date ?? null,
    labels: c.labels?.nodes.flatMap((v) => (v ? [v.name] : [])) ?? [],
    assignees: c.assignees.nodes.flatMap((v) => (v ? [v.login] : [])),
    linkedPullRequests:
      c.linked?.nodes.flatMap((pr) =>
        pr && pr.number > 0 && repoName.test(pr.repository.nameWithOwner)
          ? [
              {
                number: pr.number,
                url: `https://github.com/${pr.repository.nameWithOwner}/pull/${pr.number}`,
              },
            ]
          : [],
      ) ?? [],
  };
}

function classifyFailure(text: string): SourceControlProviderError {
  if (/rate.?limit|quota|secondary limit/iu.test(text))
    return fail("GitHub rate limit reached. Retry after the limit resets.", "rate-limited");
  if (/authenticate|gh auth login|bad credentials|HTTP 401/iu.test(text))
    return fail("Sign in to GitHub CLI on this node and refresh.", "unauthenticated");
  if (/forbidden|scope|permission|HTTP 40[34]|not resolve/iu.test(text))
    return fail(
      "GitHub denied access or could not find this view. Verify the URL, active gh account, read:project and private repository access on this node.",
      "not-found",
    );
  if (/connect|network|timed? out|dial tcp/iu.test(text))
    return fail(
      "Cannot reach GitHub. Reconnect and refresh; private cards are not available offline.",
    );
  return fail(
    "GitHub could not read this Projects v2 view. Check this node’s connection, CLI account and project read permission.",
  );
}

export function readGitHubProjectBoard(
  process: Pick<VcsProcessShape, "run"> | undefined,
  input: GitHubProjectBoardInput,
) {
  return Effect.gen(function* () {
    const target = parseGitHubProjectView(input.viewUrl);
    if (!target || (input.dateField?.length ?? 0) > 256 || (input.priorityField?.length ?? 0) > 256)
      return yield* fail(
        "Use a GitHub.com organization or user Projects v2 saved view URL ending in /projects/<number>/views/<number>.",
      );
    if (!process) return yield* fail("GitHub CLI is not available on this node.", "missing-tool");
    // gh is the credential owner. Hold one token only for this read, use it for every
    // page (also behind corporate proxies), then verify the node still selects it.
    // In particular, two credentials can have the same login but different private repo scopes.
    const activeCredential = () =>
      process
        .run({
          operation: "GitHubProjectBoard.credential",
          command: "gh",
          args: ["auth", "token", "--hostname", "github.com"],
          cwd: tmpdir(),
          env: { GH_PROMPT_DISABLED: "1", GH_DEBUG: "", DEBUG: "", NO_COLOR: "1" },
          allowNonZeroExit: true,
          timeoutMs: 8_000,
          maxOutputBytes: 16_384,
        })
        .pipe(
          Effect.mapError(() => fail("GitHub CLI is not available on this node.", "missing-tool")),
          Effect.flatMap((out) => {
            const token = out.stdout.trim();
            return out.exitCode === 0 && /^[\x21-\x7e]+$/u.test(token)
              ? Effect.succeed(Redacted.make(token))
              : Effect.fail(
                  fail("Sign in to GitHub CLI on this node and refresh.", "unauthenticated"),
                );
          }),
        );
    const credential = yield* activeCredential();
    const read = <S extends Schema.Decoder<unknown>>(
      query: string,
      variables: Record<string, string | number | null>,
      schema: S,
    ) =>
      Effect.gen(function* () {
        const out = yield* process
          .run({
            operation: "GitHubProjectBoard.read",
            command: "gh",
            args: ["api", "--hostname", "github.com", "graphql", "--input", "-"],
            cwd: tmpdir(),
            stdin: JSON.stringify({ query, variables }),
            env: {
              GH_TOKEN: Redacted.value(credential),
              GH_PROMPT_DISABLED: "1",
              GH_DEBUG: "",
              DEBUG: "",
              NO_COLOR: "1",
            },
            allowNonZeroExit: true,
            timeoutMs: 25_000,
            maxOutputBytes: 2 * 1024 * 1024,
          })
          .pipe(
            Effect.mapError(() =>
              fail(
                "GitHub CLI could not finish the board read. Check gh installation and network on this node.",
              ),
            ),
          );
        if (out.exitCode !== 0) return yield* classifyFailure(out.stderr);
        const envelope = yield* Effect.try({
          try: (): unknown => JSON.parse(out.stdout),
          catch: () => fail("GitHub returned an unreadable board response."),
        });
        if (
          envelope &&
          typeof envelope === "object" &&
          "errors" in envelope &&
          Array.isArray(envelope.errors) &&
          envelope.errors.length
        )
          return yield* classifyFailure(JSON.stringify(envelope.errors));
        return yield* Schema.decodeUnknownEffect(schema)(envelope).pipe(
          Effect.mapError(() => fail("GitHub returned an incomplete board response.")),
        );
      });

    const metadata = yield* read(
      `query RycoBoardView($owner:String!,$project:Int!,$view:Int!) {
      viewer { id login } owner: ${target.ownerType}(login:$owner) { projectV2(number:$project) {
        id title fields(first:100) { nodes { ${fieldFragment} } pageInfo { hasNextPage endCursor } }
        view(number:$view) { id name filter updatedAt layout verticalGroupByFields(first:2) { nodes { ${fieldFragment} } } }
      } }
    }`,
      { owner: target.owner, project: target.project, view: target.view },
      metadataSchema,
    );
    const project = metadata.data.owner?.projectV2;
    const view = project?.view;
    if (!project || !view)
      return yield* fail("Project or saved view not found for this GitHub account.", "not-found");
    if (project.fields.pageInfo.hasNextPage)
      return yield* fail("This project exceeds the 100-field safety limit; open it in GitHub.");
    const fields = project.fields.nodes.flatMap((f) => (f?.name ? [f] : []));
    const selects = fields.filter((f) => f.options !== undefined);
    const dates = fields.filter((f) => f.dataType === "DATE");
    const byName = (list: typeof fields, name: string) =>
      list.find((f) => f.name?.toLowerCase() === name.toLowerCase());
    const status =
      view.verticalGroupByFields?.nodes.find((f) => f?.options !== undefined) ??
      byName(selects, "Status");
    const priority = byName(selects, input.priorityField ?? "Priority");
    const due = byName(dates, input.dateField ?? "Due Date");
    const notices = [
      "Saved view filter applied. Cards use GitHub project position within columns; saved sorts, hidden columns and swimlanes may differ. Draft and inaccessible cards are omitted.",
      "Each card shows up to 25 labels, assignees and linked pull requests.",
    ];
    if (view.layout !== "BOARD_LAYOUT")
      notices.push("The selected view is not a board. Ryco shows its items as a board.");
    if (!view.verticalGroupByFields?.nodes.some((f) => f?.options !== undefined))
      notices.push(
        "No supported single-select column field in the view. Ryco uses Status where available.",
      );
    if (!priority)
      notices.push("No matching priority field. Select a single-select field if available.");
    if (!due) notices.push("No matching due-date field. Select a date field if available.");
    const cards: GitHubProjectBoardCard[] = [];
    let cardBytes = 0;
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      // Re-read the same viewer and saved-view stamp with every page. Never return a mixed
      // account or partially loaded snapshot after auth, filter, schema or pagination failure.
      const page: typeof pageSchema.Type = yield* read(
        pageQuery,
        {
          id: project.id,
          view: target.view,
          filter: view.filter ?? "",
          cursor,
          status: status?.name ?? "Status",
          priority: priority?.name ?? "Priority",
          date: due?.name ?? "Due Date",
        },
        pageSchema,
      );
      const data = page.data.node;
      if (
        !data ||
        data.id !== project.id ||
        data.view?.id !== view.id ||
        data.view.updatedAt !== view.updatedAt ||
        data.view.filter !== view.filter ||
        page.data.viewer.id !== metadata.data.viewer.id
      ) {
        return yield* fail("The active GitHub account or saved view changed. Refresh to reload.");
      }
      for (const row of data.items.nodes) {
        if (!row || seen.has(row.id)) continue;
        seen.add(row.id);
        const card = cardFrom(row);
        if (card) {
          const selected = {
            ...card,
            priority: priority ? card.priority : null,
            dueDate: due ? card.dueDate : null,
          };
          cardBytes += Buffer.byteLength(JSON.stringify(selected), "utf8") + 1;
          if (cardBytes > 3 * 1024 * 1024)
            return yield* fail(
              "This board is too large to send safely. Narrow the saved view or open it in GitHub.",
            );
          cards.push(selected);
        }
      }
      if (!data.items.pageInfo.hasNextPage) break;
      cursor = data.items.pageInfo.endCursor;
      if (!cursor || cursors.has(cursor) || cursors.size >= 24)
        return yield* fail(
          "Board pagination exceeded the 1,000-item safety limit or stopped advancing; open the view in GitHub.",
        );
      cursors.add(cursor);
    } while (cursor);
    if (Redacted.value(yield* activeCredential()) !== Redacted.value(credential)) {
      return yield* fail("The active GitHub credential changed. Refresh to reload.");
    }
    const snapshot = {
      title: project.title,
      viewTitle: view.name,
      url: target.url,
      viewer: metadata.data.viewer.login,
      syncedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      columns: status?.options?.map((o) => o.name) ?? [],
      priorities: priority?.options?.map((o) => o.name) ?? [],
      singleSelectFields: selects.flatMap((f) => (f.name ? [f.name] : [])),
      dateFields: dates.flatMap((f) => (f.name ? [f.name] : [])),
      notices,
      cards,
    } satisfies GitHubProjectBoardSnapshot;
    if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 3 * 1024 * 1024)
      return yield* fail(
        "This board is too large to send safely. Narrow the saved view or open it in GitHub.",
      );
    return snapshot;
  }).pipe(
    Effect.timeoutOrElse({
      duration: "90 seconds",
      orElse: () =>
        Effect.fail(
          fail("GitHub took too long to read this board. Retry or narrow the saved view."),
        ),
    }),
  );
}
