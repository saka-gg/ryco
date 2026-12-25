import RycoDesign
import RycoRuntime
import SwiftUI
import WebKit

/// A page an agent published. It is another program's work: it runs in a browser that keeps
/// nothing, knows nothing of this app and goes nowhere by itself.
struct ThreadPageScreen: View {
  let page: ThreadOpened

  @Environment(RycoCore.self) private var core
  @Environment(ThreadActions.self) private var actions
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @State private var html: String?
  @State private var error: String?
  @State private var attempt = 0
  @State private var shared: URL?

  var body: some View {
    NavigationStack {
      ZStack {
        if let html {
          PageView(html: html) { message in follow(message) }
            .ignoresSafeArea(edges: .bottom)
            .accessibilityIdentifier("thread.page")
        } else if let error {
          RycoEmptyState(
            "This page could not be opened", detail: error, variant: .plain,
            actionTitle: "Try again"
          ) { attempt += 1 }
        } else {
          ProgressView().tint(.ryco.spinner)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(page.attachment.name)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        RycoDismissButton(.close) { dismiss() }
        ToolbarItem(placement: .primaryAction) {
          Button("Share", systemImage: "square.and.arrow.up") {
            Task { shared = await actions.readable(page.attachment, of: page.messageId) }
          }
          .tint(.ryco.icon)
          .accessibilityIdentifier("thread.page.share")
        }
      }
    }
    .threadShare($shared)
    .task(id: [colorScheme == .dark ? 1 : 0, attempt]) { await read() }
  }

  private func read() async {
    error = nil
    do {
      html = try await core.run(
        ThreadReadPageCommand(
          environmentId: actions.environmentId, threadId: actions.threadId,
          messageId: page.messageId, attachmentId: page.attachment.id, dark: colorScheme == .dark)
      ).html
    } catch {
      if !Task.isCancelled, html == nil { self.error = error.message }
    }
  }

  /// The core reads what the page said; only the web opens, and only outside the app.
  private func follow(_ message: String) {
    Task {
      let link = try? await core.run(ThreadPageLinkCommand(message: message)).url
      guard let url = link.flatMap(URL.init(string:)),
        ["http", "https"].contains(url.scheme?.lowercased())
      else { return }
      openURL(url)
    }
  }
}

private struct PageView: UIViewRepresentable {
  let html: String
  /// What the page said right after the reader's tap.
  let onRequest: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    // No cookies, no storage, nothing left behind.
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    let controller = configuration.userContentController
    // The only way out of the page, and it carries text alone. The wrapper speaks to the name it
    // finds in the Expo app.
    controller.add(PageMessages(context.coordinator), name: PageMessages.name)
    controller.addUserScript(
      WKUserScript(
        source: """
          window.ReactNativeWebView={postMessage:function(m){\
          window.webkit.messageHandlers.\(PageMessages.name).postMessage(String(m));}};
          """,
        injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.navigationDelegate = context.coordinator
    view.allowsLinkPreview = false
    view.allowsBackForwardNavigationGestures = false
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.backgroundColor = .clear
    let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap))
    tap.cancelsTouchesInView = false
    tap.delegate = context.coordinator
    view.addGestureRecognizer(tap)
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    context.coordinator.onRequest = onRequest
    guard context.coordinator.shown != html else { return }
    context.coordinator.shown = html
    view.loadHTMLString(html, baseURL: nil)
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
    view.stopLoading()
    view.configuration.userContentController.removeAllScriptMessageHandlers()
  }

  @MainActor final class Coordinator: NSObject, WKNavigationDelegate, UIGestureRecognizerDelegate {
    var shown: String?
    var onRequest: (String) -> Void = { _ in }
    private var tappedAt: ContinuousClock.Instant?

    @objc func tap() { tappedAt = .now }

    /// A page can ask whenever it likes. Only the reader's tap grants it, for a second and once.
    func received(_ message: String) {
      guard message.utf8.count <= 64 * 1024, message.contains("ui/open-link"),
        let tappedAt, ContinuousClock.now - tappedAt <= .seconds(1)
      else { return }
      self.tappedAt = nil
      onRequest(message)
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }

    /// The top frame stays on the page. What it embeds may come from the web, never from another
    /// app's address.
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
      let scheme = action.request.url?.scheme?.lowercased() ?? ""
      if action.shouldPerformDownload { return .cancel }
      if scheme == "about" { return .allow }
      // No target is a new window.
      guard let target = action.targetFrame, !target.isMainFrame else { return .cancel }
      return ["http", "https", "data", "blob"].contains(scheme) ? .allow : .cancel
    }

    func webView(
      _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
      response.canShowMIMEType ? .allow : .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      if let shown { webView.loadHTMLString(shown, baseURL: nil) }
    }
  }
}

/// Takes the page's messages without keeping the view alive: the controller holds on to it.
private final class PageMessages: NSObject, WKScriptMessageHandler {
  static let name = "rycoPage"
  private weak var coordinator: PageView.Coordinator?

  init(_ coordinator: PageView.Coordinator) { self.coordinator = coordinator }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    // The wrapper passes on what the page may say; the page's own frame has no say here.
    guard message.frameInfo.isMainFrame, let text = message.body as? String else { return }
    coordinator?.received(text)
  }
}
