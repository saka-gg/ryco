import Foundation
import RycoHandOver
import RycoPlatform
import RycoRuntime

/// What the share sheet and Shortcuts left in the App Group, on its way into a New Task form. The
/// core puts it into the prompt and the attachments. A share is deleted once a form has it, and
/// until then it is offered again: when the app comes to the front, when the gate opens, and when
/// nothing is open above the tabs any more.
@MainActor final class IncomingShares {
  private let core: RycoCore
  private let router: Router
  private let mayEnter: () -> Bool
  private let inbox = ShareInbox.fromMainBundle()
  /// The form on screen that can take one.
  private var form: String?
  /// A link to one of these came late: iOS had brought the app to the front before.
  private var taken: Set<String> = []
  /// The form that did not take a share, by the share: only another one is asked again.
  private var refused: [String: String] = [:]
  /// Not copied, so not taken: tried again when the app comes to the front.
  private var failed: Set<String> = []
  private var isHandingOver = false

  init(core: RycoCore, router: Router, mayEnter: @escaping () -> Bool) {
    self.core = core
    self.router = router
    self.mayEnter = mayEnter
  }

  /// Takes a link that names a share. False: it is an ordinary link, also when its share is gone.
  func take(_ url: URL) -> Bool {
    guard let id = ShareInbox.id(in: url), let inbox else { return false }
    guard taken.contains(id) || inbox.waiting().contains(id) else { return false }
    offer(overSheets: true)
    return true
  }

  func appDidBecomeActive() {
    failed = []
    offer()
    if let inbox { Task.detached(priority: .utility) { inbox.removeStale() } }
  }

  /// One after the other into the form that is open, or into a new one. Only a link of the share
  /// sheet closes other sheets for it: they may hold something unsaved.
  func offer(overSheets: Bool = false) {
    guard !isHandingOver, mayEnter(), let next = next() else { return }
    if let form {
      hand(next, to: form)
    } else if !router.hasNewTask, overSheets || !router.hasSheet {
      router.openOverSheets(NewTaskRoute())
    }
  }

  func formIsReady(_ id: String) {
    form = id
    offer()
  }

  func formDidClose() {
    form = nil
    offer()
  }

  private func next() -> String? {
    inbox?.waiting().first { share in
      !taken.contains(share) && !failed.contains(share)
        && (form == nil || refused[share] != form)
    }
  }

  // MARK: Into a form

  private func hand(_ id: String, to formId: String) {
    guard let inbox else { return }
    isHandingOver = true
    Task {
      await hand(id, to: formId, from: inbox)
      isHandingOver = false
      offer()
    }
  }

  private func hand(_ id: String, to formId: String, from inbox: ShareInbox) async {
    let problem = String(localized: "Could not add what you shared", table: "Shortcuts")
    var copies: [String] = []
    do {
      let share = try await share(id, from: inbox, copies: &copies)
      let command = NewTaskReceiveShareCommand(formId: formId, share: share)
      switch await core.attempt(command, orSay: problem) {
      case .some(let answer) where answer.done:
        taken.insert(id)
        inbox.remove(id)
        return
      case .some: refused[id] = formId
      case nil: failed.insert(id)
      }
    } catch {
      failed.insert(id)
      CoreNotices.shared.say(problem, detail: error.localizedDescription)
    }
    await AttachmentStore.shared.remove(copies)
  }

  /// Throws when something of it is there and cannot be copied now, as with a full phone or a
  /// locked one: it stays where it is then.
  private func share(
    _ id: String, from inbox: ShareInbox, copies: inout [String]
  ) async throws -> NewTaskShare {
    guard let content = inbox.read(id) else { throw CocoaError(.fileReadUnknown) }
    var files: [NewTaskSharedFile] = []
    for file in content.files {
      guard let source = inbox.url(of: file, in: id) else {
        files.append(NewTaskSharedFile(name: file.name, isImage: file.isImage, copy: nil))
        continue
      }
      let stored = try await AttachmentStore.shared.add(copying: source, name: file.name)
      copies.append(stored.reference)
      files.append(
        NewTaskSharedFile(
          name: file.name, isImage: file.isImage,
          copy: NewTaskSharedCopy(
            reference: stored.reference, name: stored.name, mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes)))
    }
    return NewTaskShare(note: content.note, texts: content.texts, files: files)
  }
}
