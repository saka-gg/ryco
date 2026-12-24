import RycoDesign
import SwiftUI

/// What a phone without a machine or an account shows. Hub sign-in joins it here.
struct FirstRunScreen: View {
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x8) {
        RycoWordmark()
        VStack(alignment: .leading, spacing: .ryco.x2) {
          Text("Connect a machine")
            .rycoFont(.display, .bold)
            .accessibilityAddTraits(.isHeader)
          Text("Ryco runs on your computer. Pair this phone with it to see your chats.")
            .rycoFont(.body)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        PairingForm()
      }
      .padding(.ryco.pageInset)
      .padding(.top, .ryco.x8)
    }
    .scrollDismissesKeyboard(.interactively)
    .screenBackground()
    .accessibilityIdentifier("access.first-run")
  }
}
