import RycoRuntime
import SwiftUI

/// Keeps one notes field and the core's text the same.
///
/// The field pushes what was typed when typing pauses, and at once when the screen goes away. The
/// core only speaks up when it replaced the text itself, by raising `textRevision`. What was typed
/// up to that moment is pushed first, on the revision it was typed on, so that it is never lost.
@MainActor @Observable final class NoteField {
  private static let pause = Duration.milliseconds(300)

  var text = "" { didSet { if text != oldValue, !isTaking { didType() } } }
  /// The field shows what the core has; until then there is nothing to type into.
  private(set) var isReady = false

  @ObservationIgnored private var revision = 0
  /// What the core has on that revision.
  @ObservationIgnored private var pushed = ""
  @ObservationIgnored private var isTaking = false
  @ObservationIgnored private var pausing: Task<Void, Never>?
  @ObservationIgnored private var write: ((String, Int) async -> (text: String, revision: Int)?)?

  /// The core said something about the document.
  func update(
    _ document: NotesDocument, write: @escaping (String, Int) async -> (text: String, revision: Int)?
  ) {
    self.write = write
    guard let text = document.text else { return }
    if !isReady || (document.textRevision > revision && self.text == pushed) {
      take(text, document.textRevision)
      isReady = true
    } else if document.textRevision > revision {
      Task { await push() }
    }
  }

  /// Hands over what was typed since the last time.
  func push() async {
    pausing?.cancel()
    guard isReady, let write, text != pushed else { return }
    let (typed, typedOn) = (text, revision)
    pushed = typed
    guard let answer = await write(typed, typedOn) else {
      // The core was not there. The text stays, and goes with the next push.
      if pushed == typed { pushed = "\u{0}" }
      return
    }
    guard revision == typedOn, answer.revision > typedOn else { return }
    if text == typed { take(answer.text, answer.revision) } else { revision = answer.revision }
  }

  private func didType() {
    pausing?.cancel()
    pausing = Task { [weak self] in
      try? await Task.sleep(for: Self.pause)
      if !Task.isCancelled { await self?.push() }
    }
  }

  private func take(_ text: String, _ revision: Int) {
    isTaking = true
    defer { isTaking = false }
    self.revision = revision
    pushed = text
    if self.text != text { self.text = text }
  }
}
