import Observation
import RycoPlatform
import RycoRuntime
import SwiftUI

/// The composer of one chat: the field, what the core says about it, and what its controls do.
/// Every rule about whether something may be done is the core's.
@MainActor @Observable final class ComposerModel {
  let environmentId: String
  let threadId: String
  let field = ComposerField()

  let draft: TopicStore<ComposerDraftTopic>
  let chat: TopicStore<ComposerChatTopic>
  let queue: TopicStore<ComposerQueueTopic>
  let suggestions: TopicStore<ComposerSuggestionsTopic>

  var showsModels = false
  /// The reader sent something: the conversation goes to its end.
  @ObservationIgnored var onSend: () -> Void = {}

  @ObservationIgnored let core: RycoCore
  @ObservationIgnored private let sync: ComposerDraftSync
  @ObservationIgnored private var isSuggesting = false
  @ObservationIgnored private var suggested: (text: String, caret: Int?) = ("", nil)
  private var isSending = false
  /// The text is a goal, as the core reads it.
  private var isGoal = false

  init(core: RycoCore, environmentId: String, threadId: String) {
    self.core = core
    self.environmentId = environmentId
    self.threadId = threadId
    draft = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    chat = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    queue = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    suggestions = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    sync = ComposerDraftSync(core: core, store: draft, field: field)
    field.onEdit = { [weak self] in self?.fieldDidChange(text: $0) }
    field.onFocus = { [weak self] in self?.warmUp() }
    field.onSubmit = { [weak self] in self?.submit() }
    field.onPasteImages = { [weak self] in self?.addImages($0) }
  }

  /// Runs a command whose failure the core puts into the chat's error.
  @discardableResult
  func run<Command: BridgeCommand>(_ command: Command) async -> Command.Result? {
    try? await core.run(command)
  }

  private func act<Command: BridgeCommand>(_ command: Command) {
    Task { await run(command) }
  }

  // MARK: The field

  var attachments: [ComposerAttachment] { draft.lists.attachments.rows.map(\.value) }

  var hasContent: Bool {
    !field.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || draft.lists.attachments.rows.contains { !$0.value.kept }
  }

  /// Something in it that the reader would not want to scroll away from.
  var isInUse: Bool { field.isFocused || hasContent || suggestions.state?.open == true }

  /// A send decides whether the text stays, so nothing may be typed until then.
  var isHeld: Bool { isSending && chat.state?.sending == true }

  func draftDidChange() { sync.draftDidChange() }

  /// The app or the screen goes away.
  func handOver() { Task { await sync.push() } }

  private func fieldDidChange(text changed: Bool) {
    if changed {
      sync.didType()
      if field.text.count == 1 { warmUp() }
    }
    suggest()
  }

  private func warmUp() {
    act(ComposerPrepareCommand(environmentId: environmentId, threadId: threadId))
  }

  /// One question at a time: the newest text is asked about when the last answer is there.
  private func suggest() {
    guard !isSuggesting, suggested.text != field.text || suggested.caret != field.caret else { return }
    isSuggesting = true
    Task {
      let asked = (text: field.text, caret: field.caret)
      suggested = asked
      let answer = await run(
        ComposerSuggestCommand(
          environmentId: environmentId, threadId: threadId, text: asked.text, cursor: asked.caret))
      isSuggesting = false
      if let answer {
        isGoal = answer.goal
        field.draw(answer.chips, in: asked.text)
      }
      suggest()
    }
  }

  func accept(_ suggestion: ComposerSuggestion) {
    guard let caret = field.caret else { return }
    let text = field.text
    Task {
      let picked = await run(
        ComposerAcceptSuggestionCommand(
          environmentId: environmentId, threadId: threadId, id: suggestion.id, text: text,
          cursor: caret))
      // Typed on meanwhile: the list already offers something else.
      guard let picked, field.text == text else { return }
      field.show(picked.text, cursor: picked.cursor)
      if picked.opensModelPicker { showsModels = true }
    }
  }

  // MARK: Sending

  /// What the round button does now.
  var button: ComposerButton {
    (hasContent ? chat.state?.buttonWithContent : chat.state?.buttonWhenEmpty) ?? .send
  }

  var canPress: Bool {
    guard let state = chat.state else { return false }
    if button == .stop { return state.canStop && !state.stopping }
    let isBlocked = state.blocked.map { !(isGoal && $0.goalsPass) } ?? false
    return hasContent && !isBlocked && !state.sending && !isSending && sync.revision != nil
  }

  func press() {
    guard canPress else { return }
    if button == .stop {
      act(ComposerStopCommand(environmentId: environmentId, threadId: threadId))
    } else {
      submit()
    }
  }

  private func submit() {
    guard hasContent, button != .stop, canPress, let revision = sync.revision else { return }
    let text = field.text
    sync.willSend(text)
    isSending = true
    attachmentProblem = nil
    Task {
      let sent = await run(
        ComposerSendCommand(
          environmentId: environmentId, threadId: threadId, text: text, revision: revision))
      isSending = false
      switch sent?.outcome {
      case .sent, .queued, .steered, .saved: onSend()
      case .edited, .goalChanged, .showGoal, .kept: break
      case nil: sync.didNotSend()
      }
    }
  }

  func dismissError() {
    act(ComposerDismissErrorCommand(environmentId: environmentId, threadId: threadId))
  }

  // MARK: The queue

  func change(_ row: ComposerQueueRow, _ action: ComposerQueueAction) {
    Task {
      // The core puts the message into the field, in place of what it knows is there.
      if action == .edit { await sync.push() }
      let answer = await run(
        ComposerChangeQueuedCommand(
          environmentId: environmentId, threadId: threadId, messageId: row.id, action: action))
      if action == .edit, answer?.done == true { field.focus() }
    }
  }

  func pauseQueue(_ paused: Bool) {
    act(ComposerPauseQueueCommand(environmentId: environmentId, threadId: threadId, paused: paused))
  }

  func cancelEdit() {
    act(ComposerCancelEditCommand(environmentId: environmentId, threadId: threadId))
  }

  // MARK: Model and access

  func pickModel(_ rowId: String) {
    act(ComposerPickModelCommand(environmentId: environmentId, threadId: threadId, rowId: rowId))
  }

  func toggleFavorite(_ rowId: String) {
    act(
      ComposerToggleFavoriteModelCommand(
        environmentId: environmentId, threadId: threadId, rowId: rowId))
  }

  func tune(_ change: ComposerTuningChange, _ value: String = "") async {
    await run(
      ComposerSetTuningCommand(
        environmentId: environmentId, threadId: threadId, change: change, value: value))
  }

  func setOption(_ optionId: String, _ value: String) {
    act(
      ComposerSetModelOptionCommand(
        environmentId: environmentId, threadId: threadId, optionId: optionId, value: value))
  }

  func setPolicy(_ policy: ComposerPolicy, _ value: String) {
    act(
      ComposerSetPolicyCommand(
        environmentId: environmentId, threadId: threadId, policy: policy, value: value))
  }

  func usageLimit(_ action: ComposerUsageLimitAction) {
    act(
      ComposerUsageLimitActionCommand(
        environmentId: environmentId, threadId: threadId, action: action))
  }

  // MARK: Attachments

  typealias Copy = @Sendable (AttachmentStore) async throws -> StoredAttachment

  /// Copies files into the app and hands them to the core, which says what does not fit. One that
  /// cannot be read does not keep the others out.
  func attach(_ copies: [Copy]) {
    attachmentProblem = nil
    Task {
      var files: [ComposerPickedFile] = []
      for copy in copies {
        do {
          let file = try await copy(.shared)
          files.append(
            ComposerPickedFile(
              reference: file.reference, name: file.name, mimeType: file.mimeType,
              sizeBytes: file.sizeBytes))
        } catch {
          attachmentProblem = error.localizedDescription
        }
      }
      guard !files.isEmpty else { return }
      do throws(CommandError<ComposerAddAttachmentsCommand.Failure>) {
        _ = try await core.run(
          ComposerAddAttachmentsCommand(
            environmentId: environmentId, threadId: threadId, files: files))
      } catch {
        attachmentProblem = error.message
      }
    }
  }

  /// A file that could not even be read, which the core never hears of.
  var attachmentProblem: String?

  private func addImages(_ images: [(data: Data, name: String)]) {
    attach(images.map { image in { try await $0.add(image.data, name: image.name) } })
  }

  func removeAttachment(_ id: String) {
    act(
      ComposerRemoveAttachmentCommand(environmentId: environmentId, threadId: threadId, id: id))
  }

  func retryAttachment(_ id: String) {
    act(ComposerRetryAttachmentCommand(environmentId: environmentId, threadId: threadId, id: id))
  }
}
