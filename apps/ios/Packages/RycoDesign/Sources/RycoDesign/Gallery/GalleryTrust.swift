import SwiftUI

struct GalleryTrust: View {
  @State private var isCompared = false

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoWarningCard: with a title, with an action") {
        RycoWarningCard(
          "This phone has not verified any machine here. Reinstalling the app looks the same.",
          title: "No verified machine", actionTitle: "Verify this machine", action: {})
        RycoWarningCard(
          "A request may not have arrived. It was not sent again.", actionTitle: "Acknowledge",
          action: {}
        )
        .disabled(true)
      }
      GalleryItem("RycoCodeGroups") {
        RycoCodeGroups((1...12).map { String(repeating: String($0 % 10), count: 5) })
      }
      GalleryItem("RycoAffirmation: off, on") {
        RycoAffirmation("Both numbers are the same.", isOn: $isCompared)
        RycoAffirmation("Both numbers are the same.", isOn: .constant(true))
      }
      GalleryItem("rycoDecision: primary, plain, destructive, disabled") {
        Button("Scan the code") {}.buttonStyle(.rycoDecision(isPrimary: true))
        Button("Use the other way") {}.buttonStyle(.rycoDecision())
        Button("Forget", role: .destructive) {}.buttonStyle(.rycoDecision())
        Button("Scan the code") {}.buttonStyle(.rycoDecision(isPrimary: true)).disabled(true)
      }
    }
  }
}
