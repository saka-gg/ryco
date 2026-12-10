# HTML renders

Agents can answer with a page instead of only text: a chart, table, diagram, image collage, or UI
mockup. Ask for one ("show this as a chart", "make a collage of these screenshots") and the agent
builds a self-contained HTML page, which appears in the thread above its written reply. Pages show
on web, desktop, and the mobile app.

## Requirements

HTML renders are part of [Agent Control](../agent-control.md). Turn on **Enable Agent Control**
under **Settings → Agent Control**. Ryco then offers two private tools to the provider sessions it
starts (Codex, Claude, GitHub Copilot, and Cursor):

- `ryco_html_preview` renders a page in Ryco's own headless browser and returns a screenshot, the
  height the page needs, and its console output, so the agent can check its work.
- `ryco_html_render` shows the finished page in the thread.

Both work only during the agent's own turn in its own thread. OpenCode and Grok sessions do not
receive Agent Control tools, and standalone integrations never see these two tools.

## How pages look

Pages use your current theme, including custom themes, and follow light and dark mode as you
switch, even a page that reloads itself. A page sits on the thread's background and is as wide as
the reply column; Ryco fits the frame to the page's height at your window's width, so most pages
show without scrolling. Pages published by an earlier Ryco version get the current theme handling
each time they load; the stored page itself is not changed.

## Opening a page

On web and desktop, hover a page to show the expand button in its top-right corner (touch screens
always show it). It opens the page full size in a tab of the workspace panel on the right, with the
page's title, a **Source** toggle for the agent's HTML, and **Download** for the page as an `.html`
file; close it with the tab's ×. The tab belongs to the thread: switch threads and back, and it is
still there.
Keys you press inside the page, Escape included, stay with the page.

When a turn has pages and a written reply, the reply ends with a small card for each page: a
thumbnail of the page's top in your current light or dark mode, its title, and **Open**, which opens
the page the same way. A page Ryco could not take a thumbnail of, such as one published before its
preview browser was installed, shows an icon instead. A turn that is only pages has no cards; it
already ends with them.

## Answering from a page

A page can offer choices or a short form and send your answer back to the thread. When you click
its send button, Ryco opens a small confirmation of its own, outside the page, with the page's title
on one short line and, in a box of its own, the exact text it would send, with its number of lines
and characters. **Send** turns on after a moment (each click, tap or key press while it waits starts the
wait over) and once you have scrolled to the end of the text; it posts the text to the thread as
your message. **Cancel**, Escape, or leaving the thread sends nothing, and the page can tell you so.
After a confirmation closes, the page can ask again only once you click or tab back into it, and
after a Cancel it waits a few seconds (longer after each Cancel in a row).
The message goes through the thread's queue like one you typed: it waits behind a running turn, a
paused queue, or a node that is not connected yet, and on a node that keeps queues itself it is
queued there. It never touches your draft. On web and desktop it goes with the model and modes
the composer would send now; in the mobile app, with the thread's own.

This works for a page the thread's own agent published, wherever it shows: inline, full size from
the page or its card, and in the workspace panel's page tab, on web, desktop, and the mobile app
(where the confirmation is the app's own dialog on iOS and Android). A
page handed over from another thread, the web app's phone layout, a downloaded page, and the
agent's own previews cannot send. A page sends only right after you click, tap, or press a key in
it, at most one request a second and one confirmation at a time. It sends text only: up to 1,000
characters and 20 lines, with no invisible characters (the Braille blank and the Hangul fillers
included), letters buried under stacked accents, long runs of blank space or blank lines, slash
commands, thread mentions, or quotes. For agents, the page calls `ryco.send(text)`; its Promise resolves once the
message is queued and rejects with a reason the page can show.

## The Artifacts tab

On web and desktop, **Artifacts** in the workspace panel's launcher (the **+** in its tab bar)
lists everything the agent published in the thread, newest first: its pages, as thumbnail cards,
and the files it attached. Your own uploads are not listed. A page opens full size in its tab, as
above; a file opens the way the thread shows it (click to load it, then preview or download it).
**Show in thread** scrolls the conversation to the message that carries the artifact and highlights
it, loading that part of the thread if it is further back. In a long thread, Ryco reads the
artifacts further back than the loaded part of the conversation on its own, in batches, so the list
does not depend on how far you scrolled; **Show earlier artifacts** reads the next batch.

Artifacts also travel between threads. Ask the agent to delegate work on one ("research in a new
Ryco thread how we could improve this mockup with a denser layout") and it can hand the page over:
the new thread starts with a copy attached to its first message, so its agent can read and build on
it. When such a task reports back, copies of the pages and files it published come back with its
result. Either way the copy is listed in the receiving thread's Artifacts tab with **From** and the
thread it came from, which opens that thread. On a message, a handed-over page shows as its card;
**Open** shows it full size. See [Agent Control](../agent-control.md#handing-over-artifacts).

The web app's phone layout has no workspace panel and no expand button; there a page's card opens
the page in a full-size view. The mobile app always shows the expand button, and the button and the
cards open the page full screen, with the agent's source; on iOS, **Share** sends the page as an
`.html` file (Android has no Share for pages yet).

## Safety

A page is agent output, not part of Ryco. It runs in a sandboxed frame with an opaque origin: its
scripts run, but it cannot reach Ryco, your session, cookies, or the rest of the app, open windows,
show dialogs, or navigate the thread. Links you click in a page open in your browser. The only
thing a page can ask Ryco for besides opening a link is to send a message, and only as described in
[Answering from a page](#answering-from-a-page): you see and confirm every message in Ryco's own
confirmation, it goes only to the thread the page belongs to, and it is an ordinary message of
yours. A page can never answer an approval or a question, start another thread, or use any other
part of Ryco. Page titles show as one line, without hidden characters. Known limits: a page can
still word a misleading title or options; anything a page embeds (an iframe from a CDN) is trusted
like the page; and a page that navigates its own frame to another address keeps its permission to
ask, so that page can ask too, still only after your click in it and your confirmation. Ryco never
serves a page from its own address; clients read the stored bytes and show them in the sandbox, and
the attachment download stays an inert file. Anyone who can read the thread, including a device
paired as a client, can open its pages.

Pages can load public resources such as a chart library from a CDN; use https, since readers on
an HTTPS connection block plain-http scripts and styles. The sandbox also means a page has no
storage: `localStorage`, `sessionStorage`, cookies and opening an IndexedDB database throw, for
readers and in previews alike.

## MCP apps

An MCP server you add to a provider can ship its own interface for a tool, following the
[MCP Apps](https://modelcontextprotocol.io/extensions/apps) extension: the tool names a `ui://`
page, and when the agent calls it, Ryco shows that page in the thread, under a caption naming the
server and tool ("App from weather · show_weather"). This works in Claude sessions whose Claude
Code supports MCP tool UIs; other providers show the tool call as before. Agent Control does not
need to be on. Ryco stores the page together with the call's input and result when the call
finishes, so the app shows the same thing every time the thread loads, also once the server is
gone.

An app runs in the same sandbox as a page, with an opaque origin and no access to Ryco, your
session, or its cookies, and stricter rules on top:

- It reaches only the network origins its server declared for it, and no other address, Ryco's own
  included. Without a declaration it has no network at all.
- It gets no camera, microphone, location or clipboard permission.
- It can ask Ryco only for what MCP Apps defines and Ryco supports: its tool's input and result,
  the theme, its height, opening a link (which opens in your browser after your click in the app),
  and sending a message, which works like a page's, with your confirmation each time, and only from
  an app the thread's own agent called. It always shows inline.
- It can call its own server's tools and read the server's `ui://` resources, while the thread's
  session runs, and only its own server. Nothing else: only tools the server marks as callable by
  apps. Each call follows the thread's access mode as the agent's own call would: where the agent
  would be asked, you get the approval card with "Requested by the app …"; where the mode
  forbids it, the app is refused. Reading a resource asks unless the thread runs in Full access
  or Auto. Each call shows in the work log. See [MCP apps calling their own server](../mcp-apps.md).
- An app that navigates away from its own page is stopped; **Reload app** starts it again.

On the mobile app, an MCP app shows as a file for now.

## Local images

Agents can place local images in a page by absolute file path. Ryco embeds them when the page is
published, so the page keeps working after the original files move or are deleted. Only images
inside the thread's workspace or worktree and the system temp directory are embedded, and only real
image files: at most 10 MiB each and 25 MiB for the whole page. A path outside those folders, even
through a symbolic link, is refused, and so are hard-linked files; the agent is told why and can
copy such a file into the temp directory first.

## Storage

A published page is stored like a file the agent delivered: as an attachment on its own message in
that turn. It counts toward the turn's attachment budget (20 attachments, 50 MiB). Deleting the
thread, or reverting past the turn, deletes its pages. A page's HTML is at most 512,000 characters.
Its thumbnails are small images (under 36 KB each) kept with the attachment. Tool calls in the work
log show the page title or the preview's width and mode, never the page's markup.

## The preview browser

Previews use a small headless browser that Ryco keeps for itself; it never uses a browser you
installed. The first preview on a machine downloads it once (about 100 MB, verified against a pinned
checksum) into Ryco's data folder under `tools/chrome-headless-shell`, so that preview can take a
minute and the agent is told to try again shortly. A download that is cut off, by a lost connection
or by quitting Ryco, picks up where it stopped on the next try. Publishing never waits for the
download: pages publish without it, and Ryco measures their height and takes their card thumbnails
(in its default dark and light themes) only once the browser is installed, spending at most a few
seconds on each page.

The preview browser reaches only public internet addresses, never this machine or your local
network. Chrome's sandbox stays on; operators running Ryco as root in a container can set
`RYCO_HTML_PREVIEW_NO_SANDBOX=1` to turn it off for previews.
