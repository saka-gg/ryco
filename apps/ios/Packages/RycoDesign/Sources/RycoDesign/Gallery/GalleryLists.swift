import SwiftUI

struct GalleryLists: View {
  @State private var unit = "hours"
  @State private var day = 0
  @State private var dialog: DialogItem?
  @State private var row = RycoSwipeRowState()

  private struct DialogItem: Identifiable { let id = 0 }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoLargeTitle") {
        RycoLargeTitle("Chats").padding(.horizontal, -CGFloat.ryco.listInset)
      }
      GalleryItem("RycoSwipeRow with .buttonStyle(.rycoCard): swipe it") {
        RycoSwipeRow(
          row, leading: Self.pin, primary: Self.archive, secondary: Self.snooze, margins: .init()
        ) {
          Button {
          } label: {
            HStack {
              Text("Fix the login").rycoFont(size: 15, lineHeight: 20, .medium)
              Spacer()
              RycoCount(12)
            }
            .foregroundStyle(.ryco.foreground)
          }
          .buttonStyle(.rycoCard)
        }
      }
      GalleryItem("A swiped row's actions: open, before and after a full swipe, leading") {
        ForEach([-116, -190, -240, 58, 200] as [CGFloat], id: \.self) { offset in
          SwipeStill(
            offset: offset, leading: Self.pin, primary: Self.archive, secondary: Self.snooze)
        }
      }
      GalleryItem("RycoDialog, RycoChoiceRow, RycoStepperRow") {
        RycoDialogCard {
          Text("Custom snooze").rycoFont(.headline, .medium)
          RycoChoiceRow(
            ["Minutes", "Hours", "Days"].map { RycoChoice($0, value: $0.lowercased()) },
            selection: $unit)
          RycoStepperRow("Day", value: day == 0 ? "Today" : "In \(day) days", canStepBack: day > 0) {
            day += $0 ? 1 : -1
          }
        }
        Button("Open as a dialog") { dialog = DialogItem() }
          .buttonStyle(.rycoPrimary(.compact))
      }
    }
    .foregroundStyle(.ryco.foreground)
    .rycoDialog(item: $dialog) { _ in
      Text("Custom snooze").rycoFont(.headline, .medium)
      Button("Close") { dialog = nil }.buttonStyle(.rycoPrimary(.compact))
    }
  }

  private static let pin = RycoSwipeAction(
    "Pin", systemImage: "pin", tone: .accent, accessibilityLabel: "Pin Fix the login"
  ) {}
  private static let archive = RycoSwipeAction(
    "Archive", systemImage: "archivebox", tone: .primary,
    accessibilityLabel: "Archive Fix the login"
  ) {}
  private static let snooze = RycoSwipeAction(
    "Snooze", systemImage: "clock", tone: .secondary,
    accessibilityLabel: "Choose when to snooze Fix the login"
  ) {}
}
