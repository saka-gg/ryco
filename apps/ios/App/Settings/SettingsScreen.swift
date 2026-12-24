import RycoDesign
import RycoRuntime
import SwiftUI

/// The Settings tab.
struct SettingsScreen: View {
  @Environment(RycoCore.self) private var core
  @State private var session: TopicStore<HubSessionTopic>?

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        RouteLink(SettingsAccountRoute()) {
          SettingsRowLabel(
            title: "Hub account", symbol: "person.crop.circle",
            value: session?.state?.account?.displayName)
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("settings.account")
        MachineDivider(inset: 52)
        RouteLink(SettingsMachinesRoute()) {
          SettingsRowLabel(title: "Machines", symbol: "desktopcomputer")
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("settings.machines")
        MachineDivider(inset: 52)
        RouteLink(SettingsNotificationsRoute()) {
          SettingsRowLabel(title: "Notifications", symbol: "bell")
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("settings.notifications")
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
    // A row and not a page: without an answer it only lacks the name.
    .onAppear { session = session ?? core.subscribe(to: HubSessionTopic()) }
    #if DEBUG
      .toolbar { DesignGalleryButton() }
    #endif
  }
}

/// A row that opens a settings page.
private struct SettingsRowLabel: View {
  let title: String
  let symbol: String
  var value: String?

  var body: some View {
    HStack(spacing: .ryco.x3) {
      RycoSymbol(symbol, size: 20)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 24)
      Text(title)
        .rycoFont(.body)
        .foregroundStyle(.ryco.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let value {
        Text(value).rycoFont(.body).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
      }
      RycoSymbol("chevron.right", size: 14, weight: .semibold)
        .foregroundStyle(.ryco.foregroundTertiary)
    }
    .padding(.horizontal, .ryco.x4)
    .frame(minHeight: 52)
    .contentShape(.rect)
  }
}
