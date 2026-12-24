import RycoDesign
import RycoRuntime
import SwiftUI
import WebKit

/// A project's picture, or a folder until there is one.
struct ProjectIconView: View {
  let icon: ChatsProjectIcon
  let size: CGFloat

  @Environment(RycoCore.self) private var core
  @State private var loaded: ProjectIcons.Loaded?

  var body: some View {
    RycoProjectIcon(image.map { Image(uiImage: $0) }, size: size)
      .task(id: icon) { loaded = await ProjectIcons.shared.load(icon, from: core) }
  }

  /// From memory on the first pass, so that a row that scrolls in does not flash.
  private var image: UIImage? {
    let key = ProjectIcons.Key(icon)
    return loaded.flatMap { $0.key == key ? $0.image : nil } ?? ProjectIcons.shared.image(for: key)
  }
}

/// The pictures read so far, decoded. A machine that cannot be reached keeps its projects'.
@MainActor final class ProjectIcons {
  static let shared = ProjectIcons()

  struct Key: Hashable {
    let environmentId: String
    let projectId: String
    let revision: String?

    init(_ icon: ChatsProjectIcon) {
      environmentId = icon.environmentId
      projectId = icon.projectId
      revision = icon.revision
    }
  }

  struct Loaded {
    let key: Key
    let image: UIImage?
  }

  private struct Entry {
    let image: UIImage?
    let readAt: Date
  }

  /// A picture found in the project can change; the core asks the machine again after as long.
  private static let lifetime: TimeInterval = 5 * 60

  private var entries: [Key: Entry] = [:]
  private var reads: [Key: Task<UIImage?, Never>] = [:]

  func image(for key: Key) -> UIImage? { entries[key]?.image }

  func load(_ icon: ChatsProjectIcon, from core: RycoCore) async -> Loaded {
    let key = Key(icon)
    if let entry = entries[key],
      key.revision != nil || entry.readAt.timeIntervalSinceNow > -Self.lifetime
    {
      return Loaded(key: key, image: entry.image)
    }
    let read =
      reads[key]
      ?? Task {
        defer { reads[key] = nil }
        let command = ChatsProjectIconCommand(
          environmentId: key.environmentId, projectId: key.projectId, revision: key.revision)
        // Without an answer the picture on screen stays, and the next row asks again.
        guard let answer = try? await core.run(command) else { return entries[key]?.image }
        do {
          let image = try await Self.decode(answer.source)
          entries[key] = Entry(image: image, readAt: .now)
          return image
        } catch {
          return entries[key]?.image
        }
      }
    reads[key] = read
    return Loaded(key: key, image: await read.value)
  }

  /// Nil for what is no picture; throws when it could not be drawn this time.
  private static func decode(_ source: String?) async throws -> UIImage? {
    guard let source, let comma = source.firstIndex(of: ",") else { return nil }
    if source.hasPrefix("data:image/svg+xml") { return try await SVGPicture(source)?.draw() }
    let content = source[source.index(after: comma)...]
    guard let data = Data(base64Encoded: String(content)), let image = UIImage(data: data)
    else { return nil }
    // As large as the biggest place that shows one, so that a list does not scale photographs.
    return await image.byPreparingThumbnail(ofSize: image.size.fitted(into: 144)) ?? image
  }
}

extension CGSize {
  fileprivate func fitted(into side: CGFloat) -> CGSize {
    let scale = min(1, side / max(width, height, 1))
    return CGSize(width: width * scale, height: height * scale)
  }
}

/// UIKit cannot read SVG, which many web projects' icons are. WebKit draws it: as an image, where
/// it can neither run scripts nor load anything.
@MainActor private final class SVGPicture: NSObject, WKNavigationDelegate {
  private struct NotDrawn: Error {}

  private static let side: CGFloat = 48
  /// WebKit promises no answer, and rows wait for it.
  private static let limit = Duration.seconds(10)

  private let page: String
  private let view: WKWebView
  private var continuation: CheckedContinuation<UIImage, any Error>?

  init?(_ dataURL: String) {
    // It goes into an attribute.
    guard !dataURL.contains(where: { "\"<>".contains($0) }) else { return nil }
    page = """
      <meta name="viewport" content="width=device-width">
      <style>body{margin:0}img{width:100vw;height:100vh;object-fit:contain;display:block}</style>
      <img src="\(dataURL)">
      """
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.defaultWebpagePreferences.allowsContentJavaScript = false
    view = WKWebView(
      frame: CGRect(x: 0, y: 0, width: Self.side, height: Self.side), configuration: configuration)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.backgroundColor = .clear
    super.init()
    view.navigationDelegate = self
  }

  func draw() async throws -> UIImage {
    let timeout = Task {
      try await Task.sleep(for: Self.limit)
      finish(nil)
    }
    defer { timeout.cancel() }
    return try await withCheckedThrowingContinuation {
      continuation = $0
      view.loadHTMLString(page, baseURL: nil)
    }
  }

  /// The first answer counts.
  private func finish(_ image: UIImage?) {
    continuation?.resume(with: image.map(Result.success) ?? .failure(NotDrawn()))
    continuation = nil
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    let snapshot = WKSnapshotConfiguration()
    snapshot.snapshotWidth = NSNumber(value: Double(Self.side))
    view.takeSnapshot(with: snapshot) { image, _ in self.finish(image) }
  }
  func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error
  ) { finish(nil) }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: any Error
  ) { finish(nil) }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(nil) }
}
