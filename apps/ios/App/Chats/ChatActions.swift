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

  /// What went wrong, for an alert.
  var failure: ChatsFailure?
  /// The chat to ask a snooze time for.
  var snoozing: SnoozeRequest?
  @ObservationIgnored fileprivate var core: RycoCore?

  func run(_ action: ChatsRowAction, on rowId: String, swipe: RycoSwipeRowState) {
    Task {
      await run(slidingOut: action.dismisses ? swipe : nil) {
        core throws(CommandError<NoFailure>) in
        let command = ChatsRunActionCommand(rowId: rowId, actionId: action.id)
        switch try await core.run(command).outcome {
        case .done: break
        case .pinChanged: UISelectionFeedbackGenerator().selectionChanged()
        case .copy(let copy): Self.copy(copy.text)
        case .askSnoozeTime: snoozing = SnoozeRequest(rowId: rowId, swipe: swipe)
        case .failed(let failed): return failed.failure
        }
        return nil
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
      failure = ChatsFailure(title: "That did not work", message: error.message)
    }
  }
}

extension View {
  /// Gives the rows inside their actions, and shows what those ask for.
  func chatActions(_ actions: ChatActions) -> some View {
    modifier(ChatActionsModifier(actions: actions))
  }

  /// The way back from the last action, above the floating button.
  func chatUndoToast() -> some View { modifier(ChatUndoToast()) }
}

private struct ChatActionsModifier: ViewModifier {
  @Bindable var actions: ChatActions

  @Environment(RycoCore.self) private var core

  func body(content: Content) -> some View {
    content
      .environment(actions)
      .onChange(of: ObjectIdentifier(core), initial: true) { actions.core = core }
      .rycoDialog(item: $actions.snoozing) { request in
        CustomSnoozeForm(
          onCancel: { actions.snoozing = nil },
          onSnooze: { until in
            // Cancelled while the answer was on its way.
            guard actions.snoozing?.id == request.id else { return }
            actions.snoozing = nil
            actions.snooze(request, until: until)
          })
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
  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<ChatsUndoTopic>?
  @State private var failure: ChatsFailure?

  func body(content: Content) -> some View {
    content
      .rycoToast(toast, onAction: undo) { core.send(ChatsDismissUndoCommand(noticeId: $0.id)) }
      .onChange(of: ObjectIdentifier(core), initial: true) {
        store = store ?? core.subscribe(to: ChatsUndoTopic())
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
        actionTitle: $0.undoDisabled ? "Undoing…" : "Undo", actionAccessibilityLabel: $0.undoLabel,
        isActionDisabled: $0.undoDisabled)
    }
  }

  private func undo(_ toast: RycoToast) {
    Task {
      do throws(CommandError<NoFailure>) {
        failure = try await core.run(ChatsUndoCommand(noticeId: toast.id)).failure
      } catch {
        failure = ChatsFailure(title: "That did not work", message: error.message)
      }
    }
  }
}
