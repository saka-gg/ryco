import Foundation
import Observation
import RycoRuntime
import SwiftUI

/// Builds the core with this app's services and holds what the whole app needs.
/// State of one screen belongs to that screen, and what it shows to the core.
@MainActor @Observable final class AppModel {
  let core: RycoCore
  /// Whether this phone may enter the workspace. The core decides.
  let gate: TopicStore<AccessGateTopic>
  let router = Router()
  let pairing: PairingModel
  #if DEBUG
    var showsDesignGallery = false
  #endif

  /// Links that wait for the gate, oldest first.
  @ObservationIgnored private var waitingLinks: [NavigationResolveLinkCommand.Result] = []

  init(launch: LaunchOptions) {
    #if DEBUG
      if launch.erasesSavedState { SavedState.erase() }
    #endif
    guard let embedded = Bundle.main.url(forResource: "ryco-core", withExtension: "js") else {
      preconditionFailure("scripts/embed-core.sh puts the core into every build.")
    }
    core = RycoCore(
      configuration: CoreConfiguration(script: launch.coreURL.map { .remote($0) } ?? .file(embedded)),
      services: .system())
    gate = core.subscribe(to: AccessGateTopic())
    pairing = PairingModel(core: core)
    // Before any link can arrive, so that its command waits for the core.
    Task { [core, pairing] in
      await core.start()
      if let link = launch.pairingLink { await pairing.pair(link: link) }
    }
  }

  // MARK: Links

  func open(_ url: URL) async {
    #if DEBUG
      if DesignGalleryCover.isLink(url) {
        showsDesignGallery = true
        return
      }
    #endif
    // A core that does not run says so on screen; the link is lost.
    guard let link = try? await core.run(NavigationResolveLinkCommand(url: url.absoluteString))
    else { return }
    waitingLinks.append(link)
    gateDidChange()
  }

  /// Follows the links the gate held back, or drops them, as the core said to.
  func gateDidChange() {
    switch gate.state?.status {
    case .none, .hydrating: return
    case .locked:
      router.reset()
      for link in waitingLinks where link.whileLocked == .open {
        // The first run is the screen that adds a machine.
        if case .pairing(let target) = link.target { pairing.link = target.link }
      }
      waitingLinks = waitingLinks.first { $0.whileLocked == .wait }.map { [$0] } ?? []
    case .unlocked:
      let links = waitingLinks
      waitingLinks = []
      for link in links { follow(link.target) }
    }
  }

  private func follow(_ target: NavigationTarget) {
    switch target {
    case .tab(let tab): router.openTab(tab.tab, parameters: tab.parameters)
    case .route(let link):
      if let route = AnyRoute(name: link.route, parameters: link.parameters) {
        router.openOverSheets(route.route)
      } else {
        router.showsUnknownLink = true
      }
    case .pairing(let pairing):
      // Shown, not used: a web page can open links too, and pairing trusts a machine.
      self.pairing.link = pairing.link
      router.openOverSheets(ConnectionsNewRoute())
    case .unknown: router.showsUnknownLink = true
    }
  }
}
