# RycoMarkdown

Renders an agent's replies in the native iPhone app, and keeps up while they stream in. iOS 18 and
later; it also builds on macOS 15, so most tests run without a simulator.

## Use

```swift
MarkdownView(message.text, preservesLineBreaks: true)
  .markdownLinkAction { link in
    if case .file(let path, let line, _) = link { openFile(path, line) }
  }
  .markdownImageLoader { link in try await connection.data(for: link) }
```

Pass the whole text on every update. When it continues the last one, only the new part is worked
out. There is no streaming flag.

`await MarkdownView.prepare(texts, width:typography:preservesLineBreaks:)` lays replies out before
they are shown. Call it when a thread opens, with the width the views will have and
`@Environment(\.rycoTypography)`. A reply that was not prepared is laid out on the main thread the
first time it appears.

Without a link action, web addresses open through `openURL` and file links do nothing. Without an
image loader, only web addresses load.

## What it renders

Headings, paragraphs, bold, italic, strikethrough, inline code, links and bare addresses, nested
bullet, numbered and task lists, quotes, fenced and indented code, tables, images, rules, and `$skill`
labels. HTML is shown as its text, and `<br>` breaks the line. Like the Expo app, it has no math, no
diagrams and no table column alignment. Unlike it, a tapped link can lead to a workspace file.

## How it works

1. `StablePrefix` finds the part of the text nothing appended can change. `IncrementalParser` parses
   that part once and the rest on every update, into a flat list of `Element`s that know their own
   indent and quote bars.
2. `Composer` groups elements into segments (text, code, table, image, rule) on a background thread
   and compares them with what is shown. A finished segment is never touched again. A growing one
   becomes a `TextEdit` that replaces only its end, which keeps the selection.
3. `TextBlock` is a TextKit 1 stack, laid out before a text view adopts it. `FixedTextContainer` and
   `MarkdownLayoutManager` ignore the changes a text view makes while it is created, each of which
   would lay the text out again on the main thread.
4. `MarkdownContainer` knows every segment's frame and only makes views near the screen.
   `DocumentCache` keeps the layout of views that scrolled away.

TextKit objects belong to one thread at a time: a worker builds a block, hands it to the main thread
and never uses it again. Attributes must compare equal between two versions of a text, or edits
replace too much; use `RycoColorToken.sharedColor`, not `platformColor`.

## Highlighting

`Highlighting/` is a Swift port of vscode-textmate, the tokenizer inside Shiki, on the regex engine
it was written for, Oniguruma. It uses Shiki's own grammars and GitHub themes, so colors match the web
app; `GrammarTests` compares 61 languages with Shiki's output. Both appearances are resolved at once.

Running Shiki itself in JavaScriptCore was measured first. An iPhone app gets no JIT, and without one
the first 300-line TypeScript block took about 1,500 ms and later ones about 95 ms on an M5 Max. This
port took 27 ms and 9 ms.

`Scripts/sync-grammars.mjs` updates grammars and themes; `Scripts/shiki-fixtures.mjs` writes the
expected tokens.

## Tests

```sh
swift test
swift test -c release -Xswiftc -enable-testing --filter PerformanceTests
xcodebuild test -scheme RycoMarkdown -destination 'platform=macOS,variant=Mac Catalyst' CODE_SIGNING_ALLOWED=NO
```

The last one runs the same tests on UIKit without a simulator. `RenderTests` writes sample documents
to `~/Library/Caches/ryco-native/markdown-renders`; look at them after changing how something is drawn.

## Dependencies and licenses

| What                                                                      | License                 | Where                           |
| ------------------------------------------------------------------------- | ----------------------- | ------------------------------- |
| [swift-cmark](https://github.com/swiftlang/swift-cmark) 0.9.0, the parser | BSD-2-Clause, parts MIT | package dependency              |
| [Oniguruma](https://github.com/kkos/oniguruma) 6.9.10                     | BSD-2-Clause            | `Sources/COniguruma/oniguruma`  |
| [vscode-textmate](https://github.com/microsoft/vscode-textmate)           | MIT                     | ported in `Highlighting/`       |
| [Shiki](https://github.com/shikijs/shiki) 4.4.3 grammars and themes       | MIT                     | `Resources/Grammars`            |
| `@pierre/trees` file icons                                                | Apache-2.0              | `Resources/FileIcons`           |
| [T3 Code](https://github.com/pingdotgg/t3code) markdown rules             | MIT                     | by way of the Expo app's module |

Oniguruma's repository was archived in 2025. It is unmodified here except for a hand-written
`config.h`. `THIRD-PARTY-NOTICES.txt` has the notices.
