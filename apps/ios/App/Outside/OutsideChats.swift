import RycoHandOver
import RycoRuntime
import SwiftUI
import UserNotifications

/// Puts what the core says may be seen outside the app there: the chat that waits for the person
/// among the quick actions, and the titles Shortcuts offers.
@MainActor final class OutsideChats {
  fileprivate let store: TopicStore<ShortcutsOutsideTopic>
  private let core: RycoCore
  private let known = KnownChats.fromMainBundle()
  /// One after the other, so an older list never replaces a newer one.
  private var writing: Task<Void, Never>?

  init(core: RycoCore) {
    self.core = core
    store = core.subscribe(to: ShortcutsOutsideTopic())
  }

  /// The icon's menu shows a title only where a notification may show one.
  fileprivate func reportPreviews() async {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    core.keep(ShortcutsReportPreviewsCommand(shown: settings.showPreviewsSetting != .never))
  }

  fileprivate func showWaitingChat() {
    guard let state = store.state else { return }
    let application = UIApplication.shared
    switch state.status {
    case .starting:
      // The last run's stays until the core knows better, unless its machine is gone.
      guard let machines = state.machines else { return }
      application.shortcutItems?.removeAll { item in
        guard let machine = item.userInfo?["environmentId"] as? String else { return true }
        return !machines.contains(machine)
      }
    case .locked, .open:
      application.shortcutItems = state.needsYou.map { chat in
        [
          UIApplicationShortcutItem(
            type: "chat", localizedTitle: chat.title, localizedSubtitle: chat.reason,
            icon: UIApplicationShortcutIcon(
              systemImageName: "bubble.left.and.exclamationmark.bubble.right"),
            userInfo: [
              "path": chat.path as NSString, "environmentId": chat.environmentId as NSString,
            ])
        ]
      } ?? []
    }
  }

  fileprivate func saveChats() {
    guard let known, let state = store.state else { return }
    let chats = store.lists.chats.rows.map {
      KnownChat(
        id: $0.value.id, environmentId: $0.value.environmentId, title: $0.value.title,
        path: $0.value.path)
    }
    let previous = writing
    writing = Task.detached(priority: .utility) {
      await previous?.value
      switch state.status {
      case .starting: if let machines = state.machines { known.keepOnly(Set(machines)) }
      case .locked: known.removeAll()
      // Fails while the phone is locked; the next change writes it.
      case .open: try? known.write(chats)
      }
    }
  }
}

struct OutsideFollower: ViewModifier {
  let chats: OutsideChats
  let shares: IncomingShares
  let router: Router

  @Environment(\.scenePhase) private var scenePhase

  func body(content: Content) -> some View {
    content
      .onChange(of: chats.store.state, initial: true) {
        chats.showWaitingChat()
        chats.saveChats()
      }
      .onChange(of: chats.store.lists.chats.rows.map(\.value)) { chats.saveChats() }
      .onChange(of: scenePhase, initial: true) {
        guard scenePhase == .active else { return }
        shares.appDidBecomeActive()
        Task { await chats.reportPreviews() }
      }
      .onChange(of: router.hasNewTask) { _, isOpen in if !isOpen { shares.formDidClose() } }
      .onChange(of: router.hasSheet) { _, isOpen in if !isOpen { shares.offer() } }
  }
}
