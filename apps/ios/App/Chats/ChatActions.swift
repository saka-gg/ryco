import RycoDesign
import RycoRuntime
import SwiftUI
import UIKit

/// Runs what a row's menu and swipes offer. The core decides what that is; this shows it: the row
/// sliding out, the haptics, the custom snooze form and what went wrong.
@MainActor @Observable final class ChatActions {
  struct SnoozeRequest: Identifiable {
    let id = UUID()
    let rowId: String
    let swipe: RycoSwipeRowState
  }

  /// What a long press shows of a chat.
  struct Details: Identifiable {
    let id = UUID()
    let rowId: String
    let details: ChatsDetails
    let swipe: RycoSwipeRowState
  }

  /// Asks for a group's name.
  struct Naming: Identifiable {
    let id = UUID()
    let rowId: String
    let form: ChatsGroupName
  }

  /// Asks before a group's finished chats go to the archive.
  struct Archiving: Identifiable {
    let id = UUID()
    let rowId: String
    let question: ChatsGroupArchive
  }

  /// What went wrong, for an alert.
  var failure: ChatsFailure?
  var details: Details?
  /// Says for a moment that something was done.
  fileprivate(set) var note: RycoToast?
  /// The chat to ask a snooze time for.
  var snoozing: SnoozeRequest?
  var naming: Naming?
  var archiving: Archiving?
  /// What the forms and alerts of an action say. They come with the way back.
  fileprivate(set) var words: ChatsActionWords?
  @ObservationIgnored fileprivate var core: RycoCore?
  @ObservationIgnored fileprivate var router: Router?
  @ObservationIgnored private var forgetting: Task<Void, Never>?

  func run(_ action: ChatsRowAction, on rowId: String, swipe: RycoSwipeRowState) {
    Task {
      await run(slidingOut: action.dismisses ? swipe : nil) {
        core throws(CommandError<NoFailure>) in
        let command = ChatsRunActionCommand(rowId: rowId, actionId: action.id)
        switch try await core.run(command).outcome {
        case .done: if action.icon == .pin { UISelectionFeedbackGenerator().selectionChanged() }
        case .copy(let copy):
          Self.copy(copy.text)
          say(copy.message)
        case .askSnoozeTime: snoozing = SnoozeRequest(rowId: rowId, swipe: swipe)
        case .openChat(let chat):
          open(environmentId: chat.environmentId, threadId: chat.threadId, rowId: chat.rowId)
        case .askGroupName(let ask): naming = Naming(rowId: rowId, form: ask.form)
        case .askArchive(let ask): archiving = Archiving(rowId: rowId, question: ask.question)
        case .failed(let failed): return failed.failure
        }
        return nil
      }
    }
  }

  func open(environmentId: String, threadId: String, rowId: String) {
    core?.send(ChatsOpenedCommand(rowId: rowId))
    router?.open(ThreadRoute(environmentId: environmentId, threadId: threadId))
  }

  func archive(_ request: Archiving) {
    Task {
      await run(slidingOut: nil) { core throws(CommandError<NoFailure>) in
        try await core.run(
          ChatsArchiveGroupCommand(rowId: request.rowId, chatIds: request.question.chatIds)
        ).failure
      }
    }
  }

  func snooze(_ request: SnoozeRequest, until: String) {
    Task {
      await run(slidingOut: request.swipe) { core throws(CommandError<NoFailure>) in
        try await core.run(ChatsSnoozeUntilCommand(rowId: request.rowId, until: until)).failure
      }
    }
  }

  func restore(rowId: String, swipe: RycoSwipeRowState) {
    Task {
      await run(slidingOut: swipe) { core throws(CommandError<NoFailure>) in
        try await core.run(ChatsRestoreCommand(rowId: rowId)).failure
      }
    }
  }

  func showDetails(of rowId: String, swipe: RycoSwipeRowState) {
    Task {
      guard let details = await core?.attempt(ChatsDetailsCommand(rowId: rowId))?.details
      else { return }
      self.details = Details(rowId: rowId, details: details, swipe: swipe)
    }
  }

  func retryConnections() {
    Task {
      if let answer = await core?.attempt(ChatsRetryConnectionsCommand()) { say(answer.message) }
    }
  }

  private func say(_ message: String) {
    // Below the numbers of the core's notices, with which it shares its place.
    note = RycoToast(id: (note?.id ?? 0) - 1, message: message)
    forgetting?.cancel()
    forgetting = Task {
      try? await Task.sleep(for: .seconds(5))
      if !Task.isCancelled { note = nil }
    }
  }

  fileprivate func dismissNote() {
    forgetting?.cancel()
    note = nil
  }

  static func copy(_ text: String) {
    UIPasteboard.general.string = text
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
  }

  /// The row leaves first and only then the command goes, so that the list does not change under
  /// the animation. A failure brings the row back.
  private func run(
    slidingOut swipe: RycoSwipeRowState?,
    _ command: (RycoCore) async throws(CommandError<NoFailure>) -> ChatsFailure?
  ) async {
    guard let core else { return }
    await swipe?.dismiss()
    do {
      if let failure = try await command(core) {
        swipe?.restore()
        self.failure = failure
      } else {
        swipe?.committed()
      }
    } catch {
      swipe?.restore()
      failure = failed(error)
    }
  }

  func failed(_ error: CommandError<NoFailure>) -> ChatsFailure {
    ChatsFailure(title: words?.failed ?? "", message: error.message)
  }
}

extension View {
  /// Gives the rows inside their actions, and shows what those ask for.
  func chatActions(_ actions: ChatActions) -> some View {
    modifier(ChatActionsModifier(actions: actions))
  }

  /// The way back from the last action, and what else is worth a word, above the bottom edge.
  /// Inside ``chatActions(_:)``, which has its words from here.
  /// - Parameter trailingInset: the room of a button beside it.
  func chatUndoToast(bottomInset: CGFloat = 76, trailingInset: CGFloat = 21) -> some View {
    modifier(ChatUndoToast(bottomInset: bottomInset, trailingInset: trailingInset))
  }
}

private struct ChatActionsModifier: ViewModifier {
  @Bindable var actions: ChatActions

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  /// What was chosen in the panel. It runs once that is gone: a dialog it opens takes the keyboard.
  @State private var chosen: (() -> Void)?

  func body(content: Content) -> some View {
    content
      .environment(actions)
      .onChange(of: ObjectIdentifier(core), initial: true) { actions.core = core }
      .onChange(of: ObjectIdentifier(router), initial: true) { actions.router = router }
      .rycoDialog(item: $actions.naming) { request in
        GroupNameForm(
          rowId: request.rowId, form: request.form, cancelLabel: actions.words?.cancel ?? "",
          actions: actions
        ) {
          if actions.naming?.id == request.id { actions.naming = nil }
        }
      }
      .rycoDialog(item: $actions.archiving) { request in
        GroupArchiveQuestion(
          question: request.question, cancelLabel: actions.words?.cancel ?? ""
        ) { confirmed in
          // A second tap while it leaves.
          guard actions.archiving?.id == request.id else { return }
          actions.archiving = nil
          if confirmed { actions.archive(request) }
        }
      }
      .rycoDialog(item: $actions.snoozing) { request in
        if let words = actions.words {
          CustomSnoozeForm(
            words: words,
            onCancel: { actions.snoozing = nil },
            onSnooze: { until in
              // Cancelled while the answer was on its way.
              guard actions.snoozing?.id == request.id else { return }
              actions.snoozing = nil
              actions.snooze(request, until: until)
            })
        }
      }
      .rycoPanel(
        item: $actions.details, place: { _ in .front },
        onDismiss: {
          chosen?()
          chosen = nil
        }
      ) { shown in
        RycoDetailsPanel(
          shown.details.title, facts: shown.details.facts.map { .init($0.label, $0.value) },
          entries: shown.details.actions.map(RycoPanelEntry.init)
        ) { id in
          if let action = shown.details.actions.first(where: { $0.id == id }) {
            chosen = { actions.run(action, on: shown.rowId, swipe: shown.swipe) }
          }
          actions.details = nil
        }
      }
      .rycoAlert(
        actions.failure?.title ?? "",
        isPresented: Binding { actions.failure != nil } set: { if !$0 { actions.failure = nil } },
        presenting: actions.failure
      ) { _ in
      } message: {
        Text($0.message)
      }
  }
}

private struct ChatUndoToast: ViewModifier {
  let bottomInset: CGFloat
  let trailingInset: CGFloat

  @Environment(RycoCore.self) private var core
  @Environment(ChatActions.self) private var actions
  @State private var store: TopicStore<ChatsUndoTopic>?
  @State private var failure: ChatsFailure?

  func body(content: Content) -> some View {
    content
      .rycoToast(
        actions.note ?? toast, bottomInset: bottomInset, trailingInset: trailingInset,
        onAction: undo
      ) {
        if $0.id < 0 {
          actions.dismissNote()
        } else {
          core.send(ChatsDismissUndoCommand(noticeId: $0.id))
        }
      }
      .onChange(of: ObjectIdentifier(core), initial: true) {
        store = store ?? core.subscribe(to: ChatsUndoTopic())
      }
      .onChange(of: store?.state?.words, initial: true) { _, words in
        if let words { actions.words = words }
      }
      .rycoAlert(
        failure?.title ?? "", isPresented: Binding { failure != nil } set: { if !$0 { failure = nil } },
        presenting: failure
      ) { _ in
      } message: {
        Text($0.message)
      }
  }

  private var toast: RycoToast? {
    store?.state?.notice.map {
      RycoToast(
        id: $0.id, message: $0.message, detail: $0.detail,
        actionTitle: $0.actionLabel, actionAccessibilityLabel: $0.undoLabel,
        isActionDisabled: $0.undoDisabled)
    }
  }

  private func undo(_ toast: RycoToast) {
    Task {
      do throws(CommandError<NoFailure>) {
        failure = try await core.run(ChatsUndoCommand(noticeId: toast.id)).failure
      } catch {
        failure = actions.failed(error)
      }
    }
  }
}
