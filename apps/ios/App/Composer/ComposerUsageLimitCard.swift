import RycoDesign
import RycoRuntime
import SwiftUI

/// The provider's limit was reached: when it resets, and what can be done until then.
struct ComposerUsageLimitCard: View {
  let model: ComposerModel
  let limit: ComposerUsageLimit

  var body: some View {
    HStack(alignment: .top, spacing: .ryco.x2) {
      RycoSymbol("gauge.with.dots.needle.67percent", size: 16)
        .foregroundStyle(.ryco.warning)
        .padding(.top, 2)
      VStack(alignment: .leading, spacing: .ryco.x2) {
        Text(limit.title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
        Text(limit.detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        if let error = limit.error {
          Text(error).rycoFont(.label).foregroundStyle(.ryco.dangerForeground)
        }
        if !limit.actions.isEmpty { actions }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x3_5)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border)
    .padding(.horizontal, .ryco.x3)
    .padding(.bottom, .ryco.x2)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("composer.usage-limit")
  }

  private var actions: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x2) { buttons }
      VStack(alignment: .leading, spacing: .ryco.x2) { buttons }
    }
  }

  private var buttons: some View {
    ForEach(limit.actions, id: \.id) { action in
      let isFirst = action.id == limit.actions.first?.id
      Button {
        model.usageLimit(action.id)
      } label: {
        Text(action.label)
          .rycoFont(.label, .medium)
          .fixedSize()
          .foregroundStyle(isFirst ? Color.ryco.primaryForeground : .ryco.foreground)
          .padding(.horizontal, .ryco.x3)
          .frame(height: 32)
          .background(isFirst ? Color.ryco.primary : .ryco.subtle, in: .capsule)
          .contentShape(.capsule)
      }
      .buttonStyle(.rycoPress)
      .disabled(limit.busy)
      .opacity(limit.busy ? 0.4 : 1)
      .accessibilityIdentifier("composer.usage-limit.\(action.id.rawValue)")
    }
  }
}
