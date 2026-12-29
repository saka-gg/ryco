import RycoDesign
import RycoRuntime
import SwiftUI

/// Everything that waits on the reader, over the composer. It takes at most 42% of the screen and
/// scrolls beyond that, so the conversation stays in sight.
struct RequestCards: View {
  let store: TopicStore<ThreadRequestsTopic>
  let screenHeight: CGFloat

  @Environment(Router.self) private var router
  @Environment(ThreadActions.self) private var actions

  @State private var contentHeight: CGFloat = 0
  /// The card being typed into, whose answer button stays in sight over the keyboard.
  @State private var writing: String?
  @State private var visibleHeight: CGFloat = 0

  private func showTerminal(_ terminalId: String) {
    router.open(
      ThreadTerminalRoute(
        environmentId: actions.environmentId, threadId: actions.threadId, terminalId: terminalId))
  }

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
            ForEach(lists.userActions.rows) { UserActionCard(action: $0.value, showTerminal: showTerminal) }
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

/// What the reader is asked to agree to, never cut: whole up to a height that leaves the answers in
/// sight, and beyond that in a box that scrolls and says how much is still below.
struct CardFullText<Styled: View>: View {
  let text: String
  @ViewBuilder let style: (Text) -> Styled

  @Environment(\.rycoTypography) private var typography
  @State private var height: CGFloat = 0
  /// How much of the text is under the lower edge.
  @State private var below: CGFloat = 0

  /// Seven lines.
  private var maximum: CGFloat { 7 * typography.fontSize(.footnote) * 1.5 }
  private var scrolls: Bool { height > maximum + 1 }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ScrollView {
        style(Text(text))
          .foregroundStyle(.ryco.foregroundMuted)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .onScrollGeometryChange(for: CGFloat.self) {
        $0.contentSize.height - $0.visibleRect.maxY
      } action: { below = $1 }
      .frame(height: min(height, maximum))
      // Fades out where it goes on.
      .mask {
        VStack(spacing: 0) {
          Color.black
          LinearGradient(
            colors: [.black, .black.opacity(hidesText ? 0.1 : 1)], startPoint: .top, endPoint: .bottom
          )
          .frame(height: 24)
        }
      }
      if scrolls {
        // Keeps its place at the end, so the buttons do not jump under a finger.
        HStack(spacing: .ryco.x1) {
          RycoSymbol(hidesText ? "chevron.down" : "checkmark", size: 10, weight: .semibold)
          Text(hidesText ? "More below" : "End of text").rycoFont(.label, .medium)
        }
        .foregroundStyle(hidesText ? .ryco.warning : .ryco.foregroundMuted)
        .padding(.top, .ryco.x1)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(hidesText ? "thread.request.more" : "thread.request.end")
      }
    }
    .accessibilityElement(children: .contain)
  }

  private var hidesText: Bool { scrolls && below > 2 }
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
