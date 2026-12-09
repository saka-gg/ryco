/**
 * The node's Linear connection: one personal API key, kept in the server
 * secret store (never in settings, thread state or logs), and the GraphQL
 * reads and writes the issue tracker makes with it.
 */
import {
  IssueTrackerError,
  LinearConnectionError,
  type IssueDetail,
  type IssueSummary,
  type LinearConnectionSummary,
  type LinearSaveApiKeyInput,
  type WorkItemStateFilter,
} from "@ryco/contracts";
import { Context, Effect, Layer, Option, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import {
  buildLinearIssueFilter,
  LINEAR_COMMENT_CREATE_MUTATION,
  LINEAR_GRAPHQL_URL,
  LINEAR_ISSUE_QUERY,
  LINEAR_ISSUES_QUERY,
  LINEAR_VIEWER_QUERY,
  LinearCommentCreateData,
  LinearIssueData,
  LinearIssuesData,
  LinearViewerData,
  linearAuthorizationHeader,
  linearErrorDetail,
  linearResponse,
  mapLinearIssueDetail,
  mapLinearIssueSummary,
  sanitizeLinearLimit,
  type LinearViewerData as LinearViewer,
} from "./linearIssues.ts";

/** Where the key lives in the server secret store. */
export const LINEAR_API_KEY_SECRET_NAME = "linear/api-key";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const DISCONNECTED: LinearConnectionSummary = {
  connected: false,
  accountName: null,
  organizationName: null,
  teams: [],
  error: null,
};

/** A failed Linear call: what went wrong, in words for the person reading it. */
class LinearRequestFailure extends Schema.TaggedError<LinearRequestFailure>()(
  "LinearRequestFailure",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface LinearServiceShape {
  /** The connection as clients see it; reads Linear when a key is stored. */
  readonly getConnection: Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  /** Checks the key against Linear, then stores it. A rejected key is never stored. */
  readonly saveApiKey: (
    input: LinearSaveApiKeyInput,
  ) => Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  readonly removeApiKey: Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  /** Whether a key is stored, without reading Linear. */
  readonly isConfigured: Effect.Effect<boolean>;
  /** The workspace name from the last successful read, for labels. */
  readonly workspaceLabel: Effect.Effect<string | null>;
  readonly listIssues: (input: {
    readonly state: WorkItemStateFilter;
    readonly query?: string | undefined;
    readonly limit?: number | undefined;
    readonly teamKeys?: ReadonlyArray<string> | undefined;
  }) => Effect.Effect<ReadonlyArray<IssueSummary>, IssueTrackerError>;
  readonly getIssue: (key: string) => Effect.Effect<IssueDetail, IssueTrackerError>;
  readonly addComment: (input: {
    readonly key: string;
    readonly body: string;
  }) => Effect.Effect<IssueDetail, IssueTrackerError>;
}

export class LinearService extends Context.Service<LinearService, LinearServiceShape>()(
  "ryco/linear/LinearService",
) {}

function trackerError(operation: string, detail: string, cause?: unknown): IssueTrackerError {
  return new IssueTrackerError({
    tracker: "linear",
    operation,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function connectionError(operation: string, detail: string, cause?: unknown) {
  return new LinearConnectionError({
    operation,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function summarize(viewer: LinearViewer): LinearConnectionSummary {
  const accountName = viewer.viewer.displayName?.trim() || viewer.viewer.name?.trim() || null;
  return {
    connected: true,
    accountName,
    organizationName: viewer.organization?.name.trim() || null,
    teams: viewer.teams.nodes.flatMap((team) => {
      const id = team.id.trim();
      const key = team.key.trim();
      const name = team.name.trim();
      return id && key && name ? [{ id, key, name }] : [];
    }),
    error: null,
  };
}

export const make = Effect.fn("makeLinearService")(function* () {
  const secretStore = yield* ServerSecretStore;
  const httpClient = yield* HttpClient.HttpClient;
  const workspaceName = yield* Ref.make<string | null>(null);

  const graphql = <S extends Schema.Top>(
    apiKey: string,
    data: S,
    query: string,
    variables: Record<string, unknown>,
  ): Effect.Effect<S["Type"], LinearRequestFailure, S["DecodingServices"]> => {
    const schema = linearResponse(data);
    return httpClient
      .execute(
        HttpClientRequest.post(LINEAR_GRAPHQL_URL).pipe(
          HttpClientRequest.bodyJsonUnsafe({ query, variables }),
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("Authorization", linearAuthorizationHeader(apiKey)),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) => new LinearRequestFailure({ detail: "Linear could not be reached.", cause }),
        ),
        Effect.flatMap((response) => {
          // Linear reports GraphQL errors on 200 and 400 alike; anything else is transport.
          if (response.status === 401 || response.status === 403) {
            return Effect.fail(
              new LinearRequestFailure({ detail: "Linear rejected the API key." }),
            );
          }
          if (response.status === 429) {
            return Effect.fail(
              new LinearRequestFailure({
                detail: "Linear's rate limit was reached. Try again in a minute.",
              }),
            );
          }
          if (response.status !== 200 && response.status !== 400) {
            return Effect.fail(
              new LinearRequestFailure({ detail: `Linear returned HTTP ${response.status}.` }),
            );
          }
          return HttpClientResponse.schemaBodyJson(schema)(response).pipe(
            Effect.mapError(
              (cause) =>
                new LinearRequestFailure({
                  detail: "Linear returned an unexpected response.",
                  cause,
                }),
            ),
          );
        }),
        Effect.flatMap((body) => {
          const detail = linearErrorDetail(body.errors);
          if (detail !== null) return Effect.fail(new LinearRequestFailure({ detail }));
          if (body.data === undefined || body.data === null) {
            return Effect.fail(new LinearRequestFailure({ detail: "Linear returned no data." }));
          }
          return Effect.succeed(body.data as S["Type"]);
        }),
      );
  };

  // Read on every use: the key can be saved or removed while the node runs.
  const readStoredKey = Effect.suspend(() => secretStore.get(LINEAR_API_KEY_SECRET_NAME)).pipe(
    Effect.map((bytes) => {
      const key = bytes ? textDecoder.decode(bytes).trim() : "";
      return key.length > 0 ? key : null;
    }),
  );

  const requireKey = (operation: string) =>
    readStoredKey.pipe(
      Effect.mapError((cause) =>
        trackerError(operation, "The saved Linear API key could not be read.", cause),
      ),
      Effect.flatMap((key) =>
        key === null
          ? Effect.fail(
              trackerError(operation, "Linear is not connected. Add an API key in Settings."),
            )
          : Effect.succeed(key),
      ),
    );

  const readViewer = (apiKey: string) =>
    graphql(apiKey, LinearViewerData, LINEAR_VIEWER_QUERY, {}).pipe(
      Effect.tap((viewer) => Ref.set(workspaceName, viewer.organization?.name.trim() || null)),
    );

  const getConnection: LinearServiceShape["getConnection"] = readStoredKey.pipe(
    Effect.mapError((cause) =>
      connectionError("linear.getConnection", "The saved Linear API key could not be read.", cause),
    ),
    Effect.flatMap((key) =>
      key === null
        ? Effect.succeed(DISCONNECTED)
        : readViewer(key).pipe(
            Effect.map(summarize),
            // A stored key that stopped working still shows, with the reason, so it can be replaced.
            Effect.catchTag("LinearRequestFailure", (failure) =>
              Effect.succeed<LinearConnectionSummary>({
                ...DISCONNECTED,
                error: failure.detail,
              }),
            ),
          ),
    ),
    Effect.withSpan("LinearService.getConnection"),
  );

  const saveApiKey: LinearServiceShape["saveApiKey"] = (input) =>
    readViewer(input.apiKey.trim()).pipe(
      Effect.mapError((failure) =>
        connectionError("linear.saveApiKey", failure.detail, failure.cause),
      ),
      Effect.tap(() =>
        secretStore
          .set(LINEAR_API_KEY_SECRET_NAME, textEncoder.encode(input.apiKey.trim()))
          .pipe(
            Effect.mapError((cause) =>
              connectionError("linear.saveApiKey", "The Linear API key could not be saved.", cause),
            ),
          ),
      ),
      Effect.map(summarize),
      Effect.withSpan("LinearService.saveApiKey"),
    );

  const removeApiKey: LinearServiceShape["removeApiKey"] = Effect.suspend(() =>
    secretStore.remove(LINEAR_API_KEY_SECRET_NAME),
  ).pipe(
    Effect.mapError((cause) =>
      connectionError("linear.removeApiKey", "The Linear API key could not be removed.", cause),
    ),
    Effect.tap(() => Ref.set(workspaceName, null)),
    Effect.as(DISCONNECTED),
    Effect.withSpan("LinearService.removeApiKey"),
  );

  const isConfigured: LinearServiceShape["isConfigured"] = readStoredKey.pipe(
    Effect.map((key) => key !== null),
    Effect.orElseSucceed(() => false),
  );

  const listIssues: LinearServiceShape["listIssues"] = (input) =>
    Effect.gen(function* () {
      const apiKey = yield* requireKey("linear.listIssues");
      const filter = buildLinearIssueFilter(input);
      const data = yield* graphql(apiKey, LinearIssuesData, LINEAR_ISSUES_QUERY, {
        first: sanitizeLinearLimit(input.limit),
        ...(filter ? { filter } : {}),
      }).pipe(
        Effect.mapError((failure) =>
          trackerError("linear.listIssues", failure.detail, failure.cause),
        ),
      );
      return data.issues.nodes.flatMap((node) => {
        const summary = mapLinearIssueSummary(node);
        return summary ? [summary] : [];
      });
    }).pipe(Effect.withSpan("LinearService.listIssues"));

  const getIssueNode = (operation: string, apiKey: string, key: string) =>
    graphql(apiKey, LinearIssueData, LINEAR_ISSUE_QUERY, { id: key }).pipe(
      Effect.mapError((failure) => trackerError(operation, failure.detail, failure.cause)),
      Effect.flatMap((data) =>
        data.issue === null
          ? Effect.fail(trackerError(operation, `Linear has no issue ${key}.`))
          : Effect.succeed(data.issue),
      ),
    );

  const toDetail = (operation: string, node: typeof LinearIssueData.Type.issue & object) =>
    Option.fromNullishOr(mapLinearIssueDetail(node)).pipe(
      Option.match({
        onNone: () => Effect.fail(trackerError(operation, "Linear returned an incomplete issue.")),
        onSome: Effect.succeed,
      }),
    );

  const getIssue: LinearServiceShape["getIssue"] = (key) =>
    Effect.gen(function* () {
      const apiKey = yield* requireKey("linear.getIssue");
      const node = yield* getIssueNode("linear.getIssue", apiKey, key);
      return yield* toDetail("linear.getIssue", node);
    }).pipe(Effect.withSpan("LinearService.getIssue"));

  const addComment: LinearServiceShape["addComment"] = (input) =>
    Effect.gen(function* () {
      const operation = "linear.addComment";
      const apiKey = yield* requireKey(operation);
      const node = yield* getIssueNode(operation, apiKey, input.key);
      const created = yield* graphql(
        apiKey,
        LinearCommentCreateData,
        LINEAR_COMMENT_CREATE_MUTATION,
        { input: { issueId: node.id, body: input.body } },
      ).pipe(Effect.mapError((failure) => trackerError(operation, failure.detail, failure.cause)));
      if (!created.commentCreate.success) {
        return yield* trackerError(operation, "Linear did not add the comment.");
      }
      const refreshed = yield* getIssueNode(operation, apiKey, input.key);
      return yield* toDetail(operation, refreshed);
    }).pipe(Effect.withSpan("LinearService.addComment"));

  return LinearService.of({
    getConnection,
    saveApiKey,
    removeApiKey,
    isConfigured,
    workspaceLabel: Ref.get(workspaceName),
    listIssues,
    getIssue,
    addComment,
  });
});

export const layer = Layer.effect(LinearService, make());
