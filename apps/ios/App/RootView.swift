import RycoDesign
import RycoRuntime
import SwiftUI

/// The access gate: the first run until this phone may enter, then the workspace.
struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(RycoCore.self) private var core

  var body: some View {
    content
      .onChange(of: model.gate.state?.status) { model.gateDidChange() }
      #if DEBUG
        .modifier(DesignGalleryCover(model: model))
      #endif
  }

  @ViewBuilder private var content: some View {
    if case .failed(let fault) = core.phase {
      CoreFaultView(fault: fault) { await core.restart() }
    } else {
      switch model.gate.state?.status {
      case .none, .hydrating: LaunchScreen()
      case .locked: StageView(stage: model.router.stage(of: .chats)) { FirstRunScreen() }
      case .unlocked: RootTabs()
      }
    }
  }
}

/// Usually on screen for a few frames, so it has nothing that moves.
private struct LaunchScreen: View {
  var body: some View {
    RycoLogo(size: 128)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .screenBackground()
      .accessibilityLabel("Ryco is loading")
  }
}

private struct CoreFaultView: View {
  let fault: CoreFault
  let restart: () async -> Void

  var body: some View {
    RycoEmptyState(
      "Ryco could not start", detail: detail, variant: .plain, actionTitle: "Try again"
    ) {
      Task { await restart() }
    }
    .screenBackground()
  }

  private var detail: String {
    switch fault {
    case .scriptUnavailable(let reason), .couldNotStart(let reason): reason
    case .incompatible(let features):
      "The core and the app were built from different versions: \(features.joined(separator: ", "))"
    }
  }
}
