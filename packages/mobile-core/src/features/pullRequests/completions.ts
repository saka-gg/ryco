import type { WsRpcClient } from "@ryco/client-runtime/rpc";

import {
  applyCompletion,
  completionTokenAt,
  rankPeople,
  rankReferences,
  type CompletionSuggestion,
} from "./model/pullRequestCompletionModel.ts";
import { pullRequestText } from "./presentation.ts";

const REFERENCE_DELAY_MS = 250;
const REFERENCE_LIMIT = 6;

type SourceControl = Pick<WsRpcClient["sourceControl"], "searchChangeRequests" | "searchIssues">;

/**
 * `@` and `#` suggestions for a text field: people from the repository's list,
 * references searched on the host once typing rests. A newer question answers
 * an older one with nothing.
 */
export function createCompletions(deps: {
  readonly people: () => Promise<
    ReadonlyArray<{ readonly login: string; readonly displayName?: string | undefined }>
  >;
  readonly host: () => { readonly cwd: string; readonly sourceControl: SourceControl } | null;
}) {
  let asked = 0;

  async function references(query: string, current: () => boolean) {
    if (query.length === 0) return [];
    await new Promise((resolve) => setTimeout(resolve, REFERENCE_DELAY_MS));
    const host = current() ? deps.host() : null;
    if (host === null) return [];
    const input = { cwd: host.cwd, query, limit: REFERENCE_LIMIT };
    const [pulls, issues] = await Promise.allSettled([
      host.sourceControl.searchChangeRequests(input),
      host.sourceControl.searchIssues(input),
    ]);
    const items = [
      ...(pulls.status === "fulfilled" ? pulls.value : []).map(({ number, title }) => ({
        number,
        title,
        kind: "pull request" as const,
      })),
      ...(issues.status === "fulfilled" ? issues.value : []).map(({ number, title }) => ({
        number,
        title,
        kind: "issue" as const,
      })),
    ].toSorted((left, right) => right.number - left.number);
    return rankReferences(items, query);
  }

  return async (text: string, cursor: number) => {
    asked += 1;
    const question = asked;
    const current = () => question === asked;
    const token = completionTokenAt(text, cursor);
    if (token === null) return [];
    const found: ReadonlyArray<CompletionSuggestion> =
      token.trigger === "@"
        ? rankPeople(await deps.people(), token.query)
        : await references(token.query, current);
    if (!current()) return [];
    return found.map((suggestion) => ({
      id: suggestion.key,
      title: suggestion.title,
      detail: suggestion.detail,
      accessibilityLabel: pullRequestText()("insert", { name: suggestion.title }),
      ...applyCompletion(text, token, suggestion),
    }));
  };
}
