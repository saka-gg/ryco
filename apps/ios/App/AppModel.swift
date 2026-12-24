import Foundation
import Observation
import RycoRuntime
import SwiftUI

/// Builds the core with this app's services and holds what the whole app needs.
/// State of one screen belongs to that screen, and what it shows to the core.
@MainActor @Observable final class AppModel {
  let core: RycoCore
  let status: TopicStore<ConnectionStatusTopic>
  let pairing: PairingModel

  @ObservationIgnored private let launch: LaunchOptions
  @ObservationIgnored private let appPhase = CurrentValueSource(HostAppPhase.active)

  init(launch: LaunchOptions) {
    self.launch = launch
    guard let embedded = Bundle.main.url(forResource: "ryco-core", withExtension: "js") else {
      preconditionFailure("scripts/embed-core.sh puts the core into every build.")
    }
    core = RycoCore(
      configuration: CoreConfiguration(script: launch.coreURL.map { .remote($0) } ?? .file(embedded)),
      services: .inMemory(appPhase: appPhase))
    status = core.subscribe(to: ConnectionStatusTopic())
    pairing = PairingModel(core: core)
  }

  func start() async {
    await core.start()
    if let link = launch.pairingLink { await pair(link: link) }
  }

  func pair(link: String) async {
    pairing.link = link
    await pairing.pair()
  }

  func sceneDidChange(to phase: ScenePhase) {
    switch phase {
    case .active: appPhase.set(.active)
    case .inactive: appPhase.set(.inactive)
    case .background: appPhase.set(.background)
    @unknown default: break
    }
  }
}
