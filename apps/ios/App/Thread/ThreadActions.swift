import Observation
import RycoMarkdown
import RycoPlatform
import RycoRuntime
import SwiftUI

enum ThreadSheet: Identifiable, Hashable {
  case agents, artifacts, context, goal, pullRequestWatch, sideChat
  /// A new chat from the reply with this id.
  case fork(messageId: String)

  var id: Self { self }
}

@dynamicMemberLookup struct ThreadWords {
  fileprivate let state: ThreadWordsTopic.State?

  subscript(dynamicMember word: KeyPath<ThreadWordsTopic.State, String>) -> String {
    state?[keyPath: word] ?? ""
  }
}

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

  /// What the machine said about something that worked. What did not goes to `CoreNotices`.
  var notice: Notice?
  /// Which way back the reader has to choose.
  var revert: Revert?
  /// The plan whose place in the workspace is being typed.
  var planFile: PlanFile?
  /// The attachment open over the screen.
  var opened: ThreadOpened?
  /// The pages in the conversation, last looked at last: a row that scrolls back finds its page
  /// as it was, and read.
  @ObservationIgnored private var pages: [(id: String, model: PageModel)] = []
  /// A page in the conversation that wants to write to the chat.
  var askingPage: PageModel?
  /// The machine answers: what could not be read before is tried again then.
  var isOnline = false
  /// What is open beside the conversation.
  var sheet: ThreadSheet?
  /// Whether the reader is looking for a text in the chat.
  var isFinding = false
  /// What is being written to agents, by agent: closing their list keeps it.
  var agentMessages: [String: String] = [:]
  /// Those a message is on its way to.
  private(set) var messagedAgents: Set<String> = []
  /// The goal being written, while it is: closing its sheet keeps it.
  var goalDraft: String?
  private(set) var isChangingGoal = false
  /// A plan on its way to the share sheet.
  var sharedFile: URL?

  /// The images in the conversation as it is loaded, for the gallery. The feed knows them.
  @ObservationIgnored var images: () -> [ThreadOpened] = { [] }
  /// The tiles read so far: a row that scrolls back does not ask the machine again.
  @ObservationIgnored let tiles = NSCache<NSString, UIImage>()

  /// The fixed labels of what opens from a chat, in the reader's language.
  var words: ThreadWords { ThreadWords(state: wordStore?.state) }
  /// Set once the screen shows, and kept with it.
  var wordStore: TopicStore<ThreadWordsTopic>?

  @ObservationIgnored private let core: RycoCore
  @ObservationIgnored private let files: ThreadFiles

  init(core: RycoCore, environmentId: String, threadId: String) {
    self.core = core
    self.environmentId = environmentId
    self.threadId = threadId
    files = ThreadFiles()
  }

  func page(_ attachment: ThreadAttachment) -> PageModel {
    let id = "\(attachment.messageId) \(attachment.id)"
    let known = pages.firstIndex { $0.id == id }.map { pages.remove(at: $0).model }
    let model = known ?? PageModel(isInPlace: true)
    pages.append((id, model))
    // More than are ever near the screen; one that was let go is read again.
    if pages.count > 12 { pages.removeFirst() }
    return model
  }

  /// Runs an answer. One the machine did not take is no failure here: its card says so.
  private func answer<Command: BridgeCommand>(_ command: Command) {
    core.send(command, orSay: "Not sent")
  }

  // MARK: Reading

  func loadOlder(_ trigger: ThreadOlderTrigger, readerDragged: Bool) {
    // The row at the start says when the machine did not answer.
    core.send(
      ThreadLoadOlderCommand(
        environmentId: environmentId, threadId: threadId, trigger: trigger,
        readerDragged: readerDragged), orSay: "Could not load older messages")
  }

  /// The row that shows a message, once the history around it is there.
  func row(
    showing messageId: String, orSay title: String = "Message not found"
  ) async -> String? {
    guard
      let result = await core.attempt(
        ThreadShowMessageCommand(
          environmentId: environmentId, threadId: threadId, messageId: messageId), orSay: title)
    else { return nil }
    if result.rowId == nil {
      notice = Notice(title: title, detail: "It is no longer in this chat.")
    }
    return result.rowId
  }

  // MARK: Finding

  func find(_ query: String) {
    core.send(
      ThreadFindCommand(environmentId: environmentId, threadId: threadId, query: query),
      orSay: words.searchFailed)
  }

  func findStep(_ direction: ThreadFindDirection) {
    core.send(
      ThreadFindStepCommand(
        environmentId: environmentId, threadId: threadId, direction: direction),
      orSay: words.searchFailed)
  }

  /// The row of a match, or nil after saying why there is none.
  func foundRow(of messageId: String) async -> String? {
    await row(showing: messageId, orSay: words.matchFailed)
  }

  func loadOlderArtifacts() {
    // The row that asked says when the machine did not answer.
    core.send(
      ThreadLoadOlderArtifactsCommand(environmentId: environmentId, threadId: threadId),
      orSay: words.olderArtifactsFailed)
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
      await core.attempt(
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

  func tile(of image: ThreadOpened) -> UIImage? { tiles.object(forKey: image.id as NSString) }

  /// An attachment as a file, or nil once it was said why not.
  func readable(_ attachment: ThreadAttachment, of messageId: String) async -> URL? {
    do {
      return try await file(attachment, of: messageId)
    } catch let error as CommandError<ThreadReadAttachmentCommand.Failure> {
      if error != .cancelled {
        CoreNotices.shared.say(words.openFailed, detail: error.message)
      }
    } catch {
      CoreNotices.shared.say(
        words.openFailed, detail: error.localizedDescription)
    }
    return nil
  }

  /// A small copy of an image, for its tile. Nil when only a large original is there, which the
  /// reader has to ask for.
  func preview(
    of attachment: ThreadAttachment, in messageId: String, asked: Bool
  ) async throws -> Data? {
    try await core.run(
      ThreadReadAttachmentPreviewCommand(
        environmentId: environmentId, threadId: threadId, messageId: messageId,
        attachmentId: attachment.id, asked: asked)
    ).base64.flatMap { Data(base64Encoded: $0) }
  }

  /// An image in a message's markdown, from where the core says it is.
  func image(_ link: MarkdownLink, asked: Bool) async throws -> MarkdownImage {
    let answer = try await core.run(
      ThreadLoadImageCommand(
        environmentId: environmentId, threadId: threadId, source: link.source, asked: asked))
    switch answer.image {
    case .data(let image):
      guard let data = Data(base64Encoded: image.base64) else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return .data(data)
    case .fetch(let image):
      guard let url = URL(string: image.url) else { throw URLError(.badURL) }
      return .data(try await RemoteImages.shared.data(from: url))
    case .ask(let image): return .ask(label: image.label)
    }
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
      let choice = await core.attempt(
        ThreadRevertChoiceCommand(
          environmentId: environmentId, threadId: threadId, messageId: messageId, target: target),
        orSay: target == .edit ? "Could not go back" : "Could not undo the changes")
    else { return }
    revert = Revert(messageId: messageId, target: target, choice: choice)
  }

  func carryOut(_ revert: Revert, _ mode: ThreadRevertMode) {
    Task {
      let result = await core.attempt(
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
    await core.attempt(
      ThreadImplementPlanCommand(
        environmentId: environmentId, threadId: threadId, planId: planId, inNewChat: inNewChat),
      orSay: "Could not start the plan")?.threadId
  }

  func exportPlan(_ planId: String) async -> ThreadExportPlanCommand.Result? {
    await core.attempt(
      ThreadExportPlanCommand(environmentId: environmentId, threadId: threadId, planId: planId),
      orSay: "Could not read the plan")
  }

  func sharePlan(_ planId: String) async {
    guard let plan = await exportPlan(planId) else { return }
    do {
      sharedFile = try files.save(plan.contents, named: plan.filename)
    } catch {
      CoreNotices.shared.say("Could not share the plan", detail: error.localizedDescription)
    }
  }

  func savePlan(_ file: PlanFile) {
    Task {
      let saved = await core.attempt(
        ThreadSavePlanCommand(
          environmentId: environmentId, threadId: threadId, planId: file.planId, path: file.path),
        orSay: "Could not save the plan")
      if saved != nil { notice = Notice(title: "Plan saved", detail: file.path) }
    }
  }

  // MARK: The chat

  func rename(_ title: String) {
    Task {
      await core.attempt(
        ThreadRenameCommand(environmentId: environmentId, threadId: threadId, title: title),
        orSay: "Could not rename the chat")
    }
  }

  func setSettled(_ settled: Bool) {
    Task {
      await core.attempt(
        ThreadSetSettledCommand(
          environmentId: environmentId, threadId: threadId, settled: settled),
        orSay: settled ? "Could not settle the chat" : "Could not reopen the chat")
    }
  }

  func setArchived(_ archived: Bool) async -> Bool {
    await core.attempt(
      ThreadSetArchivedCommand(
        environmentId: environmentId, threadId: threadId, archived: archived),
      orSay: archived ? "Could not archive the chat" : "Could not restore the chat") != nil
  }

  func delete() async -> Bool {
    await core.attempt(
      ThreadDeleteChatCommand(environmentId: environmentId, threadId: threadId),
      orSay: "Could not delete the chat") != nil
  }

  func openSideChat() {
    Task {
      let opened = await core.attempt(
        ComposerOpenSideChatCommand(environmentId: environmentId, threadId: threadId))
      if opened?.done == true { sheet = .sideChat }
    }
  }

  func stopAgent(_ agentId: String) {
    // Its row says how that goes.
    core.send(
      ThreadStopAgentCommand(environmentId: environmentId, threadId: threadId, agentId: agentId),
      orSay: words.agentStopFailed)
  }

  /// Answers with what happens to the message now, or nil once it was said why it did not go.
  func messageAgent(_ agentId: String) async -> String? {
    guard let text = agentMessages[agentId], messagedAgents.insert(agentId).inserted else {
      return nil
    }
    defer { messagedAgents.remove(agentId) }
    let result = await core.attempt(
      ThreadMessageAgentCommand(
        environmentId: environmentId, threadId: threadId, agentId: agentId, text: text),
      orSay: words.agentSendFailed)
    guard let result else { return nil }
    agentMessages[agentId] = nil
    return result.note
  }

  /// Sets what was written as the chat's goal.
  func saveGoal() {
    guard let goalDraft else { return }
    changeGoal(
      ThreadSetGoalCommand(
        environmentId: environmentId, threadId: threadId, objective: goalDraft)
    ) { self.goalDraft = nil }
  }

  func changeGoal(_ action: ThreadGoalAction) {
    changeGoal(
      ThreadChangeGoalCommand(environmentId: environmentId, threadId: threadId, action: action)
    ) {}
  }

  private func changeGoal<Command: BridgeCommand>(
    _ command: Command, then done: @escaping @MainActor () -> Void
  ) {
    guard !isChangingGoal else { return }
    isChangingGoal = true
    Task {
      if await core.attempt(command, orSay: words.goalFailed) != nil { done() }
      isChangingGoal = false
    }
  }

  /// What came of it shows on the sheet; only a change that was not sent answers with an error.
  func watch(_ action: ThreadWatchAction) {
    Task {
      await core.attempt(
        ThreadSetPullRequestWatchCommand(
          environmentId: environmentId, threadId: threadId, action: action),
        orSay: words.watchFailed)
    }
  }

  func compact() {
    Task {
      await core.attempt(
        ThreadCompactCommand(environmentId: environmentId, threadId: threadId),
        orSay: words.compactFailed)
    }
  }

  func stopSession() {
    Task {
      await core.attempt(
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
final class ThreadFiles: Sendable {
  private static let all = FileManager.default.temporaryDirectory
    .appending(path: "thread-files", directoryHint: .isDirectory)

  private let folder = all.appending(path: UUID().uuidString, directoryHint: .isDirectory)

  /// What an app that was ended with a chat open left behind. For the start of the app.
  static func removeAll() { try? FileManager.default.removeItem(at: all) }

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
