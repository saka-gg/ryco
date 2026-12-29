import Observation
import RycoHandOver
import UIKit
import UniformTypeIdentifiers

/// One share: read from the other app, shown, then left for Ryco.
@MainActor @Observable final class ShareModel {
  enum Phase: Equatable {
    case reading
    case ready
    /// Nothing in it that Ryco takes.
    case empty
    /// It could not be written.
    case notSaved
    /// It is kept, but iOS did not open the app.
    case saved
  }

  enum Item: Identifiable {
    case text(Int, String)
    /// With the page's title, if the other app said it.
    case link(Int, URL, title: String?)
    case image(Int, name: String, preview: UIImage?)
    case file(Int, name: String, detail: String?, isVideo: Bool)

    var id: Int {
      switch self {
      case .text(let id, _), .link(let id, _, _), .image(let id, _, _), .file(let id, _, _, _): id
      }
    }
  }

  private(set) var phase = Phase.reading
  private(set) var items: [Item] = []
  private(set) var isOpening = false
  var note = ""

  private var content = SharedContent()
  private var draft: ShareInbox.Draft?
  private let inbox = ShareInbox.fromMainBundle()
  private let openApp: (String) async -> Bool
  private let close: (_ cancelled: Bool) -> Void

  init(openApp: @escaping (String) async -> Bool, close: @escaping (_ cancelled: Bool) -> Void) {
    self.openApp = openApp
    self.close = close
  }

  // MARK: Reading

  func load(_ shared: [NSExtensionItem]) async {
    guard let draft = try? inbox?.begin() else {
      phase = .notSaved
      return
    }
    self.draft = draft
    for item in shared {
      for provider in item.attachments ?? [] { await load(provider, into: draft) }
      // A page's title, or a text the other app did not attach.
      if let text = item.attributedContentText?.string { add(text, first: true) }
    }
    // Closed meanwhile: what was still being copied goes too.
    guard self.draft != nil else {
      draft.discard()
      return
    }
    let isReadable = !content.texts.isEmpty || content.files.contains { $0.stored != nil }
    phase = isReadable ? .ready : .empty
  }

  private func load(_ provider: NSItemProvider, into draft: ShareInbox.Draft) async {
    let isFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
      let url = await provider.sharedURL()
    {
      let text = url.absoluteString
      guard !content.texts.contains(text) else { return }
      content.texts.append(text)
      items.append(.link(items.count, url, title: nil))
      return
    }
    let media = provider.registeredTypes.first { type in
      [UTType.image, .audiovisualContent].contains { type.conforms(to: $0) }
    }
    if !isFile, media == nil,
      provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
      let text = await provider.sharedText()
    {
      add(text)
      return
    }
    await loadFile(provider, into: draft)
  }

  private func add(_ text: String, first: Bool = false) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !content.texts.contains(text) else { return }
    let item = Item.text(items.count, text)
    if first, items.count == 1, case .link(let id, let url, _) = items[0], !text.contains("\n") {
      content.texts.insert(text, at: 0)
      items = [.link(id, url, title: text)]
    } else if first {
      content.texts.insert(text, at: 0)
      items.insert(item, at: 0)
    } else {
      content.texts.append(text)
      items.append(item)
    }
  }

  private func loadFile(_ provider: NSItemProvider, into draft: ShareInbox.Draft) async {
    let index = content.files.count
    let isImage = provider.registeredTypes.contains { $0.conforms(to: .image) }
    let isVideo = provider.registeredTypes.contains { $0.conforms(to: .movie) }
    let fallback =
      provider.suggestedName ?? (isImage ? String(localized: "Image") : "\(index + 1)")
    let place = { draft.place(for: index, extension: $0) }
    guard let copy = await SharedFile.copy(provider, isImage: isImage, to: place) else {
      // The app says in the chat which one is missing; here it is among the others.
      content.files.append(.init(name: fallback, stored: nil, isImage: isImage))
      items.append(
        .file(
          items.count, name: fallback, detail: String(localized: "Could not be read"),
          isVideo: isVideo))
      return
    }
    let name = copy.name ?? fallback
    content.files.append(.init(name: name, stored: copy.stored, isImage: copy.isImage))
    if copy.isImage {
      let preview = await SharedFile.preview(of: copy.url)
      items.append(.image(items.count, name: name, preview: preview))
    } else {
      let size = try? copy.url.resourceValues(forKeys: [.fileSizeKey]).fileSize
      items.append(
        .file(
          items.count, name: name,
          detail: size.map { Int64($0).formatted(.byteCount(style: .file)) }, isVideo: isVideo))
    }
  }

  // MARK: What the person does

  func start() {
    guard phase == .ready, !isOpening, let draft else { return }
    isOpening = true
    content.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
    do { try draft.finish(content) } catch {
      isOpening = false
      phase = .notSaved
      return
    }
    // From here on it is the app's, which finds it whether or not iOS opens it now.
    self.draft = nil
    Task {
      if await opens(ShareInbox.path(of: draft.id)) {
        close(false)
      } else {
        isOpening = false
        phase = .saved
      }
    }
  }

  private func opens(_ path: String) async -> Bool {
    #if DEBUG
      // The UI tests see with this note what happens when iOS does not open the app.
      if content.note == "[stay]" { return false }
    #endif
    return await openApp(path)
  }

  func cancel() {
    draft?.discard()
    draft = nil
    close(phase != .saved)
  }
}
