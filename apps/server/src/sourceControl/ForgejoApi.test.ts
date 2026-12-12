import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Deferred, Effect, Fiber, FileSystem, Option } from "effect";
import { HttpClientResponse } from "effect/http";

import * as ForgejoApi from "./ForgejoApi.ts";
import * as ForgejoSourceControlProvider from "./ForgejoSourceControlProvider.ts";
import {
  apiPath,
  makeForgejoApiTestLayer as makeLayer,
  requestJsonBody,
} from "./forgejoApiTestLayer.ts";

const forgejoRepository = {
  full_name: "pingdotgg/ryco",
  html_url: "https://codeberg.test/pingdotgg/ryco",
  clone_url: "https://codeberg.test/pingdotgg/ryco.git",
  ssh_url: "git@codeberg.test:pingdotgg/ryco.git",
  default_branch: "main",
};

const forgejoPullRequest = {
  number: 42,
  title: "Add Forgejo provider",
  state: "open",
  merged: false,
  body: "PR body",
  html_url: "https://codeberg.test/pingdotgg/ryco/pulls/42",
  updated_at: "2026-01-02T00:00:00.000Z",
  comments: 1,
  user: { login: "alice" },
  head: {
    ref: "feature/source-control",
    label: "alice:feature/source-control",
    repo_id: 11,
    repo: {
      full_name: "alice/ryco",
      html_url: "https://codeberg.test/alice/ryco",
      clone_url: "https://codeberg.test/alice/ryco.git",
      ssh_url: "git@codeberg.test:alice/ryco.git",
      default_branch: "main",
    },
  },
  base: {
    ref: "main",
    repo_id: 12,
    repo: forgejoRepository,
  },
};

it.effect("detects configured Forgejo hosts from remotes", () => {
  const { layer } = makeLayer({
    response: () => Response.json({}),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const provider = forgejo.detectProviderFromRemoteUrl("git@codeberg.test:owner/repo.git");

    assert.deepStrictEqual(provider, {
      kind: "forgejo",
      name: "Forgejo",
      baseUrl: "https://codeberg.test",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("lists pull requests and filters by head branch locally", () => {
  const { execute, layer } = makeLayer({
    response: () =>
      Response.json([
        forgejoPullRequest,
        {
          ...forgejoPullRequest,
          number: 43,
          head: { ...forgejoPullRequest.head, ref: "feature/other" },
        },
      ]),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const result = yield* forgejo.listPullRequests({
      cwd: "/repo",
      headSelector: "feature/source-control",
      state: "open",
      limit: 10,
    });

    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0]?.number, 42);
    const request = execute.mock.calls[0]?.[0];
    assert.strictEqual(request?.url, "https://codeberg.test/api/v1/repos/pingdotgg/ryco/pulls");
    assert.deepStrictEqual(request?.urlParams.params, [
      ["state", "open"],
      ["sort", "recentupdate"],
      ["limit", "10"],
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("reads repository clone URLs and default branch", () => {
  const { layer } = makeLayer({
    response: () => Response.json(forgejoRepository),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const cloneUrls = yield* forgejo.getRepositoryCloneUrls({
      cwd: "/repo",
      repository: "pingdotgg/ryco",
    });
    const defaultBranch = yield* forgejo.getDefaultBranch({ cwd: "/repo" });

    assert.deepStrictEqual(cloneUrls, {
      nameWithOwner: "pingdotgg/ryco",
      url: "https://codeberg.test/pingdotgg/ryco.git",
      sshUrl: "git@codeberg.test:pingdotgg/ryco.git",
    });
    assert.strictEqual(defaultBranch, "main");
  }).pipe(Effect.provide(layer));
});

it.effect("creates repositories through the Forgejo REST API", () => {
  const { execute, layer } = makeLayer({
    response: (request) =>
      request.url.endsWith("/user")
        ? Response.json({ login: "pingdotgg" })
        : Response.json(forgejoRepository),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const cloneUrls = yield* forgejo.createRepository({
      cwd: "/repo",
      repository: "pingdotgg/ryco",
      visibility: "private",
    });

    assert.strictEqual(cloneUrls.nameWithOwner, "pingdotgg/ryco");
    const createRequest = execute.mock.calls.find((call) => call[0].method === "POST")?.[0];
    assert.ok(createRequest);
    assert.strictEqual(createRequest.url, "https://codeberg.test/api/v1/user/repos");
    assert.deepStrictEqual(requestJsonBody(createRequest), {
      name: "ryco",
      private: true,
      auto_init: false,
    });
  }).pipe(Effect.provide(layer));
});

it.effect("creates pull requests using the Forgejo REST payload shape", () => {
  const { execute, layer } = makeLayer({
    response: () => Response.json(forgejoPullRequest),
  });

  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bodyFile = yield* fileSystem.makeTempFileScoped({ prefix: "forgejo-pr-body-" });
    yield* fileSystem.writeFileString(bodyFile, "PR body");

    const forgejo = yield* ForgejoApi.ForgejoApi;
    yield* forgejo.createPullRequest({
      cwd: "/repo",
      baseBranch: "main",
      headSelector: "owner:feature/provider",
      title: "Provider PR",
      bodyFile,
    });

    const request = execute.mock.calls[0]?.[0];
    assert.strictEqual(request?.url, "https://codeberg.test/api/v1/repos/pingdotgg/ryco/pulls");
    assert.strictEqual(request?.method, "POST");
    assert.ok(request);
    assert.deepStrictEqual(requestJsonBody(request), {
      title: "Provider PR",
      body: "PR body",
      head: "owner:feature/provider",
      base: "main",
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("reports auth status through the Forgejo REST /user endpoint", () => {
  const { execute, layer } = makeLayer({
    response: () => Response.json({ login: "forgejo-user" }),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const auth = yield* forgejo.probeAuth;

    assert.deepStrictEqual(auth, {
      status: "authenticated",
      account: Option.some("forgejo-user"),
      host: Option.some("codeberg.test"),
      detail: Option.none(),
    });
    assert.strictEqual(execute.mock.calls[0]?.[0].headers.authorization, "token token");
  }).pipe(Effect.provide(layer));
});

it.effect("uses fj credentials when no Forgejo token is configured", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const keysFile = yield* fileSystem.makeTempFileScoped({ prefix: "forgejo-cli-keys-" });
    yield* fileSystem.writeFileString(
      keysFile,
      '{"hosts":{"codeberg.test":{"type":"Application","name":"fj-user","token":"fj-token"}}}',
    );

    const { execute, layer } = makeLayer({
      env: {
        RYCO_FORGEJO_BASE_URL: "https://codeberg.test",
        RYCO_FORGEJO_CLI_KEYS_FILE: keysFile,
      },
      response: () => Response.json({ login: "fj-user" }),
    });

    const auth = yield* Effect.gen(function* () {
      const forgejo = yield* ForgejoApi.ForgejoApi;
      return yield* forgejo.probeAuth;
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(auth, {
      status: "authenticated",
      account: Option.some("fj-user"),
      host: Option.some("codeberg.test"),
      detail: Option.none(),
    });
    assert.strictEqual(execute.mock.calls[0]?.[0].headers.authorization, "token fj-token");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("discovers custom Forgejo hosts from fj credentials", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const keysFile = yield* fileSystem.makeTempFileScoped({ prefix: "forgejo-cli-keys-" });
    yield* fileSystem.writeFileString(
      keysFile,
      '{"hosts":{"forge.example.test":{"type":"Application","name":"self-hosted","token":"fj-custom-token"}}}',
    );

    const { execute, layer } = makeLayer({
      env: {
        RYCO_FORGEJO_CLI_KEYS_FILE: keysFile,
      },
      response: () => Response.json({ login: "self-hosted" }),
    });

    const auth = yield* Effect.gen(function* () {
      const forgejo = yield* ForgejoApi.ForgejoApi;
      return yield* forgejo.probeAuth;
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(auth, {
      status: "authenticated",
      account: Option.some("self-hosted"),
      host: Option.some("forge.example.test"),
      detail: Option.none(),
    });
    assert.strictEqual(execute.mock.calls[0]?.[0].url, "https://forge.example.test/api/v1/user");
    assert.strictEqual(execute.mock.calls[0]?.[0].headers.authorization, "token fj-custom-token");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("checks out fork pull requests through an ensured fork remote", () => {
  const { git, layer } = makeLayer({
    response: () => Response.json(forgejoPullRequest),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    yield* forgejo.checkoutPullRequest({
      cwd: "/repo",
      reference: "42",
      force: true,
    });

    assert.deepStrictEqual(git.ensureRemote.mock.calls[0]?.[0], {
      cwd: "/repo",
      preferredName: "alice",
      url: "git@codeberg.test:alice/ryco.git",
    });
    assert.deepStrictEqual(git.fetchRemoteBranch.mock.calls[0]?.[0], {
      cwd: "/repo",
      remoteName: "alice",
      remoteBranch: "feature/source-control",
      localBranch: "ryco/pr-42/feature/source-control",
    });
    assert.deepStrictEqual(git.setBranchUpstream.mock.calls[0]?.[0], {
      cwd: "/repo",
      branch: "ryco/pr-42/feature/source-control",
      remoteName: "alice",
      remoteBranch: "feature/source-control",
    });
    assert.deepStrictEqual(git.switchRef.mock.calls[0]?.[0], {
      cwd: "/repo",
      refName: "ryco/pr-42/feature/source-control",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("getPullRequestDetail returns body, comments, commits, and files", () => {
  const { execute, layer } = makeLayer({
    response: (request) => {
      if (request.url.includes("/issues/42/comments")) {
        return Response.json([
          {
            user: { login: "reviewer" },
            body: "looks good",
            created_at: "2026-03-14T10:00:00Z",
          },
        ]);
      }
      if (request.url.includes("/pulls/42/commits")) {
        return Response.json([
          {
            sha: "abcdef1234567890",
            commit: {
              message: "Add support\n\nDetails",
              author: { name: "Alice", date: "2026-03-14T09:00:00Z" },
            },
            author: { login: "alice" },
          },
        ]);
      }
      if (request.url.includes("/pulls/42/files")) {
        return Response.json([{ filename: "src/forgejo.ts", additions: 10, deletions: 2 }]);
      }
      return Response.json(forgejoPullRequest);
    },
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const detail = yield* forgejo.getPullRequestDetail({ cwd: "/repo", reference: "42" });

    assert.strictEqual(detail.number, 42);
    assert.strictEqual(detail.body, "PR body");
    assert.strictEqual(detail.comments[0]?.author, "reviewer");
    assert.strictEqual(detail.commits[0]?.shortOid, "abcdef123456");
    assert.strictEqual(detail.additions, 10);
    assert.strictEqual(detail.deletions, 2);
    assert.strictEqual(detail.changedFiles, 1);
    // The detail reads, then the merge readiness reads (no head sha: no status read).
    assert.deepStrictEqual(execute.mock.calls.map(([request]) => apiPath(request)).toSorted(), [
      "/repos/pingdotgg/ryco",
      "/repos/pingdotgg/ryco/branches/main",
      "/repos/pingdotgg/ryco/issues/42/comments",
      "/repos/pingdotgg/ryco/pulls/42",
      "/repos/pingdotgg/ryco/pulls/42/commits",
      "/repos/pingdotgg/ryco/pulls/42/files",
      "/repos/pingdotgg/ryco/pulls/42/reviews",
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "joins matching Forgejo issue searches only while their response is still loading",
  () => {
    const { execute, layer } = makeLayer({ response: () => Response.json([]) });
    return Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      execute.mockImplementationOnce((request) =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.map(() => HttpClientResponse.fromWeb(request, Response.json([]))),
        ),
      );
      const forgejo = yield* ForgejoApi.ForgejoApi;
      const input = { cwd: "/repo", query: "bug", state: "open" as const, limit: 25 };
      const read = forgejo.searchIssues(input);
      const first = yield* Effect.forkChild(read);
      yield* Deferred.await(started);
      const joined = yield* Effect.forkChild(read, { startImmediately: true });
      yield* forgejo.searchIssues({ ...input, state: "closed" });
      yield* forgejo.searchIssues({ ...input, limit: 5 });
      yield* forgejo.searchIssues({ ...input, query: "fix" });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(joined);
      assert.equal(execute.mock.calls.length, 4);
      yield* read;
      assert.equal(execute.mock.calls.length, 5);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("getPullRequestDiff reads Forgejo diff text", () => {
  const { layer } = makeLayer({
    response: () =>
      new Response("diff --git a/src/forgejo.ts b/src/forgejo.ts\n", {
        headers: { "content-type": "text/plain" },
      }),
  });

  return Effect.gen(function* () {
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const diff = yield* forgejo.getPullRequestDiff({ cwd: "/repo", reference: "42" });

    assert.strictEqual(diff, "diff --git a/src/forgejo.ts b/src/forgejo.ts\n");
  }).pipe(Effect.provide(layer));
});

it.effect("types a 429 with Retry-After as a rate limit up to the provider error", () => {
  const { layer } = makeLayer({
    response: () =>
      Response.json({ message: "rate limited" }, { status: 429, headers: { "Retry-After": "30" } }),
  });

  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const forgejo = yield* ForgejoApi.ForgejoApi;
    const apiError = yield* forgejo
      .listPullRequests({ cwd: "/repo", headSelector: "feature", state: "open" })
      .pipe(Effect.flip);
    assert.strictEqual(apiError.status, 429);
    assert.strictEqual(apiError.failureKind, "rate-limited");
    assert.strictEqual(apiError.retryAt, now + 30_000);
    assert.strictEqual(apiError.detail, "Forgejo is rate limiting requests (HTTP 429).");

    const provider = yield* ForgejoSourceControlProvider.make();
    const error = yield* provider
      .listChangeRequests({ cwd: "/repo", headSelector: "feature", state: "open" })
      .pipe(Effect.flip);
    assert.strictEqual(error._tag, "SourceControlProviderError");
    assert.strictEqual(error.reason, "rate-limited");
    assert.strictEqual(error.retryAt, now + 30_000);
  }).pipe(Effect.provide(layer));
});

it.effect("types a 404 as not found and a reverse proxy's 403 throttle as a rate limit", () => {
  const { layer } = makeLayer({
    response: (request) =>
      request.url.endsWith("/pulls/404")
        ? Response.json({ message: "The target couldn't be found." }, { status: 404 })
        : new Response("Forbidden", { status: 403, headers: { "Retry-After": "120" } }),
  });

  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const provider = yield* ForgejoSourceControlProvider.make();
    const notFound = yield* provider
      .getChangeRequest({ cwd: "/repo", reference: "404" })
      .pipe(Effect.flip);
    assert.strictEqual(notFound.reason, "not-found");
    assert.strictEqual(notFound.detail, "Forgejo returned HTTP 404: The target couldn't be found.");
    const throttled = yield* provider
      .getChangeRequest({ cwd: "/repo", reference: "7" })
      .pipe(Effect.flip);
    assert.strictEqual(throttled.reason, "rate-limited");
    assert.strictEqual(throttled.retryAt, now + 120_000);
  }).pipe(Effect.provide(layer));
});
