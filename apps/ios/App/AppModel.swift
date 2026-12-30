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
  let navigationTexts: TopicStore<NavigationTextsTopic>
  let connectionTexts: TopicStore<ConnectionTextsTopic>
  let router = Router()
  let launch: LaunchOptions
  /// Colors and text sizes, as chosen in Settings.
  let look: AppLook
  let reports: PhoneReports
  /// Reads replies aloud, one at a time.
  let reader: ReplyReader
  /// What iOS shows of the workspace outside the app.
  let outside: OutsideChats
  /// What was shared into the app and waits for a New Task form.
  let shares: IncomingShares
  #if DEBUG
    var showsDesignGallery = false
  #endif

  /// What leads to a screen: a link, or a tap on a notification, which names a chat.
  private enum Arrival {
    case link(String)
    case response(NotificationsRespondCommand)
  }

  /// Links and taps nobody has read yet, because the core does not run.
  @ObservationIgnored private var unreadLinks: [Arrival] = []
  @ObservationIgnored private var isReadingLinks = false
  /// Links that wait for the gate, oldest first.
  @ObservationIgnored private var waitingLinks: [NavigationResolveLinkCommand.Result] = []
  @ObservationIgnored private var gateStatus: AccessStatus?

  /// - Parameter core: a test's; the app makes its own.
  init(launch: LaunchOptions, core: RycoCore? = nil) {
    #if DEBUG
      if launch.erasesSavedState { SavedState.erase() }
    #endif
    FileExports.removeLeftovers()
    guard let embedded = Bundle.main.url(forResource: "ryco-core", withExtension: "js") else {
      preconditionFailure("scripts/embed-core.sh puts the core into every build.")
    }
    let core =
      core
      ?? RycoCore(
        configuration: .thisBuild(
          script: launch.coreURL.map { .remote($0) } ?? .file(embedded), hub: launch.hub),
        services: .system())
    self.core = core
    let gate = core.subscribe(to: AccessGateTopic())
    self.gate = gate
    navigationTexts = core.subscribe(to: NavigationTextsTopic())
    connectionTexts = core.subscribe(to: ConnectionTextsTopic())
    self.launch = launch
    look = AppLook(core: core)
    reports = PhoneReports(core: core)
    reader = ReplyReader(core: core)
    outside = OutsideChats(core: core)
    shares = IncomingShares(core: core, router: router) { gate.state?.status == .unlocked }
    CoreNotices.shared.words = navigationTexts
    let inbox = NotificationInbox.shared
    inbox.shows = { [weak core] question in
      // iOS waits for the answer, so not for a core that is still starting.
      guard let core, core.phase == .running else { return true }
      // Whoever cannot decide shows it.
      return (try? await core.run(question))?.shows ?? true
    }
    inbox.onResponse = { [weak self] response in Task { await self?.open(response) } }
    OutsideLinks.shared.onOpen = { [weak self] url in Task { await self?.open(url) } }
    // Before any link can arrive, so that its command waits for the core.
    Task { [core] in
      await core.start()
      if let link = launch.pairingLink {
        await core.attempt(ConnectionPairCommand(link: link, label: ""), orSay: (self.connectionTexts.state ?? .startup).pairFailed)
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
      if ConnectionLog.isLink(url) {
        await ConnectionLog.save(from: core)
        return
      }
    #endif
    if shares.take(url) { return }
    unreadLinks.append(.link(url.absoluteString))
    await readLinks()
  }

  /// A tap on a notification, or on one of its buttons.
  func open(_ response: NotificationsRespondCommand) async {
    unreadLinks.append(.response(response))
    await readLinks()
  }

  /// Has the core read the links that came, also those from before it ran.
  func readLinks() async {
    guard !isReadingLinks else { return }
    isReadingLinks = true
    defer { isReadingLinks = false }
    while let arrival = unreadLinks.first {
      switch arrival {
      case .link(let url):
        do throws(CommandError<NavigationResolveLinkCommand.Failure>) {
          waitingLinks.append(try await core.run(NavigationResolveLinkCommand(url: url)))
          gateDidChange()
        } catch {
          // The screen says that the core does not run, and offers to start it again.
          if error == .notRunning { return }
          CoreNotices.shared.say((navigationTexts.state ?? .startup).linkFailed, detail: error.message)
        }
        unreadLinks.removeFirst()
      case .response(let response):
        do throws(CommandError<NotificationsRespondCommand.Failure>) {
          let link = try await core.run(response).link
          // It is answered: from here on only its link is left to open.
          unreadLinks[0...0] = link.map { [.link($0)] } ?? []
        } catch {
          if error == .notRunning { return }
          CoreNotices.shared.say((navigationTexts.state ?? .startup).notificationFailed, detail: error.message)
          unreadLinks.removeFirst()
        }
      }
    }
  }

  /// Follows the links the gate held back, or drops them, as the core said to.
  func gateDidChange() {
    let status = gate.state?.status
    let opens = status == .unlocked && gateStatus != .unlocked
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
      if opens { shares.offer() }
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
        let review = await core.attempt(
          ConnectionReviewPairingCommand(link: pairing.link, source: .opened),
          orSay: (navigationTexts.state ?? .startup).pairingFailed)
        if review != nil { router.showAddMachine() }
      }
    case .unknown: router.showsUnknownLink = true
    }
  }
}
