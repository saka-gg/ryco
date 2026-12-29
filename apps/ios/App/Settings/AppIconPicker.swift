import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// The Home Screen icons. iOS changes the icon and tells the person so itself.
struct AppIconPicker: View {
  let control: SettingsControlAppIcons

  @Environment(\.dynamicTypeSize) private var textSize
  @State private var current = AppIcon.current
  @State private var isChanging = false

  var body: some View {
    if let drawing = RycoAppIconTile.Drawing(
      markPath: control.markPath, gridSize: control.gridSize, inset: control.tileInset,
      radius: control.tileRadius)
    {
      // Two columns leave the largest text room for a name in one line.
      let columns = textSize.isAccessibilitySize ? 2 : max(1, control.icons.count)
      LazyVGrid(
        columns: Array(repeating: GridItem(spacing: 0, alignment: .top), count: columns),
        spacing: .ryco.x4
      ) {
        ForEach(control.icons, id: \.id) { icon in
          let isSelected = icon.iconName == current
          Button {
            choose(icon.iconName)
          } label: {
            RycoAppIconTile(
              icon.label, tile: Color(css: icon.tile) ?? .clear, mark: Color(css: icon.mark) ?? .clear,
              drawing: drawing, isSelected: isSelected)
          }
          .buttonStyle(.rycoPress)
          .accessibilityLabel(icon.accessibilityLabel)
          .accessibilityAddTraits(isSelected ? .isSelected : [])
          .accessibilityIdentifier("settings.app-icon.\(icon.id)")
        }
      }
      .disabled(isChanging)
      .sensoryFeedback(.selection, trigger: current)
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x4)
      // Keeps the row's identifier off the icons.
      .accessibilityElement(children: .contain)
    }
  }

  private func choose(_ name: String?) {
    guard name != current else { return }
    let previous = current
    current = name
    isChanging = true
    Task {
      defer { isChanging = false }
      do {
        try await AppIcon.set(name)
      } catch {
        current = previous
        CoreNotices.shared.say(control.changeFailed, detail: reason(error))
      }
    }
  }

  private func reason(_ error: any Error) -> String {
    if case AppIcon.Failure.refused(let reason) = error { return reason }
    return control.unsupported
  }
}
