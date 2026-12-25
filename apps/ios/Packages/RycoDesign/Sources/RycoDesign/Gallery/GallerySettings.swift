import SwiftUI

struct GallerySettings: View {
  @State private var isOn = true
  @State private var size = 16
  @State private var icon = 0
  @State private var query = ""

  private static let icons: [(name: String, tile: Color, mark: Color)] = [
    ("Default", .black, .white), ("Light", .white, .black), ("Ignition", .orange, .black),
  ]
  private static let drawing = RycoAppIconTile.Drawing(
    markPath: "M300 300L700 300C760 300 760 700 700 700L300 700Z", gridSize: 1024, inset: 100,
    radius: 185)

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x6) {
      GalleryLive {
        RycoSearchField("Search", text: $query)
      } still: {
        NativeControlNote()
      }
      RycoListSection(hasSymbols: true) {
        row("Hub account", detail: "Sign in", symbol: "person.crop.circle")
        row("Machines", value: "2 of 3 connected", symbol: "desktopcomputer")
      }
      RycoListSection("Rows", footer: "A note about the section, in the words of the core.") {
        RycoListRow("Theme", value: "Selected")
        RycoListRow(
          "A long label that needs two lines beside its value", detail: "With a detail",
          value: "/Users/someone/projects/ryco")
        RycoListRow("Text size") {
          RycoValueStepper(
            "\(size) pt", decreaseLabel: "Smaller", increaseLabel: "Larger",
            canIncrease: size < 20
          ) { size += $0 ? 1 : -1 }
        }
        RycoListRow("Wrap code") {
          GalleryLive {
            Toggle("Wrap code", isOn: $isOn).labelsHidden().tint(.ryco.switchActive)
          } still: {
            NativeControlNote()
          }
        }
        RycoListRow("Not available", value: "Off").disabled(true)
        RycoListRow("Clear everything", isDestructive: true)
      }
      if let drawing = Self.drawing {
        RycoListSection("App icons") {
          HStack(spacing: 0) {
            ForEach(Self.icons.indices, id: \.self) { index in
              let choice = Self.icons[index]
              Button {
                icon = index
              } label: {
                RycoAppIconTile(
                  choice.name, tile: choice.tile, mark: choice.mark, drawing: drawing,
                  isSelected: index == icon)
              }
              .buttonStyle(.rycoPress)
            }
          }
          .padding(.horizontal, .ryco.x3)
          .padding(.vertical, .ryco.x4)
        }
      }
    }
  }

  private func row(
    _ title: String, detail: String? = nil, value: String? = nil, symbol: String
  ) -> some View {
    Button {
    } label: {
      RycoListRow(title, detail: detail, value: value, symbol: symbol) { RycoRowChevron() }
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
  }
}
