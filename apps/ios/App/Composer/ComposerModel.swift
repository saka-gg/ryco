import Observation
import RycoPlatform
import RycoRuntime
import SwiftUI

/// The composer of one chat: the field, what the core says about it, and what its controls do.
/// Every rule about whether something may be done is the core's.
@MainActor @Observable final class ComposerModel {
  let environmentId: String
  let threadId: String
  /// It writes the first message of a chat that does not exist yet.
  let startsChat: Bool
  let field = ComposerField()

  let draft: TopicStore<ComposerDraftTopic>
  let chat: TopicStore<ComposerChatTopic>
  let queue: TopicStore<ComposerQueueTopic>
  let suggestions: TopicStore<ComposerSuggestionsTopic>
  /// None for a chat that does not exist yet.
  let sideChat: TopicStore<ComposerSideChatTopic>?

  let dictation: ComposerDictation

  var showsModels = false
  /// The reader sent something: the conversation goes to its end.
  @ObservationIgnored var onSend: () -> Void = {}

  /// The side chat was opened.
  @ObservationIgnored var onSideChat: () -> Void = {}
  @ObservationIgnored var onGoal: () -> Void = {}
  @ObservationIgnored var onContext: () -> Void = {}

  @ObservationIgnored let core: RycoCore
  @ObservationIgnored private let sync: ComposerDraftSync
  /// Files being copied, by their id in the draft; ending one gives up on its copy.
  @ObservationIgnored private var copying:
    [String: AsyncStream<ComposerCopyOutcome>.Continuation] = [:]
  @ObservationIgnored private var isSuggesting = false
  @ObservationIgnored private var suggested: (text: String, caret: Int?) = ("", nil)
  private var isSending = false
  /// The text is a goal, as the core reads it.
  private var isGoal = false

  init(core: RycoCore, environmentId: String, threadId: String, startsChat: Bool = false) {
    self.core = core
    self.environmentId = environmentId
    self.threadId = threadId
    self.startsChat = startsChat
    draft = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    chat = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    queue = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    suggestions = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    sideChat =
      startsChat
      ? nil : core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
    dictation = ComposerDictation(
      core: core, field: field, environmentId: environmentId, threadId: threadId)
    sync = ComposerDraftSync(core: core, store: draft, field: field)
    field.onEdit = { [weak self] in self?.fieldDidChange(text: $0) }
    field.onFocus = { [weak self] in self?.warmUp() }
    field.onSubmit = { [weak self] in self?.submit() }
    field.onPasteImages = { [weak self] in self?.attach($0) }
  }

  /// Runs a command. What it was refused for is among the chat's notices, which the core writes.
  @discardableResult
  private func run<Command: BridgeCommand>(_ command: Command) async -> Command.Result? {
    await core.attempt(command)
  }

  private func act<Command: BridgeCommand>(_ command: Command) { core.send(command) }

  // MARK: The field

  var attachments: [ComposerAttachment] { draft.lists.attachments.rows.map(\.value) }

  var hasContent: Bool {
    !field.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || draft.lists.attachments.rows.contains { !$0.value.kept }
  }

  /// Something in it that the reader would not want to scroll away from.
  var isInUse: Bool {
    field.isFocused || hasContent || dictation.isActive || suggestions.state?.open == true
  }

  func draftDidChange() { sync.draftDidChange() }

  /// The app or the screen goes away.
  func handOver() { Task { await sync.push() } }

  private func fieldDidChange(text changed: Bool) {
    if changed {
      dictation.fieldDidChange()
      sync.didType()
      if (field.text as NSString).length == 1 { warmUp() }
    }
    // What the core wrote while an input method was composing had to wait.
    sync.draftDidChange()
    suggest()
  }

  private func warmUp() {
    Task {
      // Only saves time: a send does the same, and says what went wrong.
      _ = try? await core.run(
        ComposerPrepareCommand(environmentId: environmentId, threadId: threadId))
    }
  }

  /// From here on a text is only sent along when typing pauses: a long paste, once for every key
  /// and every step of the caret, would keep the bridge busy with nothing else.
  private static let longText = 2000
  private static let longTextPause = Duration.milliseconds(250)

  private var hasNewsToSuggestFor: Bool {
    suggested.text != field.text || suggested.caret != field.caret
  }

  /// What the chips say changed without a key: chats lose their names while the screen is shared.
  func nameChipsAgain() {
    guard !field.text.isEmpty else { return }
    suggested = ("", nil)
    suggest()
  }

  /// One question at a time: the newest text is asked about when the last answer is there.
  private func suggest() {
    guard !isSuggesting, hasNewsToSuggestFor else { return }
    isSuggesting = true
    Task {
      var asked = (text: field.text, caret: field.caret)
      while (asked.text as NSString).length > Self.longText {
        let seen = asked
        try? await Task.sleep(for: Self.longTextPause)
        asked = (field.text, field.caret)
        if asked == seen { break }
      }
      suggested = asked
      // Without an answer there is nothing to pick from, and the next key asks again.
      let answer = try? await core.run(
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
      if picked.opensSideChat { onSideChat() }
    }
  }

  // MARK: Sending

  private var buttonState: ComposerButtonState? {
    guard let buttons = chat.state?.buttons else { return nil }
    return hasContent ? (isGoal ? buttons.goal : buttons.message) : buttons.empty
  }

  /// What the round button does now.
  var button: ComposerButton { buttonState?.kind ?? .send }

  /// The core says whether it may; besides, a send needs the draft it goes out with, and the last
  /// one's answer.
  var canPress: Bool {
    guard buttonState?.enabled == true else { return false }
    return button == .stop || (!isSending && sync.revision != nil)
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
    // Otherwise the sent text would stay in the field until the input method is done with it.
    field.endComposing()
    dictation.keep()
    let text = field.text
    sync.willSend(text)
    isSending = true
    Task {
      let sent = await run(
        ComposerSendCommand(
          environmentId: environmentId, threadId: threadId, text: text, revision: revision))
      isSending = false
      switch sent?.outcome {
      case .sent, .queued, .steered, .saved: onSend()
      case .sideChat: onSideChat()
      case .showGoal: onGoal()
      case .edited, .goalChanged, .kept: break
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

  var modelChoice: ComposerModelChoice {
    ComposerModelChoice(
      core: core, environmentId: environmentId, threadId: threadId, place: .chat,
      control: { [chat] in chat.state?.model },
      isEnabled: { [chat] in chat.state?.controlsEnabled ?? false })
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

  /// A file the reader picked, before the app has a copy of it.
  struct Picked {
    let name: String
    let kind: ComposerAttachmentKind
    let copy: (AttachmentStore) async throws -> StoredAttachment

    init(
      _ name: String, _ kind: ComposerAttachmentKind = .image,
      copy: @escaping (AttachmentStore) async throws -> StoredAttachment
    ) {
      self.name = name
      self.kind = kind
      self.copy = copy
    }
  }

  /// Copies files into the app, one after the other. The core hears of all of them first: it shows
  /// them, holds a send back until they are there, and says what does not fit or cannot be read.
  func attach(_ picked: [Picked]) {
    Task {
      let files = picked.map { ComposerPickedFile(kind: $0.kind, name: $0.name) }
      guard
        let ids = await core.attempt(
          ComposerBeginAttachmentsCommand(
            environmentId: environmentId, threadId: threadId, files: files),
          orSay: "Not attached")?.ids
      else { return }
      let outcomes = ids.map { id in
        let (stream, continuation) = AsyncStream<ComposerCopyOutcome>.makeStream()
        copying[id] = continuation
        return stream
      }
      for ((id, file), outcomes) in zip(zip(ids, picked), outcomes) {
        guard let waiting = copying[id] else { continue }
        let copy = Task { waiting.yield(await Self.copy(file)) }
        // Ends without one when the file is removed: a copy that hangs must not hold up the next.
        var outcome: ComposerCopyOutcome?
        for await copied in outcomes {
          outcome = copied
          break
        }
        copying[id] = nil
        guard let outcome else {
          copy.cancel()
          continue
        }
        await core.attempt(
          ComposerFinishAttachmentCommand(
            environmentId: environmentId, threadId: threadId, id: id, outcome: outcome),
          orSay: "Not attached")
      }
    }
  }

  private static func copy(_ file: Picked) async -> ComposerCopyOutcome {
    do {
      let copy = try await file.copied()
      return .copied(
        .init(
          file: ComposerCopiedFile(
            reference: copy.reference, name: copy.name, mimeType: copy.mimeType,
            sizeBytes: copy.sizeBytes)))
    } catch {
      return .failed(.init(problem: error.localizedDescription))
    }
  }

  func removeAttachment(_ id: String) {
    copying.removeValue(forKey: id)?.finish()
    act(
      ComposerRemoveAttachmentCommand(environmentId: environmentId, threadId: threadId, id: id))
  }

  func retryAttachment(_ id: String) {
    act(ComposerRetryAttachmentCommand(environmentId: environmentId, threadId: threadId, id: id))
  }
}
