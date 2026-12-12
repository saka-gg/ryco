/**
 * Bitbucket and Forgejo resolve a saved credential or secret reference for each
 * HTTP exchange. Share the decoded result only after that resolution. Raw response
 * streams are single-use, and the head checks surrounding a diff run per caller.
 */
import { Context, Effect } from "effect";
import type { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ProcessLaneRef } from "../processGovernor.ts";
import { credentialReadKey, makeSharedReads } from "../sharedReads.ts";
import type { SourceControlProviderShape } from "./SourceControlProvider.ts";

const issueReads = new Set(["listIssues", "searchIssues", "getIssue", "getIssueComments"]);
const Comparison = Context.Reference<string | null>("ryco/source-control/Comparison", {
  defaultValue: () => null,
});

/** A numeric format is a bounded byte read, keyed by its byte limit. */
export type ForgeResponseFormat = "raw" | "json" | "text" | number;

export function makeSharedForgeHttpReads<E>(
  httpClient: HttpClient.HttpClient,
  requestError: (operation: string, cause: unknown) => E,
) {
  const reads = makeSharedReads();
  return {
    withComparison: <A>(
      input: Parameters<SourceControlProviderShape["getChangeRequestDiff"]>[0],
      effect: Effect.Effect<A, E>,
    ) =>
      Effect.provideService(
        effect,
        Comparison,
        credentialReadKey(
          "",
          input.cwd,
          input.reference,
          input.expectedHeadSha,
          input.expectedBaseSha,
          input.commitSha,
        ),
      ),
    send: <A, R>(
      operation: string,
      authorized: Effect.Effect<HttpClientRequest.HttpClientRequest, E>,
      format: ForgeResponseFormat,
      decode: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E, R>,
    ) =>
      Effect.flatMap(authorized, (request) => {
        const load = Effect.suspend(() => httpClient.execute(request)).pipe(
          Effect.mapError((cause) => requestError(operation, cause)),
          Effect.flatMap(decode),
        );
        if (request.method !== "GET") return load.pipe(Effect.ensuring(reads.clear));
        const patch =
          operation === "getPullRequestDiff" && (format === "text" || typeof format === "number");
        if (!patch && !(format === "json" && issueReads.has(operation))) return load;
        return Effect.gen(function* () {
          const comparison = patch ? yield* Comparison : null;
          if (patch && comparison === null) return yield* load;
          const key = credentialReadKey(
            request.headers.authorization ?? "",
            operation,
            yield* ProcessLaneRef,
            request.url,
            request.urlParams.params,
            request.headers.accept,
            format,
            comparison,
          );
          return yield* reads.read(key, load);
        });
      }),
  };
}
