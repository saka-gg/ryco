import RycoHandOver
import RycoRuntime
import SwiftUI

/// Puts what the core says may be seen outside the app there: the chat that waits for the person
/// among the quick actions, and the titles Shortcuts offers.
@MainActor final class OutsideChats {
  fileprivate let store: TopicStore<ShortcutsOutsideTopic>
  private let known = KnownChats.fromMainBundle()
  private let shares = ShareInbox.fromMainBundle()
  /// One after the other, so an older list never replaces a newer one.
  private var writing: Task<Void, Never>?

  init(core: RycoCore) { store = core.subscribe(to: ShortcutsOutsideTopic()) }

  fileprivate func showWaitingChat() {
    guard let state = store.state else { return }
    switch state.status {
    // The last run's stay until the core knows better.
    case .starting: return
    case .locked, .open:
      UIApplication.shared.shortcutItems = state.needsYou.map { chat in
        [
          UIApplicationShortcutItem(
            type: "chat", localizedTitle: chat.title, localizedSubtitle: chat.reason,
            icon: UIApplicationShortcutIcon(systemImageName: "bubble.left.and.exclamationmark.bubble.right"),
            userInfo: ["path": chat.path as NSString])
        ]
      } ?? []
    }
  }

  fileprivate func saveChats() {
    guard let known, let status = store.state?.status, status != .starting else { return }
    let chats = store.lists.chats.rows.map {
      KnownChat(id: $0.value.id, title: $0.value.title, path: $0.value.path)
    }
    let previous = writing
    writing = Task.detached(priority: .utility) {
      await previous?.value
      if status == .locked {
        known.removeAll()
      } else {
        // Fails while the phone is locked; the next change writes it.
        try? known.write(chats)
      }
    }
  }

  /// A share whose sheet could not open the app, and shares nobody came back for.
  fileprivate func lookForShares() {
    guard let shares else { return }
    if let id = shares.takeUnopened() { OutsideLinks.shared.open(ShareInbox.path(of: id)) }
    Task.detached(priority: .utility) { shares.removeStale() }
  }
}

struct OutsideFollower: ViewModifier {
  let chats: OutsideChats

  @Environment(\.scenePhase) private var scenePhase

  func body(content: Content) -> some View {
    content
      .onChange(of: chats.store.state, initial: true) {
        chats.showWaitingChat()
        chats.saveChats()
      }
      .onChange(of: chats.store.lists.chats.rows.map(\.value)) { chats.saveChats() }
      .onChange(of: scenePhase, initial: true) {
        if scenePhase == .active { chats.lookForShares() }
      }
  }
}
