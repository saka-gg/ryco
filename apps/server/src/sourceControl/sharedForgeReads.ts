import { Effect } from "effect";
import type { SourceControlProviderError } from "@ryco/contracts";

import { ProcessLaneRef } from "../processGovernor.ts";
import { credentialReadKey, makeSharedReads } from "../sharedReads.ts";
import type { GitHubApiShape } from "./gitHubApi.ts";
import type {
  SourceControlProviderContext,
  SourceControlProviderShape,
} from "./SourceControlProvider.ts";

/** Credentials bind to the port too, unlike host-level rate-limit groups. */
function credentialHost(url: string): string | null {
  try {
    const target = new URL(url);
    return target.username || target.password ? null : target.host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * One table per loaded provider, below RPC authorization, repository detection
 * and the forge pause check. Explorer and aggregate issue reads meet here.
 * Only share when the provider can identify the credential for the host.
 */
export function withSharedForgeReads(
  provider: SourceControlProviderShape,
  credentialFingerprint: GitHubApiShape["credentialFingerprint"],
): SourceControlProviderShape {
  const reads = makeSharedReads();
  const share =
    <
      I extends {
        readonly context?: SourceControlProviderContext;
        readonly cwd: string;
        readonly reference?: string;
      },
      A,
    >(
      operation: keyof SourceControlProviderShape,
      method: (input: I) => Effect.Effect<A, SourceControlProviderError>,
      parameters: (input: I) => ReadonlyArray<unknown>,
    ) =>
    (input: I) =>
      Effect.gen(function* () {
        const { context } = input;
        if (!context || context.provider.kind !== provider.kind) return yield* method(input);
        const host = credentialHost(context.provider.baseUrl);
        // A reference can itself be a URL pointing at another credential scope.
        if (
          !host ||
          (input.reference?.includes("://") && credentialHost(input.reference) !== host)
        ) {
          return yield* method(input);
        }
        const fingerprint = yield* credentialFingerprint(host);
        if (!fingerprint) return yield* method(input);
        const lane = yield* ProcessLaneRef;
        const key = credentialReadKey(
          fingerprint,
          operation,
          lane,
          context.provider.baseUrl,
          context.remoteName,
          context.remoteUrl,
          input.cwd,
          ...parameters(input),
        );
        return yield* reads.read(
          key,
          Effect.suspend(() => method(input)),
          Effect.suspend(() => credentialFingerprint(host, "verify-join")).pipe(
            Effect.map((active) => active === fingerprint),
          ),
        );
      });

  // Even an interrupted mutation may have reached the host. A later caller
  // must never join a read launched before it completed.
  const mutation =
    <I, A>(method: (input: I) => Effect.Effect<A, SourceControlProviderError>) =>
    (input: I) =>
      method(input).pipe(Effect.ensuring(reads.clear));

  return {
    ...provider,
    listIssues: share("listIssues", provider.listIssues, (input) => [input.state, input.limit]),
    getIssue: share("getIssue", provider.getIssue, (input) => [
      input.reference,
      input.fullContent ?? false,
    ]),
    searchIssues: share("searchIssues", provider.searchIssues, (input) => [
      input.state,
      input.query,
      input.limit,
    ]),
    searchChangeRequests: share("searchChangeRequests", provider.searchChangeRequests, (input) => [
      input.state,
      input.query,
      input.limit,
      input.fresh ?? false,
    ]),
    getChangeRequestDiff: share("getChangeRequestDiff", provider.getChangeRequestDiff, (input) => [
      input.reference,
      input.expectedHeadSha,
      input.expectedBaseSha,
      input.commitSha,
    ]),
    createIssue: mutation(provider.createIssue),
    addIssueComment: mutation(provider.addIssueComment),
    addIssueCommentReaction: mutation(provider.addIssueCommentReaction),
    createChangeRequest: mutation(provider.createChangeRequest),
    // GitHub search matches comment text and review status. Reusing an old
    // search after an edit could put a removed comment back in the result.
    addChangeRequestComment: mutation(provider.addChangeRequestComment),
    addChangeRequestCommentReaction: mutation(provider.addChangeRequestCommentReaction),
    ...(provider.updateChangeRequestComment
      ? { updateChangeRequestComment: mutation(provider.updateChangeRequestComment) }
      : {}),
    ...(provider.submitChangeRequestReview
      ? { submitChangeRequestReview: mutation(provider.submitChangeRequestReview) }
      : {}),
    ...(provider.replyToReviewThread
      ? { replyToReviewThread: mutation(provider.replyToReviewThread) }
      : {}),
    ...(provider.setReviewThreadResolved
      ? { setReviewThreadResolved: mutation(provider.setReviewThreadResolved) }
      : {}),
    ...(provider.mergeChangeRequest
      ? { mergeChangeRequest: mutation(provider.mergeChangeRequest) }
      : {}),
    ...(provider.updateChangeRequest
      ? { updateChangeRequest: mutation(provider.updateChangeRequest) }
      : {}),
  };
}
