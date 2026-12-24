import Observation
import RycoRuntime
import SwiftUI

/// What the reader can do in one chat. Every rule about whether it may be done is the core's; this
/// runs the commands and holds what they ask or answer with while it is on screen.
@MainActor @Observable final class ThreadActions {
  struct Notice: Equatable {
    var title: String
    var detail: String
  }

  struct Revert: Equatable {
    var messageId: String
    var target: ThreadRevertTarget
    var choice: ThreadRevertChoiceCommand.Result
  }

  struct PlanFile: Equatable {
    var planId: String
    var path: String
  }

  let environmentId: String
  let threadId: String

  /// What did not work, or what the machine said about what did.
  var notice: Notice?
  /// Which way back the reader has to choose.
  var revert: Revert?
  /// The plan whose place in the workspace is being typed.
  var planFile: PlanFile?
  /// The attachment open over the screen.
  var openedFile: URL?
  /// A plan on its way to the share sheet.
  var sharedFile: URL?

  @ObservationIgnored private let core: RycoCore
  @ObservationIgnored private let files: ThreadFiles

  init(core: RycoCore, environmentId: String, threadId: String) {
    self.core = core
    self.environmentId = environmentId
    self.threadId = threadId
    files = ThreadFiles()
  }

  /// Runs a command whose failure belongs in an alert.
  @discardableResult
  private func run<Command: BridgeCommand>(
    _ command: Command, orSay title: String
  ) async -> Command.Result? {
    do {
      return try await core.run(command)
    } catch {
      if error != .cancelled { notice = Notice(title: title, detail: error.message) }
      return nil
    }
  }

  /// Runs an answer. A failure the machine or the core names is on its card already.
  private func answer<Command: BridgeCommand>(_ command: Command) {
    Task {
      do throws(CommandError<Command.Failure>) {
        _ = try await core.run(command)
      } catch {
        switch error {
        case .cancelled: break
        case .failed(let code, _) where code.rawValue == "failed": break
        case .failed, .notRunning, .unexpected:
          notice = Notice(title: "Not sent", detail: error.message)
        }
      }
    }
  }

  // MARK: Reading

  func loadOlder(_ trigger: ThreadOlderTrigger, readerDragged: Bool) {
    Task {
      // The row at the start says that it failed.
      _ = try? await core.run(
        ThreadLoadOlderCommand(
          environmentId: environmentId, threadId: threadId, trigger: trigger,
          readerDragged: readerDragged))
    }
  }

  /// The row that shows a message, once the history around it is there.
  func row(showing messageId: String) async -> String? {
    let title = "Message not found"
    guard
      let result = await run(
        ThreadShowMessageCommand(
          environmentId: environmentId, threadId: threadId, messageId: messageId), orSay: title)
    else { return nil }
    if result.rowId == nil {
      notice = Notice(title: title, detail: "It is no longer in this chat.")
    }
    return result.rowId
  }

  func text(of messageId: String) async throws -> String {
    try await core.run(
      ThreadReadMessageTextCommand(
        environmentId: environmentId, threadId: threadId, messageId: messageId)
    ).text
  }

  /// Answers with why it did not work.
  func showWholeMessage(_ messageId: String) async -> String? {
    do {
      _ = try await core.run(
        ThreadShowWholeMessageCommand(
          environmentId: environmentId, threadId: threadId, messageId: messageId))
      return nil
    } catch {
      return error.message
    }
  }

  func retryStep(_ stepId: String) {
    Task {
      await run(
        ThreadRetryStepCommand(environmentId: environmentId, threadId: threadId, stepId: stepId),
        orSay: "Could not load the output")
    }
  }

  /// An attachment as a file on this device, read once while the chat is open.
  func file(_ attachment: ThreadAttachment, of messageId: String) async throws -> URL {
    if let url = files.url(of: attachment) { return url }
    let answer = try await core.run(
      ThreadReadAttachmentCommand(
        environmentId: environmentId, threadId: threadId, messageId: messageId,
        attachmentId: attachment.id))
    return try await files.save(answer.base64, of: attachment)
  }

  // MARK: Cards

  func answerApproval(_ requestId: String, allow: Bool) {
    answer(
      ThreadAnswerApprovalCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId, allow: allow))
  }

  func choose(_ option: String, for questionId: String, of requestId: String) {
    answer(
      ThreadChooseAnswerCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId,
        questionId: questionId, option: option))
  }

  func write(_ text: String, for questionId: String, of requestId: String) {
    answer(
      ThreadWriteAnswerCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId,
        questionId: questionId, text: text))
  }

  func submitAnswers(_ requestId: String) {
    answer(
      ThreadSubmitAnswersCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId))
  }

  func dismissQuestion(_ requestId: String) {
    answer(
      ThreadDismissQuestionCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId))
  }

  func answerSecret(_ requestId: String, value: String) {
    answer(
      ThreadAnswerSecretCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId, value: value))
  }

  func declineSecret(_ requestId: String) {
    answer(
      ThreadDeclineSecretCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId))
  }

  func finishUserAction(_ requestId: String, done: Bool) {
    answer(
      ThreadFinishUserActionCommand(
        environmentId: environmentId, threadId: threadId, requestId: requestId, done: done))
  }

  func decide(_ proposalId: String, approve: Bool) {
    answer(
      ThreadDecideProposalCommand(
        environmentId: environmentId, threadId: threadId, proposalId: proposalId, approve: approve))
  }

  // MARK: Going back

  func askRevert(_ target: ThreadRevertTarget, messageId: String) async {
    guard
      let choice = await run(
        ThreadRevertChoiceCommand(
          environmentId: environmentId, threadId: threadId, messageId: messageId, target: target),
        orSay: target == .edit ? "Could not go back" : "Could not undo the changes")
    else { return }
    revert = Revert(messageId: messageId, target: target, choice: choice)
  }

  func carryOut(_ revert: Revert, _ mode: ThreadRevertMode) {
    Task {
      let result = await run(
        ThreadRevertCommand(
          environmentId: environmentId, threadId: threadId, messageId: revert.messageId,
          target: revert.target, mode: mode),
        orSay: revert.target == .edit ? "Could not go back" : "Could not undo the changes")
      if let said = result?.notice { notice = Notice(title: said.title, detail: said.detail) }
    }
  }

  // MARK: Plans

  /// Answers with the new chat's id when the plan went to one.
  func implementPlan(_ planId: String, inNewChat: Bool) async -> String? {
    await run(
      ThreadImplementPlanCommand(
        environmentId: environmentId, threadId: threadId, planId: planId, inNewChat: inNewChat),
      orSay: "Could not start the plan")?.threadId
  }

  func exportPlan(_ planId: String) async -> ThreadExportPlanCommand.Result? {
    await run(
      ThreadExportPlanCommand(environmentId: environmentId, threadId: threadId, planId: planId),
      orSay: "Could not read the plan")
  }

  func sharePlan(_ planId: String) async {
    guard let plan = await exportPlan(planId) else { return }
    sharedFile = try? files.save(plan.contents, named: plan.filename)
  }

  func savePlan(_ file: PlanFile) {
    Task {
      let saved = await run(
        ThreadSavePlanCommand(
          environmentId: environmentId, threadId: threadId, planId: file.planId, path: file.path),
        orSay: "Could not save the plan")
      if saved != nil { notice = Notice(title: "Plan saved", detail: file.path) }
    }
  }

  // MARK: The chat

  func rename(_ title: String) {
    Task {
      await run(
        ThreadRenameCommand(environmentId: environmentId, threadId: threadId, title: title),
        orSay: "Could not rename the chat")
    }
  }

  func setSettled(_ settled: Bool) {
    Task {
      await run(
        ThreadSetSettledCommand(
          environmentId: environmentId, threadId: threadId, settled: settled),
        orSay: settled ? "Could not settle the chat" : "Could not reopen the chat")
    }
  }

  func setArchived(_ archived: Bool) async -> Bool {
    await run(
      ThreadSetArchivedCommand(
        environmentId: environmentId, threadId: threadId, archived: archived),
      orSay: archived ? "Could not archive the chat" : "Could not restore the chat") != nil
  }

  func delete() async -> Bool {
    await run(
      ThreadDeleteChatCommand(environmentId: environmentId, threadId: threadId),
      orSay: "Could not delete the chat") != nil
  }

  func compact() {
    Task {
      await run(
        ThreadCompactCommand(environmentId: environmentId, threadId: threadId),
        orSay: "Could not compact the chat")
    }
  }

  func stopSession() {
    Task {
      await run(
        ThreadStopSessionCommand(environmentId: environmentId, threadId: threadId),
        orSay: "Could not stop the session")
    }
  }

  func run(_ action: ThreadBannerActionKind, of banner: ThreadBannerKind) {
    // The banner says what went wrong.
    answer(
      ThreadRunBannerActionCommand(
        environmentId: environmentId, threadId: threadId, banner: banner, action: action))
  }
}

/// The files of one open chat, in a folder that goes when the chat closes.
private final class ThreadFiles: Sendable {
  private let folder = FileManager.default.temporaryDirectory
    .appending(path: "thread-files/\(UUID().uuidString)", directoryHint: .isDirectory)

  deinit { try? FileManager.default.removeItem(at: folder) }

  func url(of attachment: ThreadAttachment) -> URL? {
    let url = place(attachment)
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  @concurrent func save(_ base64: String, of attachment: ThreadAttachment) async throws -> URL {
    guard let data = Data(base64Encoded: base64) else { throw CocoaError(.fileReadCorruptFile) }
    return try write(data, to: place(attachment))
  }

  func save(_ text: String, named name: String) throws -> URL {
    try write(Data(text.utf8), to: folder.appending(path: Self.plain(name)))
  }

  private func write(_ data: Data, to url: URL) throws -> URL {
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url, options: [.atomic, .completeFileProtection])
    return url
  }

  /// Named as it was sent: the preview shows that, and its ending says what it is.
  private func place(_ attachment: ThreadAttachment) -> URL {
    folder.appending(path: Self.plain(attachment.id)).appending(path: Self.plain(attachment.name))
  }

  /// A name from another machine is never a way out of the folder.
  private static func plain(_ name: String) -> String {
    let plain = name.replacing("/", with: "_").replacing("\0", with: "")
    return plain.isEmpty || plain.allSatisfy { $0 == "." } ? "file" : plain
  }
}
