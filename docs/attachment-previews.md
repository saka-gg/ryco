# Attachment previews

Web and Electron share the attachment preview UI. PDF attachments can be opened
inside a dialog, with previous/next page, zoom, fit-to-width, and download actions.
Locally attached PDFs can also be inspected in the composer before sending.

Text, Markdown, JSON, CSV, and common source files have a UTF-8 source preview,
limited to 512 KB. HTML is shown as escaped source, not executed, except agent HTML renders
published with `ryco_html_render`, which run in a sandboxed opaque-origin frame (see
[HTML renders](user/html-renders.md)). Unknown binary
formats and Office documents remain downloadable. A missing/generic MIME type
falls back to the filename for PDF and text preview classification; an explicit
conflicting MIME type takes precedence.

PDF.js and its worker are loaded when a PDF preview is opened. Fonts, character
maps, and image decoders are bundled locally and fetched as needed. The renderer
renders one page at a time, caps canvas dimensions, cancels superseded renders,
and destroys the document when the dialog closes. Composer blob URLs are created
on demand and revoked on close or unmount. Message blobs retain their existing
message-lifetime ownership so reopening does not repeat the RPC download.

Attachment reads continue through the existing authorized RPC transport when no
preview URL is available. Direct environments retain their existing attachment
URLs. This does not add a new public asset endpoint or change download response
headers, authorization, or service-worker caching policy.

The PDF preview is currently visual: text selection, search, interactive links,
forms, and document scripting are not enabled. Password-protected and invalid
PDFs show a download fallback. The Files panel reuses the same renderer for
workspace PDFs, reading their bytes through the bounded `projects.readFileChunk`
RPC (256 KiB pieces, 32 MiB at most) and handing them to PDF.js directly, with no
URL (see [Files and chat](files-to-chat.md)). Native mobile previews are a
separate surface and are not changed by this implementation.

## Thread images: previews, tiles and 20 per message

A message carries up to 20 attachments (`PROVIDER_SEND_TURN_MAX_ATTACHMENTS`), and
50 MiB together. A thread never downloads an image's original to show it:

- **Previews.** The node makes WebP previews whose longest edge is 512 or 1024 px
  (`apps/server/src/attachmentPreview.ts`), stored beside the attachments under
  `.previews/<attachment id>/`. A direct client asks for `?preview=<size>`; Hub web
  and the phone read them through `orchestration.readAttachmentChunk` with `preview`.
  An original under 96 KiB, an animation, or a type sharp does not decode is served
  as it is, and an older node ignores the request and sends the original.
- **Made ahead, never in the way.** When a message's images are stored (a send, a
  queued follow-up, a file an agent delivers), the node starts making both sizes in
  the background (`warmChatAttachmentPreviews`): one decode per image, resized once
  to 1024 and from there to 512, one image at a time. Reads go first: a preview a
  thread is waiting for takes a slot before any made ahead, and one still waiting to
  be made ahead moves to the front when a thread asks for it. The send itself never
  waits, and what was not made ahead (a full queue, an older message) is made on first
  read, as before.
- **Tiles for many images.** From five images on, a message shows them as 112 by 84 px
  tiles, four to a row, which read the 512 preview; fewer images show large and read
  the 1024 one. Opening an image shows its original. Hub web keeps what it read for
  the session, and a kept 1024 preview also serves a tile.

Measured on 20 of Ryco's own screenshots (1206 to 2980 px wide, 6,980 KiB as stored):
the 512 previews of all twenty are 228 KiB, the 1024 previews 694 KiB, and making both
takes about 60 ms per image from one decode (92 ms as two). A worst-case 2880 by 1800
noise image (14 MiB) has a 13.5 KiB 512 preview and a 158 KiB 1024 preview. Over the
relay, a twenty-screenshot message costs a few hundred KiB to show, not its originals.

### Provider request limits

Each driver sends a turn's images inline (base64), so twenty large screenshots could
exceed what one upstream request accepts. `apps/server/src/provider/inlineAttachmentBudget.ts`
caps the inline part per driver, in message order:

| Driver                                       | Inline budget          | Upstream limit it guards                                                             |
| -------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------ |
| Claude                                       | 20 attachments, 20 MiB | Anthropic: 32 MB per request; more than 20 images lowers each image's cap to 2000 px |
| Codex                                        | 20 attachments, 32 MiB | OpenAI: 50 MB of payload per request                                                 |
| Copilot, OpenCode, Grok Build and ACP agents | as Claude              | may run an Anthropic model                                                           |

An attachment past the budget is not dropped and the send is not refused: its path
line tells the agent `(not shown inline: open it from its path)`, and the agent opens
it with its own tools. The Claude CLI already shrinks each image to Anthropic's
per-image limit; the budget covers the request as a whole.

### Drafts and queued messages across a reload

A draft's images keep their bytes in IndexedDB (`composerAttachmentBytes.ts`) and come
back after a reload. A message waiting in this tab's queue (a thread still a draft, a
node without a follow-up queue, a send waiting for its uploads) has a recovery record
(`heldSends.ts`): after a reload it goes back into its draft, with its images, unless
the thread already has it. A follow-up queued on the node keeps its images there. An
image whose stored bytes are gone (cleared or evicted browser storage) is named in a
notice instead of disappearing. Hosted Hub builds keep drafts and records in memory
only, by policy, so nothing there survives a reload.

## T3 Code comparison

Reviewed `pingdotgg/t3code` at commit
[`05d404210058d714cfef902517fc20ad66b82339`](https://github.com/pingdotgg/t3code/tree/05d404210058d714cfef902517fc20ad66b82339).

- [Web FilePreviewPanel](https://github.com/pingdotgg/t3code/blob/05d404210058d714cfef902517fc20ad66b82339/apps/web/src/components/files/FilePreviewPanel.tsx)
  opens attachment and workspace PDFs in browser frames using resolved asset
  URLs. HTML uses a sandboxed frame. Ryco uses PDF.js so the shared web/desktop
  UI does not depend on a browser's embedded PDF plugin or weaken its existing
  download-only response headers.
- [iOS FilePreview](https://github.com/pingdotgg/t3code/blob/05d404210058d714cfef902517fc20ad66b82339/apps/mobile/src/components/FilePreview.ios.tsx)
  presents and dismisses a native file-preview sheet, with an error alert.
- [Composer file classification](https://github.com/pingdotgg/t3code/blob/05d404210058d714cfef902517fc20ad66b82339/apps/web/src/components/chat/composerAttachmentFiles.ts)
  normalizes supported image MIME types from filenames when a file's MIME type
  is empty or generic, handles unsupported images explicitly, and surfaces
  capability-loss send blockers.
- [Upload queue](https://github.com/pingdotgg/t3code/blob/05d404210058d714cfef902517fc20ad66b82339/apps/web/src/lib/attachmentUploadQueue.ts)
  distinguishes draft-owned uploaded attachments from queue-owned temporary
  uploads and throttles progress updates.

## Further improvements identified

1. **Native previews:** Ryco's native generic file row currently opens the share
   flow. A native file-preview sheet would let users read PDFs and supported
   Office documents in the app. Keep reads and authorization in client-runtime.
2. **MIME normalization on upload:** handle supported images dragged from apps
   that supply empty/generic MIME types. Preview classification alone does not
   correct provider routing, image sizing, or image upload validation.
3. **Restore composer previews:** uploaded drafts restored without local bytes
   currently have tokens but cannot preview until sent. Add an authorized read
   for draft-owned uploads with token-expiry handling; do not persist file bytes
   or reuse expired upload credentials.
4. **Upload cancellation:** the current transfer adapter has no abort signal.
   Removing a row invalidates its result but does not abort the transfer. Since
   the queue is already sequential, a removed large upload can delay the next
   file until its transfer settles. Propagate cancellation while preserving
   other drafts' uploads.
5. **PDF accessibility and navigation:** add a text layer, search, and page jump
   for long documents. Partly done: the Files panel now reuses the renderer for
   workspace PDFs over the chunked `projects.readFileChunk` read; the text layer,
   search and page jump are still open.

Upload progress, retry, size/count limits, and expired-token send blockers already
exist in Ryco; they should be extended rather than replaced.
