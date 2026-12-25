import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

/// What an agent wrote. Every markdown text on this screen goes through here, so another renderer
/// is a change to this file.
struct ThreadText: View {
  let text: String

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(ThreadFeedModel.self) private var feed
  @Environment(\.openURL) private var openURL

  init(_ text: String) { self.text = text }

  var body: some View {
    let (actions, router, openURL) = (actions, router, openURL)
    MarkdownView(text, preservesLineBreaks: true)
      .markdownLinkAction { link in
        switch link {
        case .url(let url):
          // An agent can link to anything; only the web leaves the app.
          if ["http", "https"].contains(url.scheme?.lowercased()) { openURL(url) }
        case .file(let path, let line, _):
          router.open(
            ThreadFileRoute(
              environmentId: actions.environmentId, threadId: actions.threadId, path: path,
              line: line.map(String.init)))
        }
      }
      .markdownHighlight(feed.findPattern)
      .markdownImageLoader { link, asked in try await actions.image(link, asked: asked) }
  }

  /// Lays out replies that will be scrolled to soon. `width` is the list's.
  static func prepare(_ texts: [String], width: CGFloat, typography: RycoTypography) async {
    await MarkdownView.prepare(
      texts, width: width - 2 * (MessageRow.inset + MessageRow.replyInset), typography: typography,
      preservesLineBreaks: true)
  }
}
