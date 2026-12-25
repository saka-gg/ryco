import RycoHandOver
import RycoPlatform
import RycoRuntime

/// A share on its way from the App Group into a New Task form. The core puts it into the prompt
/// and the attachments; this copies the files and deletes the share once the form has it.
struct IncomingShare {
  let id: String

  func hand(to formId: String, core: RycoCore) async {
    let inbox = ShareInbox.fromMainBundle()
    var share: NewTaskShare?
    if let inbox, let content = inbox.read(id) {
      var files: [NewTaskSharedFile] = []
      for file in content.files { files.append(await copy(file, from: inbox)) }
      share = NewTaskShare(note: content.note, texts: content.texts, files: files)
    }
    let taken = await core.attempt(
      NewTaskReceiveShareCommand(formId: formId, share: share), orSay: "Could not add what you shared")
    // A form that was closed meanwhile leaves it for the next one, until it is a day old.
    if taken?.done == true { inbox?.remove(id) }
  }

  private func copy(_ file: SharedContent.File, from inbox: ShareInbox) async -> NewTaskSharedFile {
    do {
      guard let source = inbox.url(of: file, in: id) else {
        throw AttachmentStoreError.unreadable(name: file.name)
      }
      let stored = try await AttachmentStore.shared.add(copying: source, name: file.name)
      return NewTaskSharedFile(
        name: file.name, isImage: file.isImage,
        copy: NewTaskSharedCopy(
          reference: stored.reference, name: stored.name, mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes),
        problem: nil)
    } catch {
      return NewTaskSharedFile(
        name: file.name, isImage: file.isImage, copy: nil, problem: error.localizedDescription)
    }
  }
}
