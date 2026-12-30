import * as Schema from "effect/Schema";

import { command, defineFeature, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Read = { ...Project, attempt: Schema.Number };
const Text = Schema.NullOr(Schema.String);
const Status = {
  overall: Schema.Literals(["none", "failing", "pending", "passing"]).annotate({
    identifier: "Overall",
  }),
  status: Schema.String,
  duration: Text,
  accessibilityLabel: Schema.String,
};
const Run = Schema.Struct({
  id: Schema.String,
  workflowName: Schema.String,
  title: Text,
  branch: Text,
  shortSha: Schema.String,
  age: Text,
  ...Status,
}).annotate({ identifier: "Run" });

const Step = Schema.Struct({ id: Schema.String, name: Schema.String, ...Status }).annotate({
  identifier: "Step",
});
const Job = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  ...Status,
  steps: Schema.Array(Step),
  log: Text,
  rerun: Text,
}).annotate({ identifier: "Job" });

const Line = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  tone: Schema.Literals(["plain", "group", "error", "warning", "muted"]).annotate({
    identifier: "LineTone",
  }),
}).annotate({ identifier: "Line" });

const ReadState = { loading: Schema.Boolean, problem: Text, empty: Text };

export const projectWorkflowsContract = defineFeature("projectWorkflows", {
  topics: {
    /** The Actions tab. Increment attempt to refresh, open a run by its id. */
    list: topic({
      params: Schema.Struct(Read),
      state: Schema.Struct({ ...ReadState, refreshing: Schema.Boolean, emptyDetail: Text }),
      lists: { runs: list(Run) },
    }),
    /** Older links can still show jobs when the run is no longer among the latest. */
    detail: topic({
      params: Schema.Struct({ ...Read, runId: Schema.String }),
      state: Schema.Struct({
        ...ReadState,
        title: Schema.String,
        refreshing: Schema.Boolean,
        run: Schema.NullOr(Run),
        activity: Text,
        link: Schema.NullOr(
          Schema.Struct({ url: Schema.String, label: Schema.String }).annotate({
            identifier: "Link",
          }),
        ),
        jobs: Text,
        count: Text,
        revision: Text,
        rerunning: Text,
        rerunFailed: Text,
      }),
      lists: { jobs: list(Job) },
    }),
    /** Subscribe only while presenting the tapped job's sheet. Scroll by line ID. */
    log: topic({
      params: Schema.Struct({ ...Read, runId: Schema.String, jobId: Schema.String }),
      state: Schema.Struct({
        ...ReadState,
        done: Schema.String,
        truncated: Text,
        firstError: Schema.NullOr(
          Schema.Struct({ id: Schema.String, label: Schema.String }).annotate({
            identifier: "FirstError",
          }),
        ),
      }),
      lists: { lines: list(Line) },
    }),
  },
  commands: {
    /** Echo the open detail's revision and run ID. Null jobId requests all failed jobs. */
    rerun: command({
      payload: Schema.Struct({
        ...Project,
        revision: Schema.String,
        runId: Schema.String,
        jobId: Text,
      }),
      result: Schema.Struct({ notice: Schema.String }),
      errors: ["failed"],
    }),
  },
});
