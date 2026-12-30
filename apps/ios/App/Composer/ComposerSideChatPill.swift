import RycoDesign
import RycoRuntime
import SwiftUI

/// The way back into a chat's side chat, right above the composer where the thumb is. It shows
/// while there is something in it, also after the sheet was swiped away.
struct ComposerSideChatPill: View {
  let pill: ComposerSidePill
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      HStack(spacing: .ryco.x1_5) {
        if pill.live {
          ProgressView().controlSize(.mini).tint(.ryco.spinner)
        } else {
          RycoSymbol("bubble.left.and.bubble.right", size: 12).foregroundStyle(.ryco.iconMuted)
        }
        Text(pill.label).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundSecondary)
          .lineLimit(1)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: 32)
      .rycoGlass(in: .capsule)
      .padding(.vertical, 6)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .padding(.horizontal, .ryco.x1)
    .accessibilityIdentifier("composer.sideChat")
  }
}
