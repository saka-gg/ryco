import RycoDesign
import RycoRuntime
import SwiftUI
import UIKit

/// What is written in a field of a form. The text view keeps it up to date and takes text back only
/// from `show`: a redraw that is late by a letter must not undo it.
@MainActor @Observable final class PullRequestWriting {
  fileprivate(set) var text = ""
  /// In UTF-16 units, as UIKit and JavaScript count.
  @ObservationIgnored fileprivate(set) var cursor = 0
  /// Counts the texts that did not come from the view.
  fileprivate private(set) var shown = 0

  func show(_ text: String, cursor: Int? = nil) {
    self.text = text
    self.cursor = min(cursor ?? .max, text.utf16.count)
    shown += 1
  }
}

/// Text with people after `@` and issues after `#`.
struct PullRequestTextEditor: View {
  let prompt: String
  let writing: PullRequestWriting
  let viewId: String
  let completes: Bool
  let startsWriting: Bool

  @Environment(RycoCore.self) private var core
  @State private var suggestions: [PullRequestsSuggestion] = []
  /// The text the suggestions were made for: each of them is all of it.
  @State private var suggestedFor = ""
  @State private var completing: Task<Void, Never>?

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if !suggestions.isEmpty { suggestionBar }
      PlainTextView(
        writing: writing, label: prompt, identifier: "pullrequest.sheet.text",
        startsWriting: startsWriting, lines: 8
      )
        .overlay(alignment: .topLeading) {
          if writing.text.isEmpty {
            Text(prompt).foregroundStyle(.ryco.placeholder).allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
        .rycoInputSurface()
    }
    .onChange(of: writing.text) { if completes { complete() } }
    .onDisappear { completing?.cancel() }
  }

  private var suggestionBar: some View {
    ScrollView(.horizontal) {
      HStack(spacing: .ryco.x1_5) {
        ForEach(suggestions, id: \.id) { suggestion in
          Button {
            guard writing.text == suggestedFor else { return }
            writing.show(suggestion.text, cursor: suggestion.cursor)
            suggestions = []
          } label: {
            VStack(alignment: .leading, spacing: 0) {
              Text(suggestion.title).rycoFont(.label, .bold).foregroundStyle(.ryco.foreground)
              if let detail = suggestion.detail {
                Text(detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
              }
            }
            .lineLimit(1)
            .padding(.horizontal, .ryco.x3)
            .padding(.vertical, .ryco.x1_5)
            .frame(maxWidth: 256, minHeight: .ryco.touchTarget, alignment: .leading)
            .background(.ryco.subtle, in: .ryco(.control))
          }
          .buttonStyle(.rycoPress)
          .accessibilityLabel(suggestion.accessibilityLabel)
        }
      }
    }
    .scrollIndicators(.hidden)
  }

  private func complete() {
    completing?.cancel()
    let (text, cursor) = (writing.text, writing.cursor)
    completing = Task {
      // Suggestions are a help; without them the text is written all the same.
      let answer = try? await core.run(
        PullRequestsCompleteCommand(viewId: viewId, text: text, cursor: cursor))
      if Task.isCancelled { return }
      suggestions = answer?.suggestions ?? []
      suggestedFor = text
    }
  }
}

/// One line of text that wraps instead of scrolling sideways.
struct PullRequestTitleEditor: View {
  let writing: PullRequestWriting
  let label: String

  var body: some View {
    PlainTextView(
      writing: writing, label: label, identifier: "pullrequest.sheet.title",
      startsWriting: false, lines: 1
    )
    .rycoInputSurface()
  }
}

private final class WritingTextView: UITextView {
  var startsWriting = false

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard startsWriting, window != nil else { return }
    startsWriting = false
    becomeFirstResponder()
  }
}

/// UIKit's text view, as tall as its text. SwiftUI's field drops letters typed while the core's
/// answer to the ones before redraws the form.
private struct PlainTextView: UIViewRepresentable {
  let writing: PullRequestWriting
  let label: String
  let identifier: String
  let startsWriting: Bool
  /// How tall it is without text; a single line takes no line breaks.
  let lines: Int

  @Environment(\.rycoTypography) private var typography
  @Environment(\.isEnabled) private var isEnabled

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let view = WritingTextView()
    view.startsWriting = startsWriting
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.textColor = UIColor(.ryco.foreground)
    view.tintColor = UIColor(.ryco.foreground)
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.isScrollEnabled = false
    view.accessibilityIdentifier = identifier
    if lines == 1 { view.returnKeyType = .done }
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    context.coordinator.parent = self
    let size = typography.fontSize(.body)
    if view.font?.pointSize != size {
      view.font = UIFont(name: "DMSans-Regular", size: size) ?? .systemFont(ofSize: size)
    }
    view.accessibilityLabel = label
    view.isEditable = isEnabled
    guard context.coordinator.shown != writing.shown else { return }
    context.coordinator.shown = writing.shown
    let cursor = writing.cursor
    view.text = writing.text
    view.selectedRange = NSRange(location: cursor, length: 0)
    writing.cursor = cursor
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width < .infinity else { return nil }
    let content = uiView.sizeThatFits(CGSize(width: width, height: .infinity)).height
    return CGSize(width: width, height: max(ceil(content), typography.fontSize(.body) * CGFloat(lines)))
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate {
    var parent: PlainTextView
    var shown = -1

    init(_ parent: PlainTextView) { self.parent = parent }

    func textView(
      _ view: UITextView, shouldChangeTextIn range: NSRange, replacementText added: String
    ) -> Bool {
      guard parent.lines == 1, added.contains(where: \.isNewline) else { return true }
      if added == "\n" {
        view.resignFirstResponder()
      } else if let start = view.position(from: view.beginningOfDocument, offset: range.location),
        let end = view.position(from: start, offset: range.length),
        let selection = view.textRange(from: start, to: end)
      {
        // Pasted lines become one.
        view.replace(
          selection, withText: added.split(whereSeparator: \.isNewline).joined(separator: " "))
      }
      return false
    }

    func textViewDidChange(_ view: UITextView) {
      parent.writing.cursor = NSMaxRange(view.selectedRange)
      parent.writing.text = view.text
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      parent.writing.cursor = NSMaxRange(view.selectedRange)
    }
  }
}
