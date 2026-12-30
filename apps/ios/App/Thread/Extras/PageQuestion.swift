import RycoDesign
import RycoRuntime
import SwiftUI

extension View {
  /// Asks the reader about what a page wants to send as their message.
  func pageQuestion(of model: PageModel?) -> some View {
    // Read here, so that the screen hears of it: a binding reads too late for that.
    let ask = model?.ask
    return sheet(
      isPresented: Binding {
        ask != nil
      } set: {
        // Leaving it is a no.
        if !$0 { model?.answer(send: false) }
      }
    ) {
      if let model, let ask = model.ask {
        PageQuestion(ask: ask) { model.answer(send: $0) }
          // A question that is asked again starts over.
          .id(ask.id)
      }
    }
  }
}

/// The exact text in a box of its own, apart from what the page is called. "Send" counts once the
/// question was there for a moment, so a tap meant for the page is no answer, and once the reader
/// got to the end of the text.
private struct PageQuestion: View {
  let ask: ThreadPageAsk
  let answer: (Bool) -> Void

  @Environment(ThreadActions.self) private var actions
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var touches = 0
  @State private var hasWaited = false
  @State private var hasReadAll = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x3) {
        Text(ask.title).rycoFont(.title, .bold).foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        Text(ask.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        VStack(alignment: .leading, spacing: .ryco.x1_5) {
          Text(verbatim: ask.text).rycoFont(.body).foregroundStyle(.ryco.foreground)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.ryco.x4)
            .rycoSurface(.ryco.card, border: .ryco.border, radius: .card)
            .accessibilityIdentifier("page.ask.text")
          Text(ask.caption).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            .padding(.horizontal, .ryco.x1)
            .accessibilityIdentifier("page.ask.caption")
        }
      }
      .padding(.horizontal, .ryco.x5)
      .padding(.top, .ryco.x6)
      .padding(.bottom, .ryco.x4)
    }
    .scrollBounceBehavior(.basedOnSize)
    .onScrollGeometryChange(for: Bool.self) { box in
      // What lies behind the buttons is not seen yet.
      let end = box.visibleRect.maxY - box.contentInsets.bottom
      return box.contentSize.height > 0 && end >= box.contentSize.height - 2
    } action: { _, isAtEnd in
      if isAtEnd { hasReadAll = true }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: .ryco.x2) {
        if !hasReadAll {
          Text(actions.words.pageReadFirst).rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        Button(ask.sendLabel) { answer(true) }
          .buttonStyle(.rycoPrimary(.large))
          .disabled(!hasWaited || !hasReadAll)
          .accessibilityIdentifier("page.ask.send")
        Button(ask.cancelLabel) { answer(false) }
          .buttonStyle(.rycoQuiet)
          .accessibilityIdentifier("page.ask.cancel")
      }
      .padding(.horizontal, .ryco.x5)
      .padding(.vertical, .ryco.x3)
      .frame(maxWidth: .infinity)
      .background(.ryco.screen)
    }
    .background(Color.ryco.screen)
    // Every touch while it waits starts the wait over: a burst of taps never ends on "Send".
    .simultaneousGesture(TapGesture().onEnded { if !hasWaited { touches += 1 } })
    .task(id: touches) {
      try? await Task.sleep(for: .milliseconds(ask.delayMs))
      if !Task.isCancelled { hasWaited = true }
    }
    // At the largest sizes the buttons alone fill half a screen.
    .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
  }
}
