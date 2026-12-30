import RycoDesign
import RycoRuntime
import SwiftUI

/// The access gate: the first run until this phone may enter, then the workspace.
struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(RycoCore.self) private var core

  var body: some View {
    content
      .onChange(of: model.gate.state?.status, initial: true) { model.gateDidChange() }
      .onChange(of: core.phase) { if core.phase == .running { Task { await model.readLinks() } } }
      .onChange(of: model.router.chatInFront, initial: true) { _, chat in
        core.keep(NotificationsShowChatCommand(chat: chat))
      }
      #if DEBUG
        .modifier(DesignGalleryCover(model: model))
      #endif
  }

  @ViewBuilder private var content: some View {
    if case .failed(let fault) = core.phase {
      CoreFaultView(fault: fault) { await core.restart() }
    } else {
      switch model.gate.status {
      case .loading: LaunchScreen()
      case .failed(let error): gateFailure(error)
      case .showing(let gate, let failure):
        switch gate.status {
        case .hydrating:
          // Nothing to keep on screen: the launch surface would look like loading.
          if let failure { gateFailure(failure) } else { LaunchScreen() }
        case .locked:
          StageView(stage: model.router.stage(of: .chats)) { FirstRunScreen() }
            .topicFailureBanner(model.gate)
        case .unlocked:
          // The core has the chats of last time: the first frame of the workspace shows them.
          if let chats = model.chats, chats.status != .loading {
            RootTabs().composerQuestions().topicFailureBanner(model.gate)
          } else {
            LaunchScreen()
          }
        }
      }
    }
  }

  private func gateFailure(_ error: BridgeError) -> some View {
    TopicFailureView(error: error, store: model.gate).screenBackground()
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
