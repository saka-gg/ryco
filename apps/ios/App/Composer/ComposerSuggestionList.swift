import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

/// What `/`, `$` or `@` offers at the caret, just above the card.
struct ComposerSuggestionList: View {
  let model: ComposerModel

  @State private var contentHeight: CGFloat = 0

  var body: some View {
    let state = model.suggestions.state
    let rows = model.suggestions.lists.items.rows
    VStack(alignment: .leading, spacing: 0) {
      if let title = state?.title {
        Text(title)
          .rycoFont(.caption, .bold)
          .tracking(0.8)
          .textCase(.uppercase)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x3_5)
          .padding(.top, .ryco.x2_5)
          .padding(.bottom, .ryco.x1)
          .accessibilityAddTraits(.isHeader)
      }
      if rows.isEmpty {
        Text(state?.emptyMessage ?? "")
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundTertiary)
          .padding(.horizontal, .ryco.x3_5)
          .padding(.vertical, .ryco.x2_5)
      } else {
        ScrollView {
          VStack(spacing: 0) {
            ForEach(rows) { row in
              if row.id != rows.first?.id {
                Rectangle().fill(.ryco.border).frame(height: 0.5)
              }
              SuggestionRow(suggestion: row.value) { model.accept(row.value) }
            }
          }
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(220, contentHeight))
        // A new search starts at its best match.
        .id(rows.first?.id)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .clipShape(.ryco(.card))
    .rycoGlass(radius: .card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("composer.suggestions")
  }
}

private struct SuggestionRow: View {
  let suggestion: ComposerSuggestion
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x2_5) {
        icon.frame(width: 16).foregroundStyle(.ryco.iconSubtle)
        label
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.foreground)
          .layoutPriority(1)
        Text(suggestion.detail)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .lineLimit(1)
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x2_5)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .rect))
    .accessibilityLabel(
      suggestion.detail.isEmpty ? suggestion.label : "\(suggestion.label), \(suggestion.detail)")
    .accessibilityIdentifier("composer.suggestion")
  }

  @ViewBuilder private var icon: some View {
    switch suggestion.kind {
    case .command: RycoSymbol("terminal", size: 14)
    case .skill: RycoSymbol("cube", size: 14)
    case .chat: RycoSymbol("text.bubble", size: 14)
    case .folder: RycoSymbol("folder", size: 14)
    case .file: RycoFileIcon(path: suggestion.label)
    }
  }

  private var label: Text {
    let prefix = "skill:"
    guard suggestion.kind == .skill, suggestion.label.hasPrefix(prefix) else {
      return Text(suggestion.label)
    }
    let name = Text(suggestion.label.dropFirst(prefix.count))
    return Text("\(Text(prefix).foregroundStyle(.ryco.foregroundMuted))\(name)")
  }
}
