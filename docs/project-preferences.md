# Project defaults and inheritance

On web and desktop, open a node's **General → Projects and threads** settings.
Choose **Node defaults** or a project in **Project default scope**. Initial model
and effort, new-thread location, generated worktree branch prefix, and whether
to run the project's existing setup script can be overridden independently.
Each row shows its effective value and source. **Use node default** resets only
that project field; resetting node defaults leaves project overrides intact.
An empty project branch prefix explicitly disables the prefix. It does not mean
inheritance. Worktree roots keep their existing dedicated scope control.

These preferences belong to the selected server. An unavailable or read-only
node cannot be edited, and operations never switch to a different node. Native
New Task reads the same effective-value RPC through `packages/client-runtime`.
The legacy web phone presentation remains unchanged.

Defaults initialize new drafts, including model traits such as reasoning effort
and fast mode. Explicit caller choices and existing draft edits stay intact.
Generated worktree branches and setup behavior resolve the current project's
preferences at creation time. Existing threads, branches, and checkout paths
are not rewritten. Disabling setup skips the existing project script; these
settings cannot provide script text, commands, environment variables, provider
credentials, filesystem grants, authentication, or runtime security policy.
Appearance and notifications remain client-owned.

## Storage and compatibility

`initialModelSelection` (nullable) and `runSetupScript` are node defaults.
`projectPreferences` is a map keyed by project ID with a bounded allowlist:
`initialModelSelection`, `defaultThreadEnvMode`, `worktreeBranchPrefix`,
`runSetupScript`, `worktreeBranchChangeTypes` (generated worktree branches start
with `fix/`, `feat/` and so on instead of the prefix), `pullRequestTemplates`
(generated pull request descriptions follow the repository's template) and
`worktreeDependencyReuse` (on by default: whether a new worktree
starts with a copy-on-write clone of the project's installed `node_modules`; see
[Worktree dependency reuse](#worktree-dependency-reuse)). Node
`defaultThreadEnvMode` and `worktreeBranchPrefix` retain their existing keys.
The node defaults of the last two keep their own rows (General → branch naming,
Source control → Pull request templates), because older nodes answer only those;
a project overrides them on its own page. The project override of
`pullRequestTemplates` applies to generated descriptions; the create dialog's
template list still follows the node setting. `worktreeRoot` / `projectWorktreeRoots` retain their existing
path validation and persistence. No repository configuration is read for these
general preferences.

That allowlist is one registry in `packages/contracts/src/settings.ts`:
`PROJECT_PREFERENCE_VALUES` lists each node setting a project may override, by
the node setting's own name and value schema, and `initialModelSelection` is the
one special key. The stored overrides, their patch, the compare-and-set values
and `EffectiveProjectPreferences` all derive from it, and so do the server's
inheritance loop, the shared row descriptors (`@ryco/shared/projectPreferences`)
and the client write builder
(`@ryco/client-runtime/state/settings/projectPreferenceEditing`). The registry
is the whole opt-in: a key added there fails typecheck until every surface
handles it, and a contracts test keeps it to reviewed creation preferences.
Keys added after the first three overrides are optional in the effective reply,
because an older node omits them; clients hide those rows instead of guessing.

The server resolver first uses a project model override, then the node's
initial model, then the existing project `defaultModelSelection`, then Ryco's
built-in model. A legacy project preset therefore only stands in for the
built-in model: most were the built-in model of the day, copied in when the
project was created, so a node default replaces them everywhere. A persisted
`initialModelSelection: null` in a project's map explicitly selects inheritance
and masks a legacy project preset. The legacy
preset remains stored and readable by older nodes. Other null project patch
fields remove that field. A null map entry removes that project's new overrides.
Model replacements replace options as a whole, avoiding stale effort or fast-mode
values when changing models. New model presets allow only bounded model traits.
Fresh draft initialization also replaces omitted traits with an explicit empty
selection, so sticky effort/fast mode from another project cannot leak into a
preset. Native resets its model and readiness when changing targets; older nodes
use that target's legacy creation defaults rather than a previous node's preset.

Field-level compare-and-set guards reject stale changes to the same field while
allowing independent edits to other fields and projects. Model guards distinguish
an absent override from a null inheritance mask. Settings persistence serializes
patches and writes atomically. Project RPCs reject deleted project targets before
mutation; orphaned stored entries cannot affect other project IDs.

The `projectPreferences` environment capability gates `server.getProjectPreferences`.
A capable node's read failure is visible and never substitutes cached defaults.
Older nodes use the existing settings controls and creation behavior. Additive
settings decode without a database migration; old event logs and project model
presets remain readable on upgrade or rollback. Older node versions do not apply
new override fields and may omit them when rewriting their settings file.

Thread-location, branch-prefix, and setup sources are **node** whenever no project
override exists, including default-valued node preferences. This describes the
inheritance layer without claiming whether a default-valued node preference was
explicitly persisted. Model/root **builtin** sources describe their built-in
fallbacks, and **legacy-project** identifies an existing project model preset in
effect because the node has no initial model.

## Integration boundary

`apps/server/src/project/projectPreferences.ts` owns general resolution and returns
`EffectiveProjectPreferences`, including values/sources and the stored overrides.
`ServerSettings` and RPC schemas remain schema-only in `packages/contracts`.
`@ryco/client-runtime/state/settings` exposes `readEffectiveProjectPreferences`;
it has no DOM or React Native imports and does not establish connection readiness.

Feature-specific policies (cleanup, submodules) own their bounded schemas and
narrow resolvers. Creation flows should pass one authoritative node settings
snapshot and project to general resolution and each relevant policy resolver.
Repository policy readers must run only against the authorized checkout and keep
their own fixed path, size, schema, and source validation. General preferences do
not broaden those policies or their authority.

`resolveThreadCreationPreferences` applies explicit caller choices over effective
defaults. Current batch plans require model and environment choices, so those
remain explicit; branch prefix and setup inherit the project's effective values.
Setup runs only for newly created batch checkouts after ownership, preparation,
thread creation and attachment, before the first turn. Submodule preparation must
remain before this setup point when integrating the narrow submodule resolver.

`ws/context/bootstrapPreferences.ts` obtains and authorizes one project/settings
snapshot before bootstrap mutation. An omitted setup flag inherits for newly
prepared checkouts; explicit true/false wins. Existing checkouts retain opt-in
setup semantics. Model selection is currently required and stays explicit.
An omitted bootstrap branch retains its existing meaning: attach the base ref,
rather than generate a new branch. Clients requesting a new branch resolve its
prefix from authoritative effective preferences. Git branch-name text generation
continues to use the separate text-generation model setting.

PR preparation uses the same resolver for the fork branch prefix and whether to
launch setup on a newly created checkout. Existing checkouts and local PR
checkout keep their attachment behavior and do not rerun setup. A thread ID
remains necessary to own a setup terminal. An explicit project ID must resolve
to a live project whose canonical workspace matches the requested repository.

`GitPreparePullRequestThreadOptions.preferencesSnapshot` is a server-only argument
forwarded by `GitWorkflowService`. The PR RPC and project worktree path supply
their already resolved project/settings snapshot, so root selection, prefix,
setup, and narrow policy integration do not reread different settings versions.
Standalone server callers resolve the project by ID or canonical repository root;
unregistered repositories retain node defaults. This internal snapshot is never
accepted through the public RPC schema and does not grant filesystem authority.

## Worktree dependency reuse

On macOS a new worktree can start with the source checkout's installed
`node_modules` trees, cloned copy-on-write with one `clonefile(2)` call per tree,
so the setup script's `bun install` / `npm ci` finds them in place and has
nothing to do, and an agent in a project without a setup script does not start
without dependencies. The implementation is `apps/server/src/vcs/worktreeDependencyReuse.ts`.

- Worktree creation never waits for it: `GitVcsDriverCore.createWorktree` starts
  it in the background once the checkout exists. The setup script's terminal opens
  at once, but its command is typed only after the reuse settles (bounded by a 15 s
  deadline), and removing the worktree stops it first.
- A tree is reused only when every lockfile the new checkout tracks is
  byte-identical to the source's, the same lockfiles sit beside them, each
  `packageManager` field matches, and the source tree was installed after its
  lockfile last changed. Trees are cloned into a private staging folder beside the
  checkout, audited (absolute links and links that climb out of the checkout keep
  their tree out), stripped of path-keyed caches (`.cache`, `.vite`, `.vite-temp`),
  and moved in with an exclusive atomic rename only to Git-ignored paths where
  nothing exists yet. The source checkout is only read.
- Turned on (the default), it still skips projects whose lockfiles are all Bun's or pnpm's:
  those package managers already clone or link from a global store in parallel,
  and on Ryco's own tree a warm `bun install` is as fast as the clone. npm and Yarn
  copy every file out of their caches, which is where the clone wins by far.
- Elsewhere (Linux, Windows, or across volumes) nothing is cloned and the setup
  script installs as before. `dependencyHydration: "none"` on a creation and pull
  requests from other repositories opt out.
