import { ProjectScriptIcon } from "@ryco/contracts/orchestration";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Checkout = { ...Project, cwd: Schema.String };
const Text = Schema.NullOr(Schema.String);

const Repository = Schema.Struct({
  title: Schema.String,
  preferred: Text,
  automatic: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      detail: Text,
      selected: Schema.Boolean,
    }).annotate({ identifier: "Automatic" }),
  ),
  footer: Text,
  empty: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      detail: Schema.String,
    }).annotate({ identifier: "EmptyRepository" }),
  ),
  /** Only a folder the machine has confirmed is not a repository may be initialized. */
  initialize: Text,
}).annotate({ identifier: "Repository" });

const Remote = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  location: Schema.String,
  selected: Schema.Boolean,
  browserUrl: Text,
  openLabel: Schema.String,
}).annotate({ identifier: "Remote" });

const Icon = ProjectScriptIcon.annotate({ identifier: "Icon" });
const Fields = {
  name: Schema.String,
  command: Schema.String,
  icon: Icon,
  runOnWorktreeCreate: Schema.Boolean,
};
const Action = Schema.Struct({ id: Schema.String, ...Fields }).annotate({ identifier: "Action" });
const Draft = Schema.Struct(Fields).annotate({ identifier: "Draft" });
const Editing = {
  ...Checkout,
  /** Exactly the row as it was when the sheet opened. Null to create a new action. */
  previous: Schema.NullOr(Action),
};

const Editor = Schema.Struct({
  title: Schema.String,
  initial: Draft,
  name: Schema.String,
  nameLabel: Schema.String,
  nameHint: Schema.String,
  command: Schema.String,
  commandHint: Schema.String,
  icon: Schema.String,
  icons: Schema.Array(
    Schema.Struct({ id: Icon, label: Schema.String }).annotate({ identifier: "IconChoice" }),
  ),
  setup: Schema.String,
  setupDetail: Schema.String,
  save: Schema.String,
  cancel: Schema.String,
  removal: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      title: Schema.String,
      detail: Schema.String,
      confirm: Schema.String,
    }).annotate({ identifier: "Removal" }),
  ),
}).annotate({ identifier: "Editor" });

export const projectToolsSettingsContract = defineFeature("projectToolsSettings", {
  topics: {
    /** Two sections of a single checkout's settings. */
    page: topic({
      params: Schema.Struct(Project),
      state: Schema.Struct({
        cwd: Schema.String,
        unavailable: Text,
        repository: Repository,
        canChoose: Schema.Boolean,
        canInitialize: Schema.Boolean,
        actionsTitle: Schema.String,
        actionsFooter: Schema.String,
        addAction: Schema.String,
        canEdit: Schema.Boolean,
      }),
      lists: {
        remotes: list(Remote),
        actions: list(
          Schema.Struct({
            id: Schema.String,
            action: Action,
            setup: Text,
            editLabel: Schema.String,
          }).annotate({ identifier: "ActionRow" }),
        ),
      },
    }),
    /** Null draft until the first edit. Swift keeps the typed fields even on a rejected save. */
    editor: topic({
      params: Schema.Struct({ ...Editing, draft: Schema.NullOr(Draft) }),
      state: Schema.Struct({
        editor: Editor,
        unavailable: Text,
        validation: Text,
        canSave: Schema.Boolean,
        canDelete: Schema.Boolean,
      }),
      lists: {},
    }),
  },
  commands: {
    /** Null follows the machine's automatic choice. */
    chooseRemote: command({
      payload: Schema.Struct({ ...Checkout, previous: Text, remoteName: Text }),
      result: Empty,
      errors: ["failed"],
    }),
    initializeGit: command({
      payload: Schema.Struct(Checkout),
      result: Empty,
      errors: ["failed"],
    }),
    saveAction: command({
      payload: Schema.Struct({ ...Editing, draft: Draft }),
      result: Empty,
      errors: ["failed"],
    }),
    /** Only after confirming editor.removal. */
    deleteAction: command({
      payload: Schema.Struct({ ...Checkout, previous: Action }),
      result: Empty,
      errors: ["failed"],
    }),
  },
});
