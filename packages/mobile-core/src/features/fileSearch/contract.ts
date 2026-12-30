import * as Schema from "effect/Schema";
import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { FilesScope } from "../files/contract.ts";

const Run = Schema.Struct({ text: Schema.String, match: Schema.Boolean }).annotate({
  identifier: "Run",
});
const Text = Schema.NullOr(Schema.String);
const Row = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["file", "match"]).annotate({ identifier: "Kind" }),
  path: Schema.String,
  name: Text,
  parent: Text,
  line: Schema.NullOr(Schema.Int),
  lineLabel: Text,
  runs: Schema.Array(Run),
}).annotate({ identifier: "Row" });
const Options = { caseSensitive: Schema.Boolean, wholeWord: Schema.Boolean };
const Page = Schema.Struct(FilesScope);
const step = () => command({ payload: Page, result: Empty, errors: ["failed"] });

export const fileSearchContract = defineFeature("fileSearch", {
  topics: {
    /** Hold for the life of one search. The final unsubscribe cancels requests and forgets the query. */
    page: topic({
      params: Page,
      state: Schema.Struct({
        title: Schema.String,
        query: Schema.String,
        ...Options,
        clear: Schema.String,
        matchCase: Schema.String,
        wholeWordLabel: Schema.String,
        status: Text,
        footer: Text,
        empty: Text,
        emptyDetail: Text,
        more: Text,
        keepSearching: Text,
        problem: Text,
        problemDetail: Text,
        error: Text,
        retry: Text,
      }),
      lists: { rows: list(Row) },
    }),
  },
  commands: {
    query: command({
      payload: Schema.Struct({ ...FilesScope, query: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    options: command({
      payload: Schema.Struct({ ...FilesScope, ...Options }),
      result: Empty,
      errors: ["failed"],
    }),
    more: step(),
    keepSearching: step(),
    retry: step(),
  },
});
