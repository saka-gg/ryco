import XCTest

/// Alerts from the system to the app. They arrive as the extension leaves them: `simctl push`
/// does not run it.
final class NotificationTests: UITestCase {
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  private var banner: XCUIElement {
    springboard.descendants(matching: .any)["NotificationShortLookView"].firstMatch
  }

  /// An alert about a chat of the node.
  private func push(
    _ node: ScratchNode, chat: String, kind: String = "completed", category: String = "ryco.result",
    title: String, body: String, requestId: String? = nil
  ) async throws {
    var payload: [String: Any] = [
      "aps": [
        "alert": ["title": title, "body": body], "category": category, "sound": "default",
        "thread-id": "\(node.environmentID)/\(chat)",
      ],
      "environmentId": node.environmentID, "threadId": chat, "kind": kind,
    ]
    payload["requestId"] = requestId
    try await node.push(JSONSerialization.data(withJSONObject: payload))
  }

  private func alertSwitch(_ id: String) -> XCUIElement {
    app.switches["settings.\(id)"].firstMatch
  }

  /// Turns alerts on through the settings, and says yes when iOS asks, which it does once.
  private func turnAlertsOn(screenshots: Bool = false) throws {
    app.tabBars.buttons["Settings"].tap()
    let entry = app.buttons["settings.notifications"]
    try require(entry, "The settings have no row for notifications.")
    entry.tap()
    let alerts = alertSwitch("thread-alerts")
    try require(alerts, "The notification settings never came.")
    XCTAssertFalse(alertSwitch("sound").exists)
    if screenshots { screenshotInBothAppearances("notifications off") }
    alerts.switches.firstMatch.exists ? alerts.switches.firstMatch.tap() : alerts.tap()
    let question = springboard.alerts.firstMatch
    if question.waitForExistence(timeout: 10) {
      screenshotOfScreen("notifications permission")
      // The second button allows it, in whatever language the simulator speaks.
      question.buttons.element(boundBy: 1).tap()
    }
    try require(alertSwitch("sound"), "The alerts were not turned on.")
  }

  /// Until iOS counts the app as away, it asks it whether an alert shows.
  private func leaveApp() throws {
    XCUIDevice.shared.press(.home)
    guard app.wait(for: .runningBackgroundSuspended, timeout: 20) || app.state != .runningForeground
    else { throw Missing(errorDescription: "The app did not leave the screen.") }
  }

  private func screenshotOfScreen(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  func testSettingsAreKept() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    try turnAlertsOn(screenshots: true)
    let approval = alertSwitch("approval")
    try require(approval, "The kinds of alerts are missing.")
    XCTAssertEqual(approval.value as? String, "1")
    screenshotInBothAppearances("notifications on")
    approval.switches.firstMatch.exists ? approval.switches.firstMatch.tap() : approval.tap()
    let off = expectation(for: NSPredicate(format: "value == '0'"), evaluatedWith: approval)
    await fulfillment(of: [off], timeout: 10)

    relaunch()
    openLink("settings/notifications")
    try require(approval, "The settings did not come back.")
    XCTAssertEqual(approval.value as? String, "0")
  }

  func testATapOpensTheChatWhereverTheAppIs() async throws {
    let node = try ScratchNode()
    let other = try await node.startChat("Told by an alert", "Hello from the other chat")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    try turnAlertsOn()

    // In front, on another screen.
    try await push(node, chat: other, title: "Finished", body: "Told by an alert")
    // A machine the app is connected to tells it itself, so the push stays quiet.
    XCTAssertFalse(banner.waitForExistence(timeout: 4))

    // In the background.
    try leaveApp()
    try await push(node, chat: other, title: "Finished", body: "Told by an alert")
    try require(banner, "The alert never showed.")
    screenshotOfScreen("notifications alert")
    banner.tap()
    let message = sent(containing: "Hello from the other chat").firstMatch
    try require(message, "The chat did not open from the background.")

    // Closed.
    app.terminate()
    try await push(node, chat: node.threadID, title: "Finished", body: "First chat")
    try require(banner, "The alert never showed with the app closed.")
    banner.tap()
    try require(
      sent(containing: "Say hello").firstMatch, "The chat did not open from a cold start.",
      within: 40)
    XCTAssertFalse(message.exists)
  }

  func testAnApprovalIsAnsweredFromTheAlert() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Asks first", "[approve]", asksFirst: true, detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    try turnAlertsOn()
    openLink("threads/\(node.environmentID)/\(chat)")
    let deny = app.buttons["thread.approval.deny"]
    try require(deny, "The chat never asked.")
    let requestId = try await node.pendingApproval(in: chat)

    // One that shows not all of it but offers Approve all the same: the app does not take it.
    try leaveApp()
    try await push(
      node, chat: chat, kind: "approval", category: "ryco.approval",
      title: "Needs approval", body: "Run command: rm", requestId: requestId)
    try answer("Approve")
    let refusal = app.buttons["composer.error"]
    try require(refusal, "Nobody said that it was not approved.", within: 40)
    XCTAssertTrue(refusal.label.contains("did not show all of this request"), refusal.label)
    XCTAssertTrue(deny.exists)
    let pending = try await node.pendingApproval(in: chat)
    XCTAssertEqual(pending, requestId)
    screenshotInBothAppearances("notifications not approved")

    // As the extension offers it then.
    try leaveApp()
    try await push(
      node, chat: chat, kind: "approval", category: "ryco.approval.review",
      title: "Needs approval", body: "Run command: rm", requestId: requestId)
    try answer("Deny", insteadOf: "Approve")
    let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: deny)
    await fulfillment(of: [gone], timeout: 40)
  }

  /// Opens the alert's buttons and taps one.
  private func answer(_ label: String, insteadOf missing: String? = nil) throws {
    try require(banner, "The alert never showed.")
    banner.press(forDuration: 1.5)
    let button = springboard.buttons[label]
    try require(button, "The alert has no \(label).")
    if let missing { XCTAssertFalse(springboard.buttons[missing].exists) }
    screenshotOfScreen("notifications \(label)")
    button.tap()
  }
}
