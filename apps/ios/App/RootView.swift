import RycoRuntime
import SwiftUI

struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(RycoCore.self) private var core

  var body: some View {
    if case .failed(let fault) = core.phase {
      CoreFaultView(fault: fault) { await core.restart() }
    } else {
      switch model.status.state?.phase {
      case .none, .starting:
        ProgressView()
      case .noMachines:
        NavigationStack { PairingView(pairing: model.pairing) }
      case .ready:
        ChatsView()
      }
    }
  }
}

private struct CoreFaultView: View {
  let fault: CoreFault
  let restart: () async -> Void

  var body: some View {
    ContentUnavailableView {
      Label("Ryco could not start", systemImage: "exclamationmark.triangle")
    } description: {
      Text(detail)
    } actions: {
      Button("Try again") { Task { await restart() } }
    }
  }

  private var detail: String {
    switch fault {
    case .scriptUnavailable(let reason), .couldNotStart(let reason): reason
    case .incompatible(let features):
      "The core and the app were built from different versions: \(features.joined(separator: ", "))"
    }
  }
}
