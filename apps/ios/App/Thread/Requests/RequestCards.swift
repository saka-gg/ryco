import RycoDesign
import RycoRuntime
import SwiftUI

/// Everything that waits on the reader, over the composer. It takes at most 42% of the screen and
/// scrolls beyond that, so the conversation stays in sight.
struct RequestCards: View {
  let store: TopicStore<ThreadRequestsTopic>
  let screenHeight: CGFloat

  @State private var contentHeight: CGFloat = 0
  /// The card being typed into, whose answer button stays in sight over the keyboard.
  @State private var writing: String?
  @State private var visibleHeight: CGFloat = 0

  var body: some View {
    let lists = store.lists
    let isEmpty =
      lists.approvals.rows.isEmpty && lists.questions.rows.isEmpty && lists.secrets.rows.isEmpty
      && lists.userActions.rows.isEmpty && lists.proposals.rows.isEmpty
    if !isEmpty {
      ScrollViewReader { scroll in
        ScrollView {
          VStack(spacing: 0) {
            ForEach(lists.approvals.rows) { ApprovalCard(approval: $0.value) }
            ForEach(lists.questions.rows) { QuestionCard(question: $0.value) }
            ForEach(lists.secrets.rows) { SecretCard(request: $0.value, writing: $writing) }
            ForEach(lists.userActions.rows) { UserActionCard(action: $0.value) }
            ForEach(lists.proposals.rows) { ProposalCard(proposal: $0.value) }
          }
          .padding(.vertical, .ryco.x1)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .frame(height: min(contentHeight, screenHeight * 0.42))
        .accessibilityIdentifier("thread.requests")
        // The keyboard takes most of the height, a moment after the field has focus.
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { visibleHeight = $0 }
        .onChange(of: [writing ?? "", "\(visibleHeight)"]) {
          if let writing { scroll.scrollTo(CardAnswer(id: writing), anchor: .bottom) }
        }
      }
    }
    if let failure = store.failure {
      // The cards may be missing or old; what they say is still the last known.
      RycoNotice(failure.message, tone: .danger) {
        Button(store.isRetrying ? "Trying again…" : "Try again") { store.retry() }
          .buttonStyle(.rycoNotice())
          .disabled(store.isRetrying)
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x1)
    }
  }
}

/// The button that answers a card, to scroll to.
struct CardAnswer: Hashable {
  let id: String
}

/// The lines every card has in common.
struct CardTitle: View {
  let text: String
  let color: Color

  init(_ text: String, color: Color) {
    self.text = text
    self.color = color
  }

  var body: some View {
    Text(text).rycoCapsLabel().foregroundStyle(color)
      .accessibilityAddTraits(.isHeader)
  }
}

struct CardError: View {
  let text: String?

  var body: some View {
    if let text {
      Text(text).rycoFont(.footnote).foregroundStyle(.ryco.dangerForeground)
        .padding(.top, .ryco.x2)
        .accessibilityIdentifier("thread.request.error")
    }
  }
}

/// A plain answer under the main one, such as Dismiss or Decline.
struct CardPlainButton: View {
  let title: String
  let action: () -> Void

  init(_ title: String, action: @escaping () -> Void) {
    self.title = title
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Text(title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, minHeight: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .padding(.top, .ryco.x1)
  }
}
