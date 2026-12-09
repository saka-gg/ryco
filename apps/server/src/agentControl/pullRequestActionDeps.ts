/**
 * What the pull request tools and the executor read and act through (`pullRequestActions.ts`,
 * loaded on first use): the pull request watch's resolver and the source-control provider of a
 * checkout, guarded by the host capability matrix. Built where the services are, so the lazily
 * loaded module imports no boot module.
 *
 * @module agentControl/pullRequestActionDeps
 */
import { Effect } from "effect";

import type { PullRequestWatchServiceShape } from "../sourceControl/PullRequestWatchService.ts";
import { requireChangeRequestCapability } from "../sourceControl/SourceControlProvider.ts";
import type { SourceControlProviderRegistryShape } from "../sourceControl/SourceControlProviderRegistry.ts";
import type { PullRequestActionDeps } from "./pullRequestActions.ts";

export const makePullRequestActionDeps = (input: {
  readonly registry: Pick<SourceControlProviderRegistryShape, "resolve">;
  readonly pullRequestWatch: Pick<PullRequestWatchServiceShape, "resolvePullRequest">;
}): PullRequestActionDeps => ({
  resolve: (request) => input.pullRequestWatch.resolvePullRequest(request),
  provider: (cwd, request) =>
    input.registry
      .resolve({ cwd })
      .pipe(
        Effect.tap((provider) =>
          request === null ? Effect.void : requireChangeRequestCapability(provider.kind, request),
        ),
      ),
});
