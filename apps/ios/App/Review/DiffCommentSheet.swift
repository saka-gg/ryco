import RycoDesign
import RycoRuntime
import SwiftUI

/// Lines somebody has something to say about to the agent.
struct DiffComment: Identifiable {
  let id = UUID()
  let file: String
  let from: DiffAnchor
  let to: DiffAnchor
  let label: String
  let kinds: String
  let text: String
}

/// What to say about the lines; it goes into a message, which nothing sends by itself.
struct DiffCommentSheet: View {
  let comment: DiffComment
  let words: ReviewCommentForm
  /// Closes the sheet when it worked.
  let add: (String) async -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var isAdding = false
  @FocusState private var isWriting: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  private var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x4) {
          Text(words.note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          DiffQuote(label: comment.label, kinds: comment.kinds, text: comment.text)
          RycoTextField(words.prompt, text: $text, axis: .vertical)
            .focused($isWriting)
            .accessibilityIdentifier("diff.comment.text")
          // Over the keyboard it would hide what is being written.
          if textSize.isAccessibilitySize { addButton }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x4)
      }
      .scrollDismissesKeyboard(.interactively)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if !textSize.isAccessibilitySize {
          addButton
            .padding(.horizontal, .ryco.listInset)
            .padding(.vertical, .ryco.x2)
            .background(.ryco.screen)
        }
      }
      .screenBackground()
      .navigationTitle(words.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.cancel) { dismiss() } }
      .tint(.ryco.foreground)
    }
    .interactiveDismissDisabled(!isEmpty)
    .onAppear { isWriting = true }
  }

  private var addButton: some View {
    Button {
      isAdding = true
      Task {
        await add(text)
        isAdding = false
      }
    } label: {
      Text(words.add).multilineTextAlignment(.center).frame(maxWidth: .infinity)
    }
    .buttonStyle(.rycoPrimary(.large))
    .disabled(isEmpty || isAdding)
    .accessibilityIdentifier("diff.comment.add")
  }
}
