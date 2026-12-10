# Copying tables from messages

Tables in messages and plans (the shared web/Electron `ChatMarkdown` renderer) show a **Copy
table** button in their top corner while the pointer is over the table or focus is inside it. Its
menu copies the table in one of five formats:

| Menu item                | Clipboard                    | What you get                                                                                                                                 |
| ------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copy as Markdown**     | `text/plain`                 | A GFM pipe table that keeps inline formatting, links, code spans and column alignment, with escaped pipes. It parses back to the same table. |
| **Copy as TSV**          | `text/plain`                 | Tab-separated cell text, one line per row, the header first. Pastes into a spreadsheet as cells.                                             |
| **Copy as aligned text** | `text/plain`                 | Cell text in monospace columns, two spaces apart, aligned like the table, with a dashed rule under the header.                               |
| **Copy as HTML**         | `text/html` and `text/plain` | A `<table>` with inline styles that pastes as a table into mail and documents. Plain-text targets get the aligned text.                      |
| **Copy as PNG**          | `image/png`                  | An image of the table drawn in the current theme's fonts and colors, at twice the screen's resolution or more.                               |

Columns of the Markdown and aligned-text formats line up in a monospace font: East Asian wide and
fullwidth characters and emoji count as two columns, combining marks and zero-width characters as
none (`apps/web/src/lib/textDisplayWidth.ts`).

The HTML table escapes all cell text and keeps only bold, italic, strikethrough, code spans and
`http`, `https` and `mailto` links. Other links (file paths, thread links) become their text, and
images become their alt text, so a pasted table never loads remote images. The image draws each
cell's text with the rendered table's fonts, colors, borders and padding; inline formatting such as
code spans and links appears as plain text, and cells wider than 480 CSS pixels wrap.

## Clipboard access

Every format is written with `navigator.clipboard.write` and a `ClipboardItem` whose entries are
promises, started while the click is still being handled. Safari only allows clipboard writes then,
and the formats are produced afterwards. Browsers without `ClipboardItem` get the plain text of the
text formats and of the HTML format through `writeText`; they cannot copy the image.

When the copy fails, a toast **Failed to copy table** says why: "Clipboard API unavailable." where
the page has no clipboard (an insecure origin), a hint to allow clipboard access when the browser
refused it, or the browser's own error otherwise. The button shows **Copied** after a successful
copy.

## Loading

The formatters and the image renderer (`markdownTableCopy.ts`, `markdownTableImage.ts`,
`textDisplayWidth.ts`) load on first use. Opening the menu starts loading them, so they are usually
ready by the time a format is picked. They are not part of the boot bundle or the chat route's
chunk.

The frozen web phone presentation and native mobile show no copy button.
