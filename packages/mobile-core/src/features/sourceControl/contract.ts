import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

// Git in one workspace: where its branch stands, what is uncommitted, and the actions on it.

const Text = Schema.NullOr(Schema.String);

const Checkout = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  /** Null for the project's own folder. */
  worktreeId: Text,
});
const inCheckout = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ ...Checkout.fields, ...fields });

const ActionId = Schema.Literals([
  "pull",
  "push",
  "create-pull-request",
  "initialize",
  "commit",
  "commit-push",
  "commit-pull-request",
]).annotate({ identifier: "ActionId" });

const Action = Schema.Struct({
  id: ActionId,
  title: Schema.String,
  detail: Schema.String,
  enabled: Schema.Boolean,
  /** It is the one running. */
  running: Schema.Boolean,
}).annotate({ identifier: "Action" });

const Message = Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
  identifier: "Message",
});

const PullRequest = Schema.Struct({
  number: Schema.String,
  title: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "PullRequest" });

const ChangedFile = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  name: Schema.String,
  folder: Schema.String,
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
}).annotate({ identifier: "ChangedFile" });

const Branch = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  detail: Schema.String,
  current: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "Branch" });

/** What acting on the default branch asks first. */
const Confirmation = Schema.Struct({
  /** What the answer is about; goes back with it. */
  branch: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  continueLabel: Schema.String,
  /** Null where there is nothing to move: a plain push makes no commit. */
  featureLabel: Text,
  cancelLabel: Schema.String,
}).annotate({ identifier: "Confirmation" });

export const sourceControlContract = defineFeature("sourceControl", {
  topics: {
    status: topic({
      params: Checkout,
      state: Schema.Struct({
        title: Schema.String,
        /** The machine is being asked; what it last said shows meanwhile. */
        loading: Schema.Boolean,
        /** There is a status to show, live or saved. */
        ready: Schema.Boolean,
        /** In place of everything. */
        empty: Schema.NullOr(Message),
        /** The one thing to do about `empty`. */
        emptyAction: Schema.NullOr(Action),
        /** The button that asks again, when `empty` is a failure. */
        retryLabel: Text,
        notice: Text,
        projectLabel: Schema.String,
        /** The machine and the folder on it. */
        placeLabel: Schema.String,
        branch: Schema.String,
        branchAccessibilityLabel: Schema.String,
        /** "2 ahead · 1 behind". */
        syncLabel: Schema.String,
        /** What runs right now. */
        progress: Text,
        pull: Schema.NullOr(Action),
        push: Schema.NullOr(Action),
        commit: Schema.NullOr(Action),
        createPullRequest: Schema.NullOr(Action),
        pullRequestHeader: Schema.String,
        pullRequest: Schema.NullOr(PullRequest),
        changesHeader: Schema.String,
        changesLabel: Schema.String,
        viewChangesLabel: Schema.String,
        hasChanges: Schema.Boolean,
        committedHeader: Schema.String,
        /** The commit form. */
        commitTitle: Schema.String,
        messagePlaceholder: Schema.String,
        messageHint: Schema.String,
        commitChoicesHeader: Schema.String,
        commitChoices: Schema.Array(Action),
      }),
      lists: { changes: list(ChangedFile), committed: list(ChangedFile) },
    }),
    branches: topic({
      params: inCheckout({ query: Schema.String }),
      state: Schema.Struct({
        title: Schema.String,
        searchPlaceholder: Schema.String,
        loading: Schema.Boolean,
        error: Text,
        /** That the machine is away, above the branches it last had. */
        notice: Schema.NullOr(Schema.String),
        retryLabel: Text,
        /** The typed name, as a branch that can be made. */
        createName: Text,
        createLabel: Schema.String,
        problem: Text,
        empty: Schema.NullOr(Message),
        localHeader: Schema.String,
        remoteHeader: Schema.String,
        progress: Text,
      }),
      lists: { local: list(Branch), remote: list(Branch) },
    }),
  },
  commands: {
    refresh: command({ payload: Checkout, result: Empty }),
    /**
     * Without `choice` an action that would push to the default branch does nothing yet and
     * answers with what to ask; `feature` moves the work to a new branch first.
     */
    run: command({
      payload: inCheckout({
        action: ActionId,
        message: Schema.String,
        /** The branch the question named; null without a `choice`. */
        branch: Text,
        choice: Schema.NullOr(
          Schema.Literals(["continue", "feature"]).annotate({ identifier: "Choice" }),
        ),
      }),
      result: Schema.Struct({
        confirmation: Schema.NullOr(Confirmation),
        done: Schema.NullOr(Message),
      }),
      errors: ["not-ready", "failed"],
    }),
    switchBranch: command({
      payload: inCheckout({ branch: Schema.String }),
      result: Empty,
      errors: ["not-ready", "failed"],
    }),
    createBranch: command({
      payload: inCheckout({ branch: Schema.String }),
      result: Empty,
      errors: ["not-ready", "failed"],
    }),
  },
});
