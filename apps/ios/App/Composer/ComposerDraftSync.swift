import Foundation
import RycoRuntime

/// Keeps the field and the core's draft the same text.
///
/// The field pushes what was typed when typing pauses. The core only speaks up when it replaced the
/// text itself, by raising the draft's revision: a send took it, a failed one gave it back. What was
/// typed meanwhile is pushed first, on the revision it was typed on, and the core carries its own
/// change over it; the answer is what the field then shows. Nothing typed is lost either way.
@MainActor final class ComposerDraftSync {
  private static let pause = Duration.milliseconds(300)
  /// Differs from anything that can be typed.
  private static let unknown = "\u{0}"

  private let core: RycoCore
  private let store: TopicStore<ComposerDraftTopic>
  private let field: ComposerField
  /// The revision the field's text was typed on; nil until the core said what it has.
  private(set) var revision: Int?
  /// What the core has on that revision.
  private var pushed = ""
  private var pausing: Task<Void, Never>?
  private var isAdopting = false
  /// Pushes without an answer yet, which may carry a newer draft than the topic shows.
  private var pushes = 0

  init(core: RycoCore, store: TopicStore<ComposerDraftTopic>, field: ComposerField) {
    self.core = core
    self.store = store
    self.field = field
  }

  func didType() {
    pausing?.cancel()
    pausing = Task { [weak self] in
      try? await Task.sleep(for: Self.pause)
      if !Task.isCancelled { await self?.push() }
    }
  }

  /// Hands over what was typed since the last time.
  func push() async {
    pausing?.cancel()
    guard let revision, field.text != pushed else { return }
    let text = field.text
    pushed = text
    pushes += 1
    // Without an answer the text stays here and goes with the next push, as below.
    let answer = try? await core.run(
      ComposerSetDraftCommand(
        environmentId: store.topic.environmentId, threadId: store.topic.threadId, text: text,
        revision: revision))
    pushes -= 1
    if let answer {
      if answer.revision > revision, self.revision == revision, field.text == text,
        !field.isComposing
      {
        take(answer.text, answer.revision)
      }
      draftDidChange()
    } else if self.revision == revision, pushed == text {
      // The core was not there. What was typed stays, and goes with the next push.
      pushed = Self.unknown
    }
  }

  /// A send hands the text over by itself.
  func willSend(_ text: String) {
    pausing?.cancel()
    pushed = text
  }

  /// Nobody knows whether the core got it: the text stays, and is handed over again.
  func didNotSend() {
    pushed = Self.unknown
    didType()
  }

  /// The draft in the core changed.
  func draftDidChange() {
    // Text an input method is composing is not replaced; the end of that asks again.
    guard let draft = store.state, !field.isComposing else { return }
    guard let revision else {
      // Opened with a draft from before; what was typed in the first moment goes behind it.
      let typed = field.text
      take(draft.text, draft.revision)
      if !typed.isEmpty { field.show(draft.text + typed) }
      return
    }
    // The topic trails the core's answers by a frame, so an older revision says nothing. A core that
    // was started again counts from the beginning, but the whole screen starts again with it.
    if draft.revision > revision, !isAdopting, pushes == 0 {
      if field.text == pushed {
        take(draft.text, draft.revision)
      } else {
        isAdopting = true
        Task { await adopt() }
      }
    }
  }

  private func adopt() async {
    defer { isAdopting = false }
    while let revision, let draft = store.state, draft.revision > revision {
      let typed = field.text
      pausing?.cancel()
      do {
        let answer = try await core.run(
          ComposerSetDraftCommand(
            environmentId: store.topic.environmentId, threadId: store.topic.threadId, text: typed,
            revision: revision))
        // The end of composing starts this again.
        if field.isComposing { return }
        // Typed on meanwhile: that goes the same way.
        guard field.text == typed, answer.revision > revision else { continue }
        take(answer.text, answer.revision)
      } catch {
        // The core is not there; what it has next comes with a new draft.
        return
      }
    }
  }

  private func take(_ text: String, _ revision: Int) {
    self.revision = revision
    pushed = text
    if field.text != text { field.show(text) }
  }
}
