import RycoDesign
import SwiftUI

/// Renders markdown in Ryco's style and keeps up while the text grows.
///
///     MarkdownView(message.text, preservesLineBreaks: true)
///       .markdownLinkAction { link in open(link) }
///       .markdownImageLoader { link, _ in .data(try await connection.data(for: link)) }
///
/// Pass the whole text each time: when it continues the last one, only what is new is worked out,
/// off the main thread. The view takes the width it is given and is as tall as its text.
public struct MarkdownView: View {
  @Environment(\.rycoTypography) private var typography
  @Environment(\.markdownWrapsCode) private var wrapsCode
  @Environment(\.markdownLinkAction) private var linkAction
  @Environment(\.markdownImageLoader) private var imageLoader
  @Environment(\.markdownHighlight) private var highlight
  @Environment(\.markdownMatchAction) private var matchAction
  @Environment(\.markdownIsKept) private var isKept
  @Environment(\.openURL) private var openURL
  @State private var revision = Revision()

  private let text: String
  private let preservesLineBreaks: Bool
  private let skills: [MarkdownSkill]

  /// - Parameters:
  ///   - preservesLineBreaks: whether a line break inside a paragraph breaks the line, as in chat,
  ///     instead of reading as a space.
  ///   - skills: the skills whose `$name` is shown as a label.
  public init(_ text: String, preservesLineBreaks: Bool = false, skills: [MarkdownSkill] = []) {
    self.text = text
    self.preservesLineBreaks = preservesLineBreaks
    self.skills = skills
  }

  public var body: some View {
    MarkdownRepresentable(
      source: MarkdownSource(
        text: text, preservesLineBreaks: preservesLineBreaks, skills: skills,
        typography: typography, wrapsCode: wrapsCode),
      actions: MarkdownActions(
        open: { link in
          if let linkAction {
            linkAction.open(link)
          } else if case .url(let url) = link {
            openURL(url)
          }
        }, loadImage: imageLoader.load, isKept: isKept),
      highlight: highlight, showMatch: matchAction?.show,
      revision: revision, revisionNumber: revision.number)
  }

  /// Lays out texts that will be shown soon, off the main thread, so that scrolling to them costs
  /// next to nothing. Call it for a thread's replies when it opens.
  ///
  /// - Parameters:
  ///   - width: the width the views will have.
  ///   - wrapsCode: as in the views' environment.
  @MainActor
  public static func prepare(
    _ texts: [String], width: CGFloat, typography: RycoTypography,
    preservesLineBreaks: Bool = false, skills: [MarkdownSkill] = [], wrapsCode: Bool = false
  ) async {
    Highlighter.shared.warmUp()
    for text in texts {
      if Task.isCancelled { return }
      let source = MarkdownSource(
        text: text, preservesLineBreaks: preservesLineBreaks, skills: skills,
        typography: typography, wrapsCode: wrapsCode)
      let input = source.input(width: width)
      if DocumentCache.shared.contains(input) { continue }
      let document = MarkdownDocument()
      document.prepare(input)
      await document.settle()
      DocumentCache.shared.put(document)
    }
  }
}

/// Tells SwiftUI that the content's height may have changed.
@MainActor @Observable
final class Revision {
  var number = 0
}

struct MarkdownSource: Equatable {
  var text: String
  var preservesLineBreaks: Bool
  var skills: [MarkdownSkill]
  var typography: RycoTypography
  var wrapsCode = false

  func input(width: CGFloat) -> Composer.Input {
    Composer.Input(
      text: text, preservesLineBreaks: preservesLineBreaks, skills: skills, width: width,
      sheet: .of(typography, wrapsCode: wrapsCode))
  }
}

/// What became of an image in markdown.
public enum MarkdownImage: Sendable {
  /// Its bytes. The view decodes them off the main thread at the size it needs.
  case data(Data)
  /// It is only loaded once the reader taps it; `label` says so in its place.
  case ask(label: String)
}

/// Finds an image. `asked` is true once the reader tapped it.
public typealias MarkdownImageLoader =
  @Sendable (_ link: MarkdownLink, _ asked: Bool) async throws -> MarkdownImage

struct MarkdownActions {
  var open: @MainActor (MarkdownLink) -> Void
  var loadImage: MarkdownImageLoader
  /// Whether the document stays in memory once its view is gone.
  var isKept = true
}

private struct LinkAction: Sendable {
  var open: @MainActor @Sendable (MarkdownLink) -> Void
}

private struct MatchAction: Sendable {
  var show: MarkdownMatchAction
}

private struct ImageLoader: Sendable {
  /// The text is not the reader's, so nothing is fetched unless the app says how.
  var load: MarkdownImageLoader = { _, _ in throw URLError(.unsupportedURL) }
}

extension EnvironmentValues {
  @Entry fileprivate var markdownLinkAction: LinkAction?
  @Entry fileprivate var markdownImageLoader = ImageLoader()
  @Entry fileprivate var markdownIsKept = true
  @Entry fileprivate var markdownHighlight: MarkdownHighlight?
  @Entry fileprivate var markdownMatchAction: MatchAction?
}

extension EnvironmentValues {
  /// Whether long lines of code go on in the next line instead of scrolling sideways.
  @Entry public var markdownWrapsCode = false
}

extension View {
  /// Wraps the long lines of code blocks, or lets them scroll sideways.
  public func markdownWrapsCode(_ wraps: Bool) -> some View {
    environment(\.markdownWrapsCode, wraps)
  }

  /// Decides what a tapped link does. Without it, web addresses open as links do elsewhere in the
  /// app and file links do nothing.
  public func markdownLinkAction(
    _ action: @escaping @MainActor @Sendable (MarkdownLink) -> Void
  ) -> some View {
    environment(\.markdownLinkAction, LinkAction(open: action))
  }

  /// Loads the images in markdown, which may be files on the user's machine. Without it, none
  /// loads.
  public func markdownImageLoader(_ loader: @escaping MarkdownImageLoader) -> some View {
    environment(\.markdownImageLoader, ImageLoader(load: loader))
  }

  /// Marks what a search found in the text.
  ///
  /// - Parameter onShow: called with the place of the match the reader is at whenever that
  ///   changes, for the app to scroll to. The view itself scrolls sideways to it, in code and
  ///   tables.
  public func markdownHighlight(
    _ highlight: MarkdownHighlight?, onShow: (MarkdownMatchAction)? = nil
  ) -> some View {
    environment(\.markdownHighlight, highlight)
      .environment(\.markdownMatchAction, onShow.map { MatchAction(show: $0) })
  }

  /// Without it, a text that was laid out stays in memory for a while, to be shown again at once.
  public func markdownIsKept(_ isKept: Bool) -> some View {
    environment(\.markdownIsKept, isKept)
  }
}

private struct MarkdownRepresentable {
  let source: MarkdownSource
  let actions: MarkdownActions
  let highlight: MarkdownHighlight?
  let showMatch: MarkdownMatchAction?
  let revision: Revision
  /// Only here so that a new number makes SwiftUI ask for the size again.
  let revisionNumber: Int

  @MainActor
  func makeView() -> MarkdownContainer {
    let view = MarkdownContainer()
    view.onResize = { [weak revision] in revision?.number += 1 }
    return view
  }

  @MainActor
  func update(_ view: MarkdownContainer) {
    view.actions = actions
    view.showMatch = showMatch
    view.highlight = highlight
    view.show(source)
  }
}

#if canImport(UIKit)
  extension MarkdownRepresentable: UIViewRepresentable {
    func makeUIView(context: Context) -> MarkdownContainer { makeView() }
    func updateUIView(_ view: MarkdownContainer, context: Context) { update(view) }
    func sizeThatFits(
      _ proposal: ProposedViewSize, uiView: MarkdownContainer, context: Context
    ) -> CGSize? { uiView.size(for: proposal) }
    static func dismantleUIView(_ view: MarkdownContainer, coordinator: ()) { view.close() }
  }
#else
  extension MarkdownRepresentable: NSViewRepresentable {
    func makeNSView(context: Context) -> MarkdownContainer { makeView() }
    func updateNSView(_ view: MarkdownContainer, context: Context) { update(view) }
    func sizeThatFits(
      _ proposal: ProposedViewSize, nsView: MarkdownContainer, context: Context
    ) -> CGSize? { nsView.size(for: proposal) }
    static func dismantleNSView(_ view: MarkdownContainer, coordinator: ()) { view.close() }
  }
#endif
