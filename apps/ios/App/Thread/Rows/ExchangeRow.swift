import RycoDesign
import RycoRuntime
import SwiftUI

/// Questions the agent asked and the reader's answers, as a conversation.
struct ExchangeRow: View {
  let exchange: ThreadExchange

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      ForEach(exchange.questions, id: \.id) { question in
        BubbleWidth { card(question) }
        if let answer = question.answer {
          BubbleWidth {
            Text(answer).rycoFont(.body)
              .textSelection(.enabled)
              .foregroundStyle(.ryco.userBubbleForeground)
              .padding(.horizontal, .ryco.x4)
              .padding(.vertical, .ryco.x3)
              .background(.ryco.userBubble, in: .ryco(.bubble))
          }
          .frame(maxWidth: .infinity, alignment: .trailing)
          .accessibilityIdentifier("thread.exchange.answer")
        }
      }
      if let cancelled = exchange.cancelledLabel {
        Text(cancelled).rycoFont(.caption, .medium).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x2)
  }

  private func card(_ question: ThreadExchangeQuestion) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      if !question.header.isEmpty {
        Text(question.header).rycoCapsLabel(.caption).foregroundStyle(.ryco.foregroundMuted)
      }
      Text(question.question).rycoFont(.body).textSelection(.enabled)
      if let options = question.optionsLabel {
        Text(options).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border, radius: .bubble)
  }
}
