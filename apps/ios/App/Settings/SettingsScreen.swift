import SwiftUI

/// The Settings tab.
struct SettingsScreen: View {
  var body: some View {
    PlaceholderScreen(title: "Settings")
      #if DEBUG
        .toolbar { DesignGalleryButton() }
      #endif
  }
}
