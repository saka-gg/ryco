import SwiftUI
import WebKit

/// The browser around a page. Everything the page must not reach is kept from it here.
struct PageView: UIViewRepresentable {
  /// The page's colours, as the core's scripts that set them in the running page.
  struct Theme: Equatable {
    /// What the document was made with.
    var made: String
    var now: String
  }

  let html: String
  /// In a row of the conversation, which scrolls instead of the page until the page is taller than
  /// its frame. It is kept in the same way everywhere.
  var isInPlace = false
  var theme: Theme?
  /// Where the core's answers go to the page.
  var outlet: PageOutlet?
  /// What the page asked right after the reader's tap.
  let onRequest: (String) -> Void
  /// What it says by itself: how tall it is, or a request nobody tapped for.
  var onReport: (String) -> Void = { _ in }
  /// The page ended its process twice, such as by filling the memory.
  let onCrash: () -> Void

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
    view.uiDelegate = context.coordinator
    view.allowsLinkPreview = false
    view.allowsBackForwardNavigationGestures = false
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.backgroundColor = .clear
    // The page reaches the bottom of the screen; it scrolls inside its own frame.
    view.scrollView.contentInsetAdjustmentBehavior = .never
    // The top frame is as tall as the view; only the page's own frame scrolls.
    if isInPlace { view.scrollView.isScrollEnabled = false }
    let tap = UITapGestureRecognizer(
      target: context.coordinator, action: #selector(Coordinator.tap))
    tap.cancelsTouchesInView = false
    tap.delegate = context.coordinator
    view.addGestureRecognizer(tap)
    outlet?.view = view
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    context.coordinator.onRequest = onRequest
    context.coordinator.onReport = onReport
    context.coordinator.onCrash = onCrash
    outlet?.view = view
    guard context.coordinator.shown != html else {
      context.coordinator.show(theme?.now, in: view)
      return
    }
    context.coordinator.shown = html
    context.coordinator.madeWith = theme?.made
    context.coordinator.theme = theme?.now
    view.loadHTMLString(html, baseURL: nil)
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
    view.stopLoading()
    view.configuration.userContentController.removeAllScriptMessageHandlers()
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate,
    UIGestureRecognizerDelegate
  {
    var shown: String?
    var onRequest: (String) -> Void = { _ in }
    var onReport: (String) -> Void = { _ in }
    var onCrash: () -> Void = {}
    var madeWith: String?
    var theme: String?
    private var hasCrashed = false
    private var tappedAt: ContinuousClock.Instant?
    /// The latest of each kind: a request to write, and the page's height.
    private var reports: [Bool: String] = [:]
    private var isReporting = false

    @objc func tap() { tappedAt = .now }

    /// A page can ask whenever it likes. Only the reader's tap grants it, for a second and once.
    func received(_ message: String) {
      guard message.utf8.count <= 64 * 1024 else { return }
      let isMessage = message.contains("ui/message")
      if isMessage || message.contains("ui/open-link") {
        let isGranted = tappedAt.map { ContinuousClock.now - $0 <= .seconds(1) } ?? false
        tappedAt = nil
        if isGranted { return onRequest(message) }
        // A page that asked to write to the chat hears that it may not.
        if isMessage { reportSoon(message, isRequest: true) }
      } else if message.contains("ui/notifications/size-changed") {
        reportSoon(message, isRequest: false)
      }
    }

    /// However much a page says, the app looks at the latest of it a few times a second.
    private func reportSoon(_ message: String, isRequest: Bool) {
      reports[isRequest] = message
      guard !isReporting else { return }
      isReporting = true
      Task {
        while !reports.isEmpty {
          let next = reports.values
          reports = [:]
          next.forEach(onReport)
          try? await Task.sleep(for: .milliseconds(100))
        }
        isReporting = false
      }
    }

    /// The page keeps running, and what it holds, while its colours change.
    func show(_ theme: String?, in view: WKWebView) {
      guard let theme, theme != self.theme else { return }
      self.theme = theme
      if !view.isLoading { view.evaluateJavaScript(theme) }
    }

    /// The document may be from before the last change.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      if let theme, theme != madeWith { webView.evaluateJavaScript(theme) }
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
      // No target is a new window. The page's own frame stays on the page too: a site in its place
      // would look like the agent's work. A link in it arrives as a message instead.
      guard let target = action.targetFrame, !target.isMainFrame,
        target.request.url?.scheme?.lowercased() != "about"
      else { return .cancel }
      return ["http", "https", "data", "blob"].contains(scheme) ? .allow : .cancel
    }

    func webView(
      _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
      response.canShowMIMEType ? .allow : .cancel
    }

    /// The camera and the microphone are the app's to use, never a page's.
    func webView(
      _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
      initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType
    ) async -> WKPermissionDecision { .deny }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      // iOS ends pages in the background too. One that ends itself would do so again and again.
      guard !hasCrashed, let shown else { return onCrash() }
      hasCrashed = true
      webView.loadHTMLString(shown, baseURL: nil)
    }
  }
}

/// The way back into a page: what the core has to tell it, as a script of the core's own.
@MainActor final class PageOutlet {
  fileprivate weak var view: WKWebView?

  func run(_ script: String) { view?.evaluateJavaScript(script) }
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
