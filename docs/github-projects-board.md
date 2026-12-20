# Project Kanban, tasks and imports

Open **Kanban** in the sidebar and select a project. If the project is on
multiple devices, choose the checkout you want. Each checkout has its own
boards. Search by project name, device or folder in the project picker.
Click empty space in the icon rail or use **Show sidebar** to open your
threads. The rail stays compact on hover and returns when you switch pages.
The arrows at the top step through your page and thread history.

## One task, multiple views

**All tasks** starts with every Ryco task for this project. Switch between
**Board** and **List** to see the same work. Use **New board** for a feature,
sprint or other subset, then **Add existing** to include a task. A new card on
any board also appears in **All tasks**. An edit in one view updates every view
of that task. The command palette still offers a cross-project task inbox.

Use the pencil to edit a board. **Add column** creates a workflow step. Choose
its color in the editor and use the arrows to reorder columns. Moving a task
into a completion column marks it done across boards. Moving it back to an
open column reopens it. Removing a board, column or membership preserves
the tasks in **All tasks**. Deleting a task removes it from every board.

Add titles in quick succession inside a column, or use the plus in its header
for the full editor. Select a card to edit its notes, priority, date, tags,
assignees and links. Attach issues, pull requests or Jira items with the picker.
Use **Kanban** in issue or pull request details to open a linked task, link
an existing task or create one. One task can track an issue and the pull
request that implements it. Start a chat draft from a saved open task.

Drag a card to the insertion line, or focus it and use **Alt + arrow keys**.
Left and right move it between columns. Up and down change its position.
Use search together with a priority, tag or assignee filter to narrow the board.

## Where the board lives

The project’s node stores the tasks and board layouts. Owner connections to
that same node can open them across devices. A separate node has its own data,
even for a checkout of the same repository. Assignee names from GitHub or Jira
give no access to Ryco. Edits stay in Ryco and never change the external issue,
assignment or PR. Task changes use the task feed. While the page is visible,
layouts refresh on focus and every 12 seconds. If another device changed the
board first, reopen the editor to review its changes before retrying.

## Imports

**Import** adds a board to the node. Imported text may include private details
and can remain available after access at the source changes. When the primary
GitHub or Jira link already belongs to a project task, Ryco reuses that task
and keeps its existing details. Imported fields are a snapshot.

- **Import device boards** appears when an earlier device-only board is
  available for this checkout. Choose a board to transfer its cards to the
  node. The original stays on the device.
- **Import from Jira** previews up to 100 recently updated issues from the
  project's Jira integration. Alternatively choose a Jira REST search response
  in JSON format, up to 5 MiB and 1,000 issues. Statuses become columns.
- **Import from GitHub** opens a read-only preview. **Copy** includes all
  fetched cards, even when a temporary priority filter hides some of them.
  Links, labels and assignees become editable card fields.

## Try it locally

1. Check out the feature branch in a separate Ryco checkout. Use the Bun version in
   `package.json` and run `bun install --frozen-lockfile`. From that checkout run
   `bun run dev:desktop` (or `bun run dev` for the web app). Use the dev runner's
   displayed URL and test home, not production user data.
2. On the node you will select, check `gh auth status --hostname github.com`.
   Use an account that can already open the saved Projects view and its source
   repositories. Classic/OAuth CLI accounts need project read access
   (`read:project`); the board will not request new scopes or sign in on your behalf.
   Do not paste credentials into Ryco.
3. In **Kanban**, select your project and choose **Import → Import from GitHub**. For a project available
   on more than one node, select the intended checkout/device. Paste the saved view
   URL, not a repository URL, for example
   `https://github.com/orgs/EXAMPLE/projects/1/views/2`. User-owned views use
   `/users/USERNAME/projects/NUMBER/views/NUMBER`. Click **Open board**.
4. Check the displayed GitHub login and sync time. Use **Map custom fields** if your
   priority field is not named _Priority_ or your date field is not named _Due Date_.
   Missing values stay missing. Use the priority filter or choose priority order
   without moving cards to a different column. Open an issue or linked PR on GitHub.
5. For a live acceptance check, compare a saved view and its filter, a card with no
   priority, an empty column, an issue with and without a linked PR, and one date
   near midnight in your local timezone. On a disposable board you control, change
   a value **on GitHub** and refresh Ryco. Switch to an account without access and
   refresh; no prior cards should remain. Do not edit a production board for a test.

## What is and is not mirrored

Ryco applies the saved filter through GitHub and groups by the saved vertical
single-select field (otherwise Status). Within each column, **Source order** is
GitHub project position. Saved-view sort, hidden columns and horizontal swimlanes
are not reproduced. Ryco shows accessible live issues and pull requests; archived,
redacted and draft items are not shown. Linked PRs are GitHub's closing/manually
linked references, not guesses from mentions. Up to 25 labels, assignees and linked
PRs are returned per card. A saved view can contain at most 1,000 fetched items and
the normalized snapshot must fit 3 MiB; narrow a larger view in GitHub.

Mappings (view locator and selected field names) stay in the local client per
project and node. Preview cards are never cached to disk or served offline. Explicit copies are saved on the project’s node. Reads run
only for the node owner through its GitHub CLI. A read fails as a whole after
permission, shape, pagination, deadline or account-change errors. Reopening,
refocusing or refreshing revalidates the view. A displayed snapshot is not a
real-time permission or content feed; use **Refresh** after an external account
or permission change. The preview has no drag/drop, write-back, mobile-native surface
or arbitrary query/host input.
