import type { SearchGroup, SearchScope } from "./model/searchModel.ts";

/** What a source is asked. */
export interface SearchRequest {
  /** Trimmed; null while the field is empty. */
  readonly query: string | null;
  /** The scopes that are searched; a source answers for its own among them. */
  readonly scopes: ReadonlySet<SearchScope>;
}

/** Answers for one or more scopes, from its creation until `close`. */
export interface SearchSource {
  /** Runs again after every change; asks nobody twice for the same. */
  readonly ask: (request: SearchRequest) => void;
  /** One group for each scope of it that `ask` last named. */
  readonly read: () => ReadonlyArray<SearchGroup>;
  readonly close: () => void;
}
