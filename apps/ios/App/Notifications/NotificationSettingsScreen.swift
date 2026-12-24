import RycoDesign
import RycoRuntime
import SwiftUI

/// Which alerts this phone shows.
struct NotificationSettingsScreen: View {
  var body: some View {
    TopicReader(NotificationsSettingsTopic()) { store, state in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(store.lists.sections.rows) { section in
            MachineGroup(title: section.value.title) {
              ForEach(section.value.rows, id: \.id) { AlertOptionRow(row: $0) }
            }
          }
          if let label = state.openSettingsLabel {
            Button(label) {
              if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                UIApplication.shared.open(url)
              }
            }
            .buttonStyle(.rycoPrimary(.compact))
            .padding(.horizontal, .ryco.pageInset)
            .padding(.top, .ryco.x4)
            .accessibilityIdentifier("notifications.open-settings")
          }
        }
        .padding(.bottom, .ryco.x6)
      }
    }
  }
}

private struct AlertOptionRow: View {
  let row: NotificationsSettingsRow

  @Environment(RycoCore.self) private var core

  var body: some View {
    Toggle(
      isOn: Binding {
        row.isOn
      } set: {
        core.send(NotificationsSetOptionCommand(id: row.id, isOn: $0))
      }
    ) {
      VStack(alignment: .leading, spacing: 2) {
        Text(row.title).rycoFont(size: 15.5).foregroundStyle(.ryco.foreground)
        if let detail = row.detail {
          Text(detail)
            .rycoFont(size: 12.5, lineHeight: 17.5)
            .foregroundStyle(.ryco.foregroundMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .disabled(!row.enabled)
    .opacity(row.enabled ? 1 : 0.4)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x2)
    .frame(minHeight: 48)
    .accessibilityIdentifier("notifications.\(row.id.rawValue)")
  }
}
