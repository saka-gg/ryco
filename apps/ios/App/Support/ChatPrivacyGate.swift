import RycoDesign
import RycoRuntime
import SwiftUI

/// Around everything that shows a chat's content: a private chat stays hidden while the screen is
/// shared or recorded, until the reader asks for it.
struct ChatPrivacyGate<Content: View>: View {
  let environmentId: String
  let threadId: String
  @ViewBuilder let content: () -> Content

  @Environment(RycoCore.self) private var core

  var body: some View {
    // Around the content, which must not show up for a moment before it is hidden.
    TopicReader(
      SettingsChatPrivacyTopic(environmentId: environmentId, threadId: threadId)
    ) { _, privacy in
      if let hidden = privacy.hidden {
        RycoEmptyState(
          hidden.title, detail: hidden.detail, variant: .plain, actionTitle: hidden.showLabel
        ) {
          core.send(SettingsShowHiddenChatCommand(environmentId: environmentId, threadId: threadId))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("thread.hidden")
      } else {
        content()
      }
    }
  }
}
