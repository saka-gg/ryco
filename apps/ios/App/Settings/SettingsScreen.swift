import RycoRuntime
import SwiftUI

/// The Settings tab.
struct SettingsScreen: View {
  var body: some View {
    SettingsPageView(.root)
      #if DEBUG
        .toolbar { DesignGalleryButton() }
      #endif
  }
}

/// Also what the sheet of voices shows, so they are read by the time it opens.
struct AppearanceScreen: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    SettingsPageView(.appearance).onAppear { model.reports.sayVoices() }
  }
}
