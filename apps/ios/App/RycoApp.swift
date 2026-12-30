import RycoDesign
import RycoRuntime
import SwiftUI

@main
struct RycoApp: App {
  @UIApplicationDelegateAdaptor private var delegate: AppDelegate
  @State private var model = AppModel(launch: .current)

  init() {
    RycoFonts.register()
    ThreadFiles.removeAll()
    SharedPatch.removeAll()
    // The Expo app's bar title. Only the font: a background would replace the system's glass.
    UINavigationBar.appearance().titleTextAttributes = [
      .font: UIFont.systemFont(ofSize: 18, weight: .heavy)
    ]
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .appLook(model.look)
        .environment(model)
        .environment(model.core)
        .environment(model.router)
        .replyReader(model.reader, router: model.router)
        .onOpenURL { url in Task { await model.open(url) } }
    }
  }
}
