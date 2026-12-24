import SwiftUI

struct GalleryChat: View {
  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoTitlePill") {
        RycoTitlePill(
          "Fix the login redirect", subtitle: "Studio · web-app", projectName: "web-app",
          projectID: "project-a")
        RycoTitlePill(
          "A very long title that does not fit into the bar at all", subtitle: "fix/login",
          systemImage: "arrow.triangle.branch", projectName: "ryco", projectID: "ryco"
        )
        .frame(width: 249)
      }
      GalleryItem("RycoFloatingStatus") {
        RycoFloatingStatus(.working(since: Date(timeIntervalSinceNow: -84)), showsJump: false) {}
        RycoFloatingStatus(.attention("Needs your approval"), showsJump: true) {}
        RycoFloatingStatus(nil, showsJump: true) {}
      }
      GalleryItem("RycoNotice") {
        RycoNotice("Saved on this phone 5 minutes ago. Studio is offline.", tone: .warning)
        RycoNotice("Ryco restarted while the agent was working.", tone: .info)
        RycoNotice(
          "The provider did not answer.", title: "The last turn failed", tone: .danger,
          hint: "To try another model, pick it in the composer first."
        ) {
          Button("Continue") {}.buttonStyle(.rycoNotice(isPrimary: true))
          Button("Dismiss") {}.buttonStyle(.rycoNotice())
        }
      }
      GalleryItem(".rycoPromptCard and .rycoDecision") {
        ForEach(RycoPromptTone.allCases, id: \.self) { tone in
          VStack(alignment: .leading, spacing: .ryco.x3) {
            Text("Approval needed").rycoCapsLabel()
            HStack(spacing: .ryco.x2) {
              Button("Allow") {}.buttonStyle(.rycoDecision(isPrimary: true))
              Button("Deny") {}.buttonStyle(.rycoDecision())
            }
          }
          .rycoPromptCard(tone)
        }
      }
      GalleryItem("RycoDividerLabel") {
        RycoDividerLabel { Text("Context compacted").rycoCapsLabel(.caption) }
      }
      GalleryItem("RycoHeaderFade") {
        Text(String(repeating: "Messages scroll away under the bar. ", count: 6))
          .rycoFont(.footnote)
          .overlay { RycoHeaderFade() }
      }
    }
  }
}
