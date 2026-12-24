import RycoDesign
import RycoRuntime
import SwiftUI

/// The composer of one chat, for the bottom of a conversation: as wide as the screen, with margins
/// of its own, and as tall as what it shows.
struct ComposerView: View {
  let core: RycoCore
  let environmentId: String
  let threadId: String
  let shrink: ComposerShrink
  /// The reader sent something, or wants to be at the end to write.
  let onJumpToLatest: () -> Void

  @State private var owned = Owned()

  /// Makes the model when the view first shows, not each time its parent is drawn.
  private final class Owned { var model: ComposerModel? }

  private var model: ComposerModel {
    if let model = owned.model { return model }
    let model = ComposerModel(core: core, environmentId: environmentId, threadId: threadId)
    owned.model = model
    return model
  }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase

  /// The keyboard covers the home indicator, and the safe area ends at it; a phone without an
  /// indicator needs the margin always.
  private var bottomMargin: CGFloat {
    model.field.isFocused ? .ryco.x2 : max(0, .ryco.x2 - UIApplication.shared.bottomInset)
  }

  var body: some View {
    let isShrunk = shrink.isShrunk
    ComposerFold(progress: isShrunk ? 1 : 0, bottomMargin: bottomMargin) {
      ComposerStack(model: model)
        .padding(.top, .ryco.x1)
        .padding(.bottom, bottomMargin)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { shrink.height = $0 }
        .modifier(ComposerFoldEffect(progress: isShrunk ? 1 : 0))
        .allowsHitTesting(!isShrunk)
        .accessibilityHidden(isShrunk)
    }
    .animation(reduceMotion ? nil : .composerShrink, value: isShrunk)
    .background(alignment: .bottom) {
      ComposerFade()
        .frame(height: 110)
        .opacity(isShrunk ? 1 : 0)
        .animation(reduceMotion ? nil : .composerShrink, value: isShrunk)
        .ignoresSafeArea(edges: .bottom)
    }
    .overlay(alignment: .bottomTrailing) {
      ComposerBubble(isShown: isShrunk) {
        shrink.expand()
        onJumpToLatest()
        model.field.focus()
      }
      .padding(.trailing, ComposerCard.sideInset)
      .padding(.bottom, bottomMargin)
    }
    .onChange(of: model.isInUse, initial: true) { shrink.isHeld = model.isInUse }
    .onChange(of: model.draft.state, initial: true) { model.draftDidChange() }
    .onChange(of: scenePhase) { if scenePhase != .active { model.handOver() } }
    .onAppear { model.onSend = onJumpToLatest }
    .onDisappear { model.handOver() }
  }
}

/// Everything the composer can show, top to bottom.
private struct ComposerStack: View {
  let model: ComposerModel

  var body: some View {
    VStack(spacing: 0) {
      if let limit = model.chat.state?.usageLimit { ComposerUsageLimitCard(model: model, limit: limit) }
      ComposerQueueList(model: model)
      VStack(alignment: .leading, spacing: 0) {
        ComposerNotices(model: model)
        if let handoff = model.chat.state?.handoff { ComposerHandoffChip(handoff: handoff) }
        ComposerCard(model: model)
          .overlay(alignment: .top) { suggestions }
      }
      .padding(.horizontal, ComposerCard.sideInset)
    }
  }

  /// Above the card, over whatever is there: opening it moves nothing.
  @ViewBuilder private var suggestions: some View {
    if model.suggestions.state?.open == true, model.field.isFocused {
      ComposerSuggestionList(model: model)
        .padding(.bottom, .ryco.x2)
        .fixedSize(horizontal: false, vertical: true)
        // Without a height of its own its bottom edge is the card's top.
        .frame(height: 0, alignment: .bottom)
    }
  }
}

/// Why something did not work or cannot be done, over the card.
private struct ComposerNotices: View {
  let model: ComposerModel

  var body: some View {
    let state = model.chat.state
    if let problem = state?.storageProblem {
      line(problem.message).foregroundStyle(.ryco.dangerForeground)
        .accessibilityIdentifier("composer.storage")
    }
    if let note = arrivalNote(state) {
      line(note).foregroundStyle(.ryco.foregroundMuted)
        .accessibilityIdentifier("composer.note")
    }
    if let problem = state?.error ?? model.attachmentProblem {
      Button {
        model.attachmentProblem = nil
        model.dismissError()
      } label: {
        line(problem).foregroundStyle(.ryco.dangerForeground)
      }
      .buttonStyle(.rycoPress)
      .accessibilityHint("Dismisses this message")
      .accessibilityIdentifier("composer.error")
    } else if let block = blockMessage(state) {
      line(block).foregroundStyle(.ryco.dangerForeground)
        .accessibilityIdentifier("composer.blocked")
    }
  }

  private func arrivalNote(_ state: ComposerChatTopic.State?) -> String? {
    if state?.blocked?.reason == .filesArriving { return state?.blocked?.message }
    return state?.delivery.route == .later ? state?.delivery.note : nil
  }

  private func blockMessage(_ state: ComposerChatTopic.State?) -> String? {
    guard let blocked = state?.blocked else { return nil }
    return switch blocked.reason {
    // The conversation above says so itself.
    case .missing, .loading, .filesArriving: nil
    case .readOnly, .unavailable, .reverting, .attachments, .noModel, .handoff: blocked.message
    }
  }

  private func line(_ text: String) -> some View {
    Text(text)
      .rycoFont(.label, .medium)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x3)
      .padding(.bottom, .ryco.x1_5)
  }
}

/// The next message goes to another model, with the conversation so far.
private struct ComposerHandoffChip: View {
  let handoff: ComposerHandoff

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      RycoSymbol(
        handoff.models == nil ? "arrow.triangle.branch" : "arrow.left.arrow.right", size: 13
      )
      .foregroundStyle(.ryco.iconMuted)
      Text(handoff.label)
      if let models = handoff.models {
        Text("·")
        model(models.from)
        RycoSymbol("arrow.right", size: 12).foregroundStyle(.ryco.iconMuted)
        model(models.to).foregroundStyle(.ryco.foreground)
      }
    }
    .rycoFont(.micro, .medium)
    .foregroundStyle(.ryco.foregroundMuted)
    .lineLimit(1)
    .padding(.horizontal, .ryco.x2_5)
    .padding(.vertical, .ryco.x1_5)
    .rycoSurface(.ryco.cardTranslucent, border: .ryco.border, in: .capsule)
    .padding(.horizontal, .ryco.x1)
    .padding(.bottom, .ryco.x1_5)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(handoff.accessibilityLabel)
    .accessibilityIdentifier("composer.handoff")
  }

  private func model(_ model: ComposerHandoffModel) -> some View {
    HStack(spacing: .ryco.x1) {
      RycoProviderIcon(driver: model.provider, size: 13)
      Text(model.label)
    }
  }
}

extension UIApplication {
  /// What the home indicator takes from the bottom of the screen.
  var bottomInset: CGFloat {
    connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?
      .safeAreaInsets.bottom ?? 0
  }
}
