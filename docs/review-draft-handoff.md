# Continue a pull request review on another device

You can move a work in progress between the desktop, web app and native app.
Both devices need owner access to the same Ryco machine and project checkout.
The machine must be able to verify the open pull request and the account that
can review it. The checkout must match the project's workspace root on that
machine. Opening a similarly named checkout on another machine does not
give access to the copy.

1. On the first device, open **Review** and choose **Transfer draft**. Ryco
   checks for a copy on the machine. Only the copy's status and metadata come
   back at this point.
2. Check the account, pull request number and commit. Choose **Save to machine**.
   If a copy already exists, confirm that you want to replace it.
3. On the other device, open the same pull request and choose **Review** →
   **Transfer draft** → **Load here**. If you have local edits, Ryco asks
   before replacing them. Cancel to keep them.
4. Read the summary, verdict and pending comments. Edit them as needed. A
   transfer never posts a review. To publish, use **Submit review** on web
   or desktop, or **Submit** in the phone review sheet. On native, confirming
   **Approve** can also send the draft summary and current line comments.
   Existing pending comments on the host may be submitted with the review.

## What stays on the machine

The copy contains the summary, chosen verdict and pending comments with their
file or line locations. Later edits stay on the device until you save again.
All owner sessions on that machine with the same verified review account and
checkout can access the copy. A load or submission leaves the copy available.
Use **Remove copy** to delete it for all devices. **Discard local** affects
only the draft on that device.

The Ryco server holds up to 50 copies in memory, one per checkout, project,
review and account. A copy expires 24 hours after the last save or when the
server restarts. Each copy can include up to 100 comments and 128 KiB of
serialized data. The summary and each comment are limited to 65,536 characters.
Changing devices does not move your checkout or cache pull request content.

The device remembers the checkout and reviewer when you start writing. If
either changes, the draft stays hidden until the original identity is verified.
For older drafts saved before Ryco recorded that identity, check the text and
account first. Choose **Use draft with this account** on web or desktop, or
**Use draft for this review** on native, to enable editing, transfer and
submission. This step keeps the draft local.

Ryco compares the PR URL and number, reviewer, source commit and target branch.
It also compares the target commit when the host supplies it. With only a
branch name, a target update under the same name may not be detectable.
Azure DevOps and Bitbucket can return identical display names for different
people. The node must provide a stable account ID for those reviews. If a
reviewer cannot be confirmed, refresh with the intended account before editing.

Direct browser tabs and desktop windows on the same origin share local drafts.
They take turns updating storage and reread the saved record under a lock.
If two windows edit the same draft concurrently, the first save wins. Open
**Show my unsaved text** in the other window to copy your changes. The recovery
copy stays in that window. It disappears when you dismiss it, discard the
draft, reload or close the window. A deletion or account change takes priority.

If saving fails, copy any edits before closing the window. Hosted web drafts
stay in tab memory until you explicitly transfer them. A reload can lose
text that exists only in that tab.

## When something changes

- **Another device saved or removed a copy.** Choose **Check again** to see
  the current version. Ryco leaves your local edits intact.
- **The head or base changed.** Refresh the pull request. An older copy can be
  deleted or replaced. Ryco blocks loading it onto the new revision. A draft
  you already loaded stays tied to the original account and revision. Preserve
  any text you need before discarding it and reviewing the new revision.
- **The connection, account or access changed.** Reconnect and refresh. Check
  the account shown in the transfer panel before continuing. A disconnected
  device cannot retrieve a copy. If the machine stopped while saving, check
  for the copy again.
