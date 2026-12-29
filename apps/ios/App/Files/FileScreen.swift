import QuickLook
import RycoDesign
import RycoMarkdown
import RycoPlatform
import RycoRuntime
import SwiftUI
import UIKit

/// One file: text with line numbers and colors, markdown as it is meant to look, an image, or
/// what the system can preview.
struct FileScreen: View {
  let place: FilePlace
  let path: String
  let line: String?

  var body: some View {
    TopicReader(
      FilesFileTopic(
        environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId,
        path: path, line: line)
    ) { store, state in
      FileContentView(place: place, state: state, pages: store.lists.pages.rows.map(\.value))
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .screenBackground()
  }
}

private struct FileContentView: View {
  let place: FilePlace
  let state: FilesFileTopic.State
  let pages: [FilesPage]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var exports = FileExports()
  @State private var control = CodeTextControl()
  /// nil follows the appearance settings.
  @State private var wraps: Bool?
  /// nil until the reader chooses: a link to a line shows the text with its lines.
  @State private var choosesRaw: Bool?
  @State private var preview: URL?
  @State private var shared: SharedFile?
  @State private var isFetching = false

  private var texts: FilesFileTexts { state.texts }

  private var text: FilesContentText? {
    if case .text(let text) = state.content { text } else { nil }
  }

  private var showsRaw: Bool { choosesRaw ?? (text?.line != nil) }

  private var hasFile: Bool {
    switch state.content {
    case .text, .image, .document: true
    case .loading, .message: false
    }
  }

  private var isRendered: Bool { text?.canRender == true && !showsRaw }

  var body: some View {
    TopicReader(SettingsLookTopic()) { _, look in
      let wraps = wraps ?? look.wrapsCode
      VStack(spacing: 0) {
        top
        content(wraps: wraps)
      }
      .toolbar { ToolbarItem(placement: .primaryAction) { menu(wraps: wraps) } }
    }
    // Forgotten with its machine, or not the reader's to see anymore: the copies made of it go too.
    .onChange(of: hasFile) {
      guard !hasFile else { return }
      preview = nil
      shared = nil
      exports = FileExports()
    }
    .navigationTitle(state.name)
    .navigationBarTitleDisplayMode(.inline)
    .overlay(alignment: .top) { if isFetching { RycoLoadingStrip() } }
    .quickLookPreview($preview)
    .sheet(item: $shared) { FileShareSheet(file: $0.url).ignoresSafeArea() }
  }

  // MARK: Above the content

  private var top: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let notice = state.notice {
        Text(notice).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      }
      HStack(spacing: .ryco.x2) {
        Text(state.folder)
          .lineLimit(1)
          .truncationMode(.head)
        Spacer(minLength: .ryco.x2)
        if let text { Text(text.summary).lineLimit(1).layoutPriority(1) }
      }
      .rycoFont(.caption)
      .foregroundStyle(.ryco.foregroundTertiary)
      if text?.canRender == true {
        RycoSegmentedControl(
          [RycoChoice(texts.rendered, value: false), RycoChoice(texts.raw, value: true)],
          selection: Binding { showsRaw } set: { choosesRaw = $0 }
        )
        .accessibilityIdentifier("files.rendered")
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x2)
  }

  // MARK: Content

  @ViewBuilder private func content(wraps: Bool) -> some View {
    switch state.content {
    case .loading:
      ProgressView().tint(.ryco.spinner).frame(maxWidth: .infinity, maxHeight: .infinity)
    case .message(let content):
      RycoCenteredContent {
        RycoEmptyState(
          content.message.title, detail: content.message.detail, variant: .plain,
          actionTitle: content.message.retry, action: refresh)
      }
    case .text where isRendered:
      RenderedFile(place: place, path: state.path, pages: pages)
    case .text(let text):
      CodeTextView(
        pages: pages, language: text.language, lineCount: text.lineCount, wraps: wraps,
        line: text.line, control: control
      )
      .ignoresSafeArea(.container, edges: .bottom)
    case .image(let image):
      FileImage(
        command: place.bytes(of: state.path), version: image.version, name: state.name,
        texts: texts)
    case .document:
      RycoCenteredContent {
        RycoEmptyState(
          state.name, detail: texts.documentDetail, variant: .plain,
          actionTitle: texts.openDocument
        ) {
          fetch { preview = $0 }
        }
      }
    }
  }

  // MARK: Actions

  private enum Action: String {
    case find, wrap, copyPath, copyText, mention, share
  }

  private func menu(wraps: Bool) -> some View {
    RycoMenu(actions(wraps: wraps)) { id in
      switch Action(rawValue: id) {
      case .find: find()
      case .wrap: self.wraps = !wraps
      case .copyPath: copy(state.path, saying: texts.copied)
      case .copyText:
        copy(pages.map(\.text).joined(separator: "\n"), saying: texts.textCopied)
      case .mention: place.mention(state.path, core: core, router: router)
      case .share: fetch { shared = SharedFile(url: $0) }
      case nil: break
      }
    } label: {
      RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.circle)
    }
    .tint(.ryco.icon)
    .accessibilityLabel(texts.more)
    .accessibilityIdentifier("files.menu")
  }

  private func actions(wraps: Bool) -> [RycoMenuAction] {
    [
      .init(
        id: Action.find.rawValue, title: texts.find, systemImage: "magnifyingglass",
        isHidden: text == nil),
      .init(
        id: Action.wrap.rawValue, title: texts.wrap, systemImage: "text.word.spacing",
        isOn: wraps, isHidden: text == nil || isRendered),
      .init(
        id: Action.mention.rawValue, title: texts.mention, systemImage: "at", startsGroup: true),
      .init(id: Action.copyPath.rawValue, title: texts.copyPath, systemImage: "doc.on.doc"),
      .init(
        id: Action.copyText.rawValue, title: texts.copyText, systemImage: "doc.on.clipboard",
        isHidden: text == nil),
      .init(
        id: Action.share.rawValue, title: texts.share, systemImage: "square.and.arrow.up",
        isDisabled: isFetching, isHidden: !hasFile),
    ]
  }

  private func find() {
    guard isRendered else { return control.find() }
    // Find looks through the text itself.
    choosesRaw = true
    Task {
      try? await Task.sleep(for: .milliseconds(350))  // Cancelled only with the screen.
      control.find()
    }
  }

  private func copy(_ text: String, saying message: String) {
    UIPasteboard.general.string = text
    AccessibilityNotification.Announcement(message).post()
  }

  private func fetch(then done: @escaping @MainActor (URL) -> Void) {
    guard !isFetching else { return }
    isFetching = true
    let exports = exports
    Task {
      defer { isFetching = false }
      do {
        let file = try await exports.fetch(place.bytes(of: state.path), named: state.name, from: core)
        // The file may have gone meanwhile, and its copies with it.
        if exports === self.exports { done(file) }
      } catch {
        CoreNotices.shared.say(texts.shareFailed, detail: error.localizedDescription)
      }
    }
  }

  private func refresh() {
    core.send(
      FilesRefreshCommand(
        environmentId: place.environmentId, threadId: place.threadId, projectId: place.projectId,
        path: state.path))
  }
}

private struct FileImage: View {
  let command: FilesBytesCommand
  let version: String
  let name: String
  let texts: FilesFileTexts

  @Environment(RycoCore.self) private var core
  @State private var image: UIImage?
  @State private var failure: String?
  @State private var attempt = 0

  var body: some View {
    ZStack {
      if let image {
        ZoomableImage(image: image, fills: false)
          .accessibilityElement()
          .accessibilityLabel(name)
          .accessibilityAddTraits(.isImage)
          .accessibilityIdentifier("files.image")
      } else if let failure {
        RycoCenteredContent {
          RycoEmptyState(
            texts.bytesFailed, detail: failure, variant: .plain, actionTitle: texts.retry
          ) { attempt += 1 }
        }
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task(id: "\(version) \(attempt)") {
      failure = nil
      do throws(CommandError<FilesBytesCommand.Failure>) {
        let answer = try await core.run(command)
        image = await ThreadPicture.decode(base64: answer.base64, side: ZoomableImage.side)
        if image == nil { failure = texts.imageUnreadable }
      } catch {
        if case .cancelled = error { return }
        failure = error.message
      }
    }
  }
}

/// Markdown as it is meant to look. Links to other files open them here.
private struct RenderedFile: View {
  let place: FilePlace
  let path: String
  let pages: [FilesPage]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL

  var body: some View {
    let (core, place, path) = (core, place, path)
    ScrollView {
      MarkdownView(pages.map(\.text).joined(separator: "\n"))
        .markdownIsKept(false)
        .markdownLinkAction { link in
          switch link {
          case .url(let url): openURL(url)
          case .file(let target, let line, _):
            router.open(
              place.route(to: Self.resolve(target, from: path), line: line.map(String.init)))
          }
        }
        .markdownImageLoader { link, asked in
          switch link {
          case .file(let target, _, _):
            let answer = try await core.run(place.bytes(of: Self.resolve(target, from: path)))
            guard let data = Data(base64Encoded: answer.base64) else {
              throw CocoaError(.fileReadCorruptFile)
            }
            return .data(data)
          case .url(let url):
            // A server elsewhere learns that the file is read only once the reader wants that.
            guard asked else { return .ask(label: url.host() ?? url.absoluteString) }
            return .data(try await RemoteImages.shared.data(from: url))
          }
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.vertical, .ryco.x3)
    }
    .accessibilityIdentifier("files.markdown")
  }

  /// A link in a file starts at the file's own folder. The core follows its dots, and refuses one
  /// that leaves the workspace.
  nonisolated private static func resolve(_ target: String, from path: String) -> String {
    guard !target.hasPrefix("/"), !target.hasPrefix("~/"), let end = path.lastIndex(of: "/") else {
      return target
    }
    return path[...end] + target
  }
}
