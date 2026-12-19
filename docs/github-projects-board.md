# GitHub Projects board in Ryco

This is a read-only GitHub.com Projects v2 view in the desktop/web **Projects** page.
It is not the local Tasks board. Connecting a view never imports or changes tasks,
issues, pull requests, priorities or dates.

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
3. In **Projects**, select your project and open **Board**. For a project available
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
project and node. Card content is not cached to disk or served offline. Reads run
only for the node owner through its GitHub CLI. A read fails as a whole after
permission, shape, pagination, deadline or account-change errors. Reopening,
refocusing or refreshing revalidates the view. A displayed snapshot is not a
real-time permission or content feed; use **Refresh** after an external account
or permission change. There is no drag/drop, write-back, mobile-native surface
or arbitrary query/host input.
