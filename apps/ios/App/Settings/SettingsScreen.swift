import RycoDesign
import SwiftUI

/// The Settings tab.
struct SettingsScreen: View {
  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        RouteLink(SettingsMachinesRoute()) {
          SettingsRowLabel(title: "Machines", symbol: "desktopcomputer")
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("settings.machines")
      }
      .background(.ryco.card)
      .clipShape(.ryco(.card))
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x3)
      RycoEmptyState(
        "More settings", detail: "The other settings are not in the new app yet.", variant: .plain
      )
      .padding(.top, .ryco.x6)
    }
    #if DEBUG
      .toolbar { DesignGalleryButton() }
    #endif
  }
}

/// A row that opens a settings page.
private struct SettingsRowLabel: View {
  let title: String
  let symbol: String

  var body: some View {
    HStack(spacing: .ryco.x3) {
      RycoSymbol(symbol, size: 20)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 24)
      Text(title)
        .rycoFont(.body)
        .foregroundStyle(.ryco.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      RycoSymbol("chevron.right", size: 14, weight: .semibold)
        .foregroundStyle(.ryco.foregroundTertiary)
    }
    .padding(.horizontal, .ryco.x4)
    .frame(minHeight: 52)
    .contentShape(.rect)
  }
}
