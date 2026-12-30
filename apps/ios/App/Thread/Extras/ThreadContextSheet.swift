import RycoDesign
import RycoRuntime
import SwiftUI

/// How full the agent's context window is, with what, and how to make room: behind the ring.
struct ThreadContextSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      TopicReader(
        ComposerContextTopic(environmentId: actions.environmentId, threadId: actions.threadId)
      ) { _, state in
        ScrollView {
          VStack(alignment: .leading, spacing: .ryco.x5) {
            UseCard(state: state)
            if let compact = state.compact { compactNow(compact) }
            if let cache = state.cache { CacheCard(cache: cache) }
          }
          .padding(.ryco.x4)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(actions.words.context)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.close) { dismiss() } }
    }
    .presentationDetents([.medium, .large])
  }

  private func compactNow(_ compact: ComposerContextCompact) -> some View {
    RycoListSection(footer: compact.detail, hasSymbols: true) {
      Button(action: actions.compact) {
        RycoListRow(compact.label, symbol: "arrow.down.right.and.arrow.up.left")
      }
      .buttonStyle(.rycoPress)
      .disabled(!compact.enabled)
      .accessibilityIdentifier("context.compact")
    }
  }
}

private struct UseCard: View {
  let state: ComposerContextTopic.State
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(state.label).rycoFont(size: 20, lineHeight: 26, .bold).foregroundStyle(.ryco.foreground)
        if let detail = state.detail {
          Text(detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("context.use")
      if let fraction = state.fraction { bar(fraction) }
      if let parts = state.parts {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          Text(parts.title).rycoFont(.caption, .medium).foregroundStyle(.ryco.foregroundMuted)
            .accessibilityAddTraits(.isHeader)
          ForEach(parts.items, id: \.id) { line($0) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("context.parts")
      }
      ForEach(state.notes, id: \.self) {
        Text($0).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .padding(.ryco.x4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.ryco.card, in: .ryco(.panel))
  }

  /// As much of the window as is used, in its parts where they add up to that.
  private func bar(_ fraction: Double) -> some View {
    GeometryReader { box in
      let width = box.size.width * min(1, max(0, fraction))
      HStack(spacing: 0) {
        if let parts = state.parts, parts.fills {
          ForEach(parts.items, id: \.id) { part in
            Self.color(part.id).frame(width: width * part.share)
          }
        } else {
          Color.ryco.accentStrong.frame(width: width)
        }
      }
    }
    .frame(height: 10)
    .background(.ryco.subtleStrong)
    .clipShape(.capsule)
    .accessibilityHidden(true)
  }

  private func line(_ part: ComposerContextPart) -> some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x2))
    return HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
      if state.parts?.fills == true {
        Circle().fill(Self.color(part.id)).frame(width: 8, height: 8)
      }
      layout {
        Text(part.label).foregroundStyle(.ryco.foregroundSecondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(part.tokens).monospacedDigit().foregroundStyle(.ryco.foreground)
      }
      .rycoFont(.footnote)
    }
    .accessibilityElement(children: .combine)
  }

  private static func color(_ part: ComposerContextPartKind) -> Color {
    switch part {
    case .cached: .ryco.accentStrong.opacity(0.4)
    case .input: .ryco.accentStrong
    case .output: .ryco.success
    case .reasoning: .ryco.warning
    }
  }
}

/// What the agent said about its prompt cache: seen at its last request, no promise for the next.
private struct CacheCard: View {
  let cache: ComposerContextCache

  var body: some View {
    RycoListSection(cache.title, footer: cache.caveat) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(cache.headline).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
        Text(cache.lastRequest).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        if let totals = cache.totals {
          Text(totals).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            .padding(.top, .ryco.x1)
        }
      }
      .monospacedDigit()
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.x4)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("context.cache")
    }
  }
}
