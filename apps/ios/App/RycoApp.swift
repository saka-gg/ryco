import RycoRuntime
import SwiftUI

@main
struct RycoApp: App {
  @State private var model = AppModel(launch: .current)
  @Environment(\.scenePhase) private var scenePhase

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        .environment(model.core)
        .task { await model.start() }
        .onOpenURL { url in Task { await model.pair(link: url.absoluteString) } }
    }
    .onChange(of: scenePhase, initial: true) { _, phase in model.sceneDidChange(to: phase) }
  }
}
