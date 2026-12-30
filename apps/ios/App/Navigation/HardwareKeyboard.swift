import RycoRuntime
import SwiftUI

/// What a hardware keyboard can do where the app is. The core decides; iOS lists the shortcuts
/// while Command is held.
struct HardwareShortcuts: View {
  let topic: KeyboardShortcutsTopic

  @Environment(\.navigationTexts) private var texts
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  /// Not a `TopicReader`: without them the app works as it does without a keyboard, so there is
  /// no loading or failure to show.
  @State private var store: TopicStore<KeyboardShortcutsTopic>?

  var body: some View {
    ZStack {
      ForEach(store?.topic == topic ? store?.lists.shortcuts.rows ?? [] : []) { row in
        if let key = row.value.key.first {
          Button(row.value.title) { run(row.value) }
            .keyboardShortcut(
              KeyEquivalent(key), modifiers: row.value.shift ? [.command, .shift] : .command)
        }
      }
    }
    .onChange(of: topic, initial: true) {
      if store?.topic != topic { store = core.subscribe(to: topic) }
    }
    // Drawn, but not to be seen, touched or read: iOS leaves out the shortcuts of a hidden view.
    .opacity(0)
    .frame(width: 0, height: 0)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  private func run(_ shortcut: KeyboardKeyCommand) {
    switch shortcut.action {
    case .newTask: router.open(NewTaskRoute())
    case .search: router.open(SearchRoute())
    case .back: router.close()
    case .files, .terminal, .review:
      if let chat = router.chatInFront { router.open(tool(shortcut.action, of: chat)) }
    case .chat:
      guard let position = shortcut.position else { return }
      Task {
        guard
          let chat = await core.attempt(
            ChatsOpenAtCommand(position: position), orSay: texts.chatFailed)?.chat
        else { return }
        router.openOverSheets(
          ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
      }
    }
  }

  private func tool(_ action: KeyboardAction, of chat: NotificationsChat) -> any AppRoute {
    switch action {
    case .terminal:
      ThreadTerminalRoute(environmentId: chat.environmentId, threadId: chat.threadId)
    case .review: ThreadReviewRoute(environmentId: chat.environmentId, threadId: chat.threadId)
    default: ThreadFilesRoute(environmentId: chat.environmentId, threadId: chat.threadId)
    }
  }
}

extension Router {
  /// Where the app is, for the shortcuts that apply there.
  var shortcuts: KeyboardShortcutsTopic {
    let tab = stage(of: tab)
    return KeyboardShortcutsTopic(
      tab: self.tab.rawValue, screen: tab.path.last?.name.rawValue,
      front: (top.path.last ?? top.root)?.name.rawValue, inSheet: tab.modal != nil,
      chat: chatInFront.map {
        KeyboardChat(environmentId: $0.environmentId, threadId: $0.threadId)
      })
  }
}
