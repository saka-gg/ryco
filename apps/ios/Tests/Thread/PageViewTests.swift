import SwiftUI
import Testing
import UIKit
import WebKit

@testable import Ryco

/// What a published page may do, asked from the top frame: closer to the app than the page's own
/// frame ever is.
@MainActor final class PageViewTests {
  private let window: UIWindow
  private var requests: [String] = []
  private var reports: [String] = []
  private var crashes = 0

  init() throws {
    let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    window = UIWindow(windowScene: scene)
    window.isHidden = false
  }

  deinit { MainActor.assumeIsolated { window.isHidden = true } }

  private func show(
    _ html: String, inPlace: Bool = false, theme: PageView.Theme? = nil, outlet: PageOutlet? = nil
  ) async throws -> WKWebView {
    window.rootViewController = UIHostingController(
      rootView: PageView(
        html: html, isInPlace: inPlace, theme: theme, outlet: outlet,
        onRequest: { self.requests.append($0) }, onReport: { self.reports.append($0) },
        onCrash: { self.crashes += 1 }))
    window.layoutIfNeeded()
    func find(_ view: UIView) -> WKWebView? {
      view as? WKWebView ?? view.subviews.lazy.compactMap(find).first
    }
    let web = try #require(find(window))
    for _ in 0..<200 where web.title != "ready" { try await Task.sleep(for: .milliseconds(25)) }
    #expect(web.title == "ready")
    return web
  }

  private static func page(_ script: String) -> String {
    "<!doctype html><html><head><title>ready</title></head><body><script>\(script)</script></body></html>"
  }

  @Test func keepsNothingAndSharesNothing() async throws {
    let web = try await show(Self.page(""))
    #expect(!web.configuration.websiteDataStore.isPersistent)
    #expect(web.configuration.websiteDataStore !== WKWebsiteDataStore.default())
    // No origin of its own to reach files or a site's cookies with.
    #expect(try await web.evaluateJavaScript("location.href") as? String == "about:blank")
    #expect(try await web.evaluateJavaScript("self.origin") as? String == "null")
    // The one handler, and nothing of the app's core.
    let handlers =
      "['rycoPage','ryco','rycoCore','__rycoHost'].filter(n=>webkit.messageHandlers[n]).join()"
    #expect(try await web.evaluateJavaScript(handlers) as? String == "rycoPage")
    let globals = "Object.getOwnPropertyNames(window).filter(n=>/ryco/i.test(n)).join()"
    #expect(try await web.evaluateJavaScript(globals) as? String == "")
  }

  @Test(arguments: [
    "https://example.invalid/", "ryco-native://machines", "file:///etc/hosts", "tel:1",
    "data:text/html,elsewhere",
  ])
  func staysOnThePage(address: String) async throws {
    let script =
      "document.body.id='still here';try{location.href=\(address.debugDescription)}catch{}"
    let web = try await show(Self.page(script))
    try await Task.sleep(for: .milliseconds(400))
    #expect(try await web.evaluateJavaScript("document.body.id") as? String == "still here")
    #expect(web.url?.absoluteString == "about:blank")
    #expect(UIApplication.shared.applicationState != .background)
  }

  /// The page's own frame, as the core wraps it: whatever it calls itself first, no site takes its
  /// place. What it embeds shows.
  @Test(arguments: ["", "location.hash='x';", "history.replaceState(null,'','#y');"])
  func aSiteNeverTakesThePlaceOfThePage(first: String) async throws {
    let page = """
      <iframe src='data:text/html,<script>parent.postMessage("embedded","*")</script>'></iframe>
      <script>onmessage=e=>parent.postMessage(e.data,'*');
      setInterval(()=>parent.postMessage('page','*'),50);
      setTimeout(()=>{try{\(first)}catch{}setTimeout(()=>{location.href='data:text/html,'+encodeURIComponent(
      '<script>parent.postMessage("replaced","*")</scr'+'ipt>')},50)},100);</script>
      """
    let escaped = page.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "\"", with: "&quot;")
    let web = try await show(
      """
      <!doctype html><html><head><title>ready</title><script>window.seen={};window.count=0;
      addEventListener('message',e=>{seen[e.data]=1;if(e.data=='page')count++})</script></head>
      <body><iframe sandbox="allow-scripts allow-forms" srcdoc="\(escaped)"></iframe></body></html>
      """)
    try await Task.sleep(for: .milliseconds(600))
    let seen = try await web.evaluateJavaScript("Object.keys(seen).sort().join()") as? String
    #expect(seen == "embedded,page")
    let before = try #require(try await web.evaluateJavaScript("count") as? Int)
    try await Task.sleep(for: .milliseconds(300))
    let after = try #require(try await web.evaluateJavaScript("count") as? Int)
    #expect(after > before, "The page is gone from its frame.")
  }

  @Test func givesUpOnAPageThatEndsItselfTwice() async throws {
    let web = try await show(Self.page(""))
    let coordinator = try #require(web.navigationDelegate as? PageView.Coordinator)
    coordinator.webViewWebContentProcessDidTerminate(web)
    #expect(crashes == 0)
    coordinator.webViewWebContentProcessDidTerminate(web)
    #expect(crashes == 1)
  }

  @Test func readsNoFileAndOpensNoWindow() async throws {
    let web = try await show(Self.page("window.opened=window.open('https://example.invalid/')"))
    #expect(try await web.evaluateJavaScript("window.opened===null") as? Bool == true)
    let home = NSHomeDirectory().debugDescription
    let read = "try{const r=await fetch('file://'+\(home));return 'read'}catch{return 'kept out'}"
    let answer = try await web.callAsyncJavaScript(read, contentWorld: .page)
    #expect(answer as? String == "kept out")
  }

  @Test func passesARequestOnOnlyAfterATapAndOnce() async throws {
    let message = #"{"method":"ui/open-link","params":{"url":"https://example.invalid/"}}"#
    let web = try await show(
      Self.page("window.ReactNativeWebView.postMessage(\(message.debugDescription))"))
    try await Task.sleep(for: .milliseconds(200))
    #expect(requests.isEmpty, "The page asked by itself, and it went through.")

    let coordinator = try #require(web.navigationDelegate as? PageView.Coordinator)
    coordinator.tap()
    coordinator.received(#"{"method":"ui/anything"}"#)
    coordinator.received(message + String(repeating: " ", count: 64 * 1024))
    #expect(requests.isEmpty)
    coordinator.received(message)
    coordinator.received(message)
    #expect(requests == [message])
  }

  /// In the conversation it is the same browser with the same locks. Only the row scrolls.
  @Test func isKeptTheSameWayInPlace() async throws {
    let script = """
      document.body.id='still here';window.opened=window.open('https://example.invalid/');
      try{location.href='ryco-native://machines'}catch{}
      setTimeout(()=>{try{location.href='https://example.invalid/'}catch{}},50)
      """
    let web = try await show(Self.page(script), inPlace: true)
    try await Task.sleep(for: .milliseconds(400))
    #expect(try await web.evaluateJavaScript("document.body.id") as? String == "still here")
    #expect(try await web.evaluateJavaScript("window.opened===null") as? Bool == true)
    #expect(web.url?.absoluteString == "about:blank")
    #expect(!web.configuration.websiteDataStore.isPersistent)
    #expect(!web.configuration.preferences.javaScriptCanOpenWindowsAutomatically)
    #expect(try await web.evaluateJavaScript("self.origin") as? String == "null")
    let handlers =
      "['rycoPage','ryco','rycoCore','__rycoHost'].filter(n=>webkit.messageHandlers[n]).join()"
    #expect(try await web.evaluateJavaScript(handlers) as? String == "rycoPage")
    #expect(!web.scrollView.isScrollEnabled)

    let message = #"{"method":"ui/open-link","params":{"url":"https://example.invalid/"}}"#
    let coordinator = try #require(web.navigationDelegate as? PageView.Coordinator)
    coordinator.received(message)
    #expect(requests.isEmpty && reports.isEmpty)
    coordinator.tap()
    coordinator.received(message)
    coordinator.received(message)
    #expect(requests == [message])
  }

  /// A message is a request only after a tap, and what a page says by itself never floods the app.
  @Test func passesOnWhatThePageSaysByItselfAsNoMoreThanThat() async throws {
    let web = try await show(Self.page(""))
    let coordinator = try #require(web.navigationDelegate as? PageView.Coordinator)
    let ask = #"{"method":"ui/message","params":{}}"#
    coordinator.received(ask)
    try await Task.sleep(for: .milliseconds(250))
    #expect(requests.isEmpty)
    #expect(reports == [ask])
    coordinator.tap()
    coordinator.received(ask)
    coordinator.received(ask)
    #expect(requests == [ask])

    reports = []
    for height in 1...500 {
      coordinator.received(
        #"{"method":"ui/notifications/size-changed","params":{"height":\#(height)}}"#)
    }
    try await Task.sleep(for: .milliseconds(400))
    // The second request, which no tap came with, is not lost among the heights.
    #expect(reports.count == 2)
    #expect(reports.contains(ask) && reports.contains { $0.contains("500") })
  }

  @Test func changesItsColoursWithoutStartingOver() async throws {
    let outlet = PageOutlet()
    let page = Self.page("window.colours='none';window.held='kept'")
    let web = try await show(
      page, theme: .init(made: "colours='light'", now: "colours='light'"), outlet: outlet)
    #expect(try await web.evaluateJavaScript("colours") as? String == "none")
    let coordinator = try #require(web.navigationDelegate as? PageView.Coordinator)
    coordinator.show("colours='dark'", in: web)
    outlet.run("window.told='yes'")
    #expect(try await web.evaluateJavaScript("[colours,held,told].join()") as? String == "dark,kept,yes")
  }
}
