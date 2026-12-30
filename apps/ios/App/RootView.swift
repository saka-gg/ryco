import RycoDesign
import RycoRuntime
import SwiftUI

extension EnvironmentValues {
  @Entry var navigationTexts = NavigationTextsTopic.State.startup
  @Entry var connectionTexts = ConnectionTextsTopic.State.startup
}

/// The access gate: the first run until this phone may enter, then the workspace.
struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(RycoCore.self) private var core

  var body: some View {
    content
      .environment(\.rycoLabels, (model.navigationTexts.state ?? .startup).controls)
      .environment(\.navigationTexts, model.navigationTexts.state ?? .startup)
      .environment(\.connectionTexts, model.connectionTexts.state ?? .startup)
      .onChange(of: model.gate.state?.status) { model.gateDidChange() }
      .onChange(of: core.phase) { if core.phase == .running { Task { await model.readLinks() } } }
      .onChange(of: model.router.chatInFront, initial: true) { _, chat in
        core.keep(NotificationsShowChatCommand(chat: chat))
      }
      .modifier(OutsideFollower(chats: model.outside, shares: model.shares, router: model.router))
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
        case .unlocked: RootTabs().composerQuestions().movedChats().projectCopies()
          .topicFailureBanner(model.gate)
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
  @Environment(\.navigationTexts) private var texts
  var body: some View {
    RycoLogo(size: 128)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .screenBackground()
      .accessibilityLabel(texts.loading)
  }
}

private struct CoreFaultView: View {
  @Environment(\.navigationTexts) private var texts
  let fault: CoreFault
  let restart: () async -> Void

  var body: some View {
    RycoEmptyState(
      texts.startupFailed, detail: detail, variant: .plain, actionTitle: texts.retry
    ) {
      Task { await restart() }
    }
    .screenBackground()
  }

  private var detail: String {
    switch fault {
    case .scriptUnavailable(let reason), .couldNotStart(let reason): reason
    case .incompatible(let features):
      "\(texts.incompatible): \(features.joined(separator: ", "))"
    }
  }
}
