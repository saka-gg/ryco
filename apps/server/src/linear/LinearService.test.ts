import { assert, it, vi } from "@effect/vitest";
import { DateTime, Deferred, Effect, Fiber, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import {
  LINEAR_API_KEY_SECRET_NAME,
  LinearService,
  layer as LinearServiceLive,
} from "./LinearService.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function requestBody(request: HttpClientRequest.HttpClientRequest): {
  readonly query: string;
  readonly variables: Record<string, unknown>;
} {
  const rawBody = (request.body as { readonly body?: Uint8Array }).body;
  assert.ok(rawBody);
  return JSON.parse(textDecoder.decode(rawBody));
}

function makeLayer(input: {
  readonly storedKey: string | null;
  readonly response: (request: HttpClientRequest.HttpClientRequest) => Response;
  readonly waitForResponse?: Effect.Effect<void>;
}) {
  const secrets = new Map<string, Uint8Array>();
  if (input.storedKey !== null) {
    secrets.set(LINEAR_API_KEY_SECRET_NAME, textEncoder.encode(input.storedKey));
  }
  const execute = vi.fn((request: HttpClientRequest.HttpClientRequest) =>
    (input.waitForResponse ?? Effect.void).pipe(
      Effect.map(() => HttpClientResponse.fromWeb(request, input.response(request))),
    ),
  );
  const layer = LinearServiceLive.pipe(
    Layer.provide(
      Layer.mock(ServerSecretStore)({
        get: (name) => Effect.succeed(secrets.get(name) ?? null),
        set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
        getOrCreateRandom: (_name, bytes) => Effect.succeed(new Uint8Array(bytes)),
        remove: (name) => Effect.sync(() => void secrets.delete(name)),
      }),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => execute(request)),
      ),
    ),
  );
  return { execute, layer, secrets };
}

const viewerResponse = () =>
  Response.json({
    data: {
      viewer: { name: "Ada Lovelace", displayName: "ada" },
      organization: { name: "Analytical Engines" },
      teams: { nodes: [{ id: "team-1", key: "ENG", name: "Engineering" }] },
    },
  });

const issueNode = {
  id: "issue-uuid-1",
  identifier: "ENG-12",
  title: "Fix the difference engine",
  url: "https://linear.app/analytical/issue/ENG-12/fix-the-difference-engine",
  priority: 2,
  priorityLabel: "High",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  state: { name: "In Review", type: "started" },
  team: { key: "ENG" },
  assignee: { name: "Ada Lovelace", displayName: "ada" },
  creator: { name: "Charles Babbage", displayName: null },
  labels: { nodes: [{ name: "bug", color: "#eb5757" }] },
};

it.effect(
  "saves a Linear key only after Linear accepts it, and keeps it out of the summary",
  () => {
    const { execute, layer, secrets } = makeLayer({ storedKey: null, response: viewerResponse });
    return Effect.gen(function* () {
      const linear = yield* LinearService;
      assert.deepStrictEqual(yield* linear.getConnection, {
        connected: false,
        accountName: null,
        organizationName: null,
        teams: [],
        error: null,
      });
      assert.strictEqual(execute.mock.calls.length, 0);

      const summary = yield* linear.saveApiKey({ apiKey: "  lin_api_secret  " });
      assert.deepStrictEqual(summary, {
        connected: true,
        accountName: "ada",
        organizationName: "Analytical Engines",
        teams: [{ id: "team-1", key: "ENG", name: "Engineering" }],
        error: null,
      });
      assert.notInclude(JSON.stringify(summary), "lin_api_secret");
      const request = execute.mock.calls[0]?.[0];
      assert.ok(request);
      assert.strictEqual(request.url, "https://api.linear.app/graphql");
      // Personal API keys go in the header as they are, without `Bearer`.
      assert.strictEqual(request.headers.authorization, "lin_api_secret");
      assert.strictEqual(
        textDecoder.decode(secrets.get(LINEAR_API_KEY_SECRET_NAME)!),
        "lin_api_secret",
      );
      assert.isTrue(yield* linear.isConfigured);
      assert.strictEqual(yield* linear.workspaceLabel, "Analytical Engines");

      yield* linear.removeApiKey;
      assert.isFalse(secrets.has(LINEAR_API_KEY_SECRET_NAME));
      assert.isFalse(yield* linear.isConfigured);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("never stores a key Linear rejects", () => {
  const { layer, secrets } = makeLayer({
    storedKey: null,
    response: () =>
      Response.json(
        {
          errors: [
            {
              message: "Authentication required, not authenticated",
              extensions: { code: "AUTHENTICATION_ERROR" },
            },
          ],
        },
        { status: 400 },
      ),
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const failure = yield* linear.saveApiKey({ apiKey: "lin_api_wrong" }).pipe(Effect.flip);
    assert.strictEqual(failure._tag, "LinearConnectionError");
    assert.strictEqual(failure.detail, "Linear rejected the API key.");
    assert.isFalse(secrets.has(LINEAR_API_KEY_SECRET_NAME));
  }).pipe(Effect.provide(layer));
});

it.effect("reports a stored key that stopped working instead of failing the read", () => {
  const { layer } = makeLayer({
    storedKey: "lin_api_revoked",
    response: () => new Response("unauthorized", { status: 401 }),
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const summary = yield* linear.getConnection;
    assert.isFalse(summary.connected);
    assert.strictEqual(summary.error, "Linear rejected the API key.");
  }).pipe(Effect.provide(layer));
});

it.effect("joins identical issue reads under the same Linear credential and query only", () => {
  const started = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  const { execute, layer, secrets } = makeLayer({
    storedKey: "lin_api_first",
    waitForResponse: Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    ),
    response: (request) =>
      Response.json({
        data: {
          issues: {
            nodes: [
              {
                ...issueNode,
                title: request.headers.authorization === "lin_api_first" ? "first" : "second",
              },
            ],
          },
        },
      }),
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const input = { state: "open" as const, query: "bug", limit: 50 };
    const read = linear.listIssues(input);
    const first = yield* Effect.forkChild(read);
    yield* Deferred.await(started);
    const joined = yield* Effect.forkChild(read, { startImmediately: true });
    const filtered = yield* Effect.forkChild(linear.listIssues({ ...input, state: "all" }), {
      startImmediately: true,
    });
    secrets.set(LINEAR_API_KEY_SECRET_NAME, textEncoder.encode("lin_api_second"));
    const rotated = yield* Effect.forkChild(read, { startImmediately: true });
    yield* Deferred.succeed(release, undefined);
    assert.equal((yield* Fiber.join(first))[0]?.title, "first");
    assert.equal((yield* Fiber.join(joined))[0]?.title, "first");
    assert.equal((yield* Fiber.join(filtered))[0]?.title, "first");
    assert.equal((yield* Fiber.join(rotated))[0]?.title, "second");
    assert.equal(execute.mock.calls.length, 3);
    yield* read;
    assert.equal(execute.mock.calls.length, 4);
  }).pipe(Effect.provide(layer));
});

it.effect("lists issues with a state and text filter and maps them to the tracker model", () => {
  const { execute, layer } = makeLayer({
    storedKey: "lin_oauth_token",
    response: () => Response.json({ data: { issues: { nodes: [issueNode] } } }),
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const issues = yield* linear.listIssues({ state: "open", query: "ENG-12", limit: 500 });
    const request = execute.mock.calls[0]?.[0];
    assert.ok(request);
    // Anything but a personal key is an OAuth token.
    assert.strictEqual(request.headers.authorization, "Bearer lin_oauth_token");
    const body = requestBody(request);
    assert.include(body.query, "issues(first: $first, filter: $filter, orderBy: updatedAt)");
    assert.deepStrictEqual(body.variables, {
      first: 100,
      filter: {
        and: [
          { state: { type: { nin: ["completed", "canceled"] } } },
          {
            or: [
              { title: { containsIgnoreCase: "ENG-12" } },
              { description: { containsIgnoreCase: "ENG-12" } },
              { and: [{ team: { key: { eq: "ENG" } } }, { number: { eq: 12 } }] },
            ],
          },
        ],
      },
    });
    assert.strictEqual(issues.length, 1);
    const [issue] = issues;
    assert.ok(issue);
    assert.deepStrictEqual(
      { ...issue, createdAt: undefined, updatedAt: undefined },
      {
        tracker: "linear",
        key: "ENG-12",
        displayKey: "ENG-12",
        title: "Fix the difference engine",
        url: "https://linear.app/analytical/issue/ENG-12/fix-the-difference-engine",
        state: "in_progress",
        stateName: "In Review",
        scope: "ENG",
        author: "Charles Babbage",
        assignees: ["ada"],
        labels: [{ name: "bug", color: "eb5757" }],
        priority: "High",
        createdAt: undefined,
        updatedAt: undefined,
      },
    );
    assert.strictEqual(
      Option.map(issue.updatedAt, DateTime.formatIso).pipe(Option.getOrNull),
      "2026-12-01T10:00:00.000Z",
    );
  }).pipe(Effect.provide(layer));
});

it.effect("fails a list read clearly when Linear is not connected", () => {
  const { execute, layer } = makeLayer({ storedKey: null, response: viewerResponse });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const failure = yield* linear.listIssues({ state: "all" }).pipe(Effect.flip);
    assert.strictEqual(failure.tracker, "linear");
    assert.include(failure.detail, "not connected");
    assert.strictEqual(execute.mock.calls.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("reads an issue with its comments oldest first, and comments through its id", () => {
  let comments = [
    {
      id: "c2",
      body: "Second",
      createdAt: "2026-12-02T10:00:00.000Z",
      user: { name: "Ada Lovelace", displayName: "ada" },
    },
    {
      id: "c1",
      body: "First",
      createdAt: "2026-12-01T10:00:00.000Z",
      user: null,
    },
  ];
  const { execute, layer } = makeLayer({
    storedKey: "lin_api_secret",
    response: (request) => {
      const body = requestBody(request);
      if (body.query.includes("commentCreate")) {
        comments = [
          ...comments,
          { id: "c3", body: "Third", createdAt: "2026-12-03T10:00:00.000Z", user: null },
        ];
        return Response.json({ data: { commentCreate: { success: true } } });
      }
      return Response.json({
        data: {
          issue: {
            ...issueNode,
            description: "The carry mechanism jams.",
            comments: { nodes: comments },
          },
        },
      });
    },
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const detail = yield* linear.getIssue("ENG-12");
    assert.strictEqual(detail.body, "The carry mechanism jams.");
    assert.deepStrictEqual(
      detail.comments.map((comment) => [comment.id, comment.author, comment.body]),
      [
        ["c1", "Linear", "First"],
        ["c2", "ada", "Second"],
      ],
    );
    assert.isFalse(detail.truncated);
    assert.deepStrictEqual(requestBody(execute.mock.calls[0]![0]).variables, { id: "ENG-12" });

    const after = yield* linear.addComment({ key: "ENG-12", body: "Third" });
    const create = requestBody(execute.mock.calls[2]![0]);
    assert.deepStrictEqual(create.variables, {
      input: { issueId: "issue-uuid-1", body: "Third" },
    });
    assert.deepStrictEqual(
      after.comments.map((comment) => comment.id),
      ["c1", "c2", "c3"],
    );
  }).pipe(Effect.provide(layer));
});

it.effect("names a missing issue", () => {
  const { layer } = makeLayer({
    storedKey: "lin_api_secret",
    response: () => Response.json({ data: { issue: null } }),
  });
  return Effect.gen(function* () {
    const linear = yield* LinearService;
    const failure = yield* linear.getIssue("ENG-404").pipe(Effect.flip);
    assert.strictEqual(failure.detail, "Linear has no issue ENG-404.");
  }).pipe(Effect.provide(layer));
});
