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
  let launch: LaunchOptions
  #if DEBUG
    var showsDesignGallery = false
  #endif

  /// Links that wait for the gate, oldest first.
  @ObservationIgnored private var waitingLinks: [NavigationResolveLinkCommand.Result] = []
  @ObservationIgnored private var gateStatus: AccessStatus?

  init(launch: LaunchOptions) {
    #if DEBUG
      if launch.erasesSavedState { SavedState.erase() }
    #endif
    guard let embedded = Bundle.main.url(forResource: "ryco-core", withExtension: "js") else {
      preconditionFailure("scripts/embed-core.sh puts the core into every build.")
    }
    core = RycoCore(
      configuration: .thisBuild(
        script: launch.coreURL.map { .remote($0) } ?? .file(embedded), hub: launch.hub),
      services: .system())
    gate = core.subscribe(to: AccessGateTopic())
    self.launch = launch
    // Before any link can arrive, so that its command waits for the core.
    Task { [core] in
      await core.start()
      if let link = launch.pairingLink {
        _ = try? await core.run(ConnectionPairCommand(link: link, label: ""))
      }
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
    let status = gate.state?.status
    // The first run and the workspace share a stack: neither starts with the other's screens.
    if let status, status != .hydrating, status != gateStatus {
      gateStatus = status
      router.reset()
    }
    switch status {
    case .none, .hydrating: return
    case .locked:
      let links = waitingLinks
      waitingLinks = links.first { $0.whileLocked == .wait }.map { [$0] } ?? []
      for link in links where link.whileLocked == .open { follow(link.target) }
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
      // Asks, and contacts nothing: a web page can open links too, and pairing trusts a machine.
      Task {
        _ = try? await core.run(
          ConnectionReviewPairingCommand(link: pairing.link, source: .opened))
        router.showAddMachine()
      }
    case .unknown: router.showsUnknownLink = true
    }
  }
}
