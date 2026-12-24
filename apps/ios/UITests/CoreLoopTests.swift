import XCTest

/// Pairing, the chats list and a chat that updates live, against a real node.
@MainActor final class CoreLoopTests: XCTestCase {
  private let app = XCUIApplication()

  func testPairsFromTheLaunchEnvironmentAndFollowsAChat() async throws {
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_PAIRING_URL"] = try await node.pairingLink()
    app.launch()

    let chat = app.descendants(matching: .any)["chats.row.\(node.threadID)"].firstMatch
    try require(chat, "The chats list never showed the chat.", within: 30)
    try require(app.staticTexts["Second chat"], "The second chat is missing.")
    screenshot("chats")

    chat.tap()
    try require(message("thread.user", containing: "Say hello"), "The chat did not open.")
    try require(message("thread.assistant", containing: node.reply), "The reply is missing.")
    screenshot("thread")

    // A message sent from elsewhere, and the reply streamed to it, arrive by themselves.
    let question = "Is this live? \(UUID().uuidString.prefix(8))"
    let replies = messages("thread.assistant", containing: node.replyEnd)
    let before = replies.count
    try await node.send(question)
    try require(message("thread.user", containing: question), "The new message never arrived.")
    try require(replies.element(boundBy: before), "The live reply never ended.")
    screenshot("thread after a live reply")
  }

  func testPairsFromTheTextFieldAndSaysWhyALinkFailed() async throws {
    let node = try ScratchNode()
    app.launch()

    let field = app.textFields["pairing.link"]
    try require(field, "The pairing screen never appeared.")
    field.tap()
    field.typeText("hello\n")
    try require(app.staticTexts["pairing.error"], "A bad link had no message.")
    screenshot("pairing error")

    field.tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
    field.typeText(try await node.pairingLink() + "\n")
    try require(app.staticTexts["First chat"], "The chats list never showed the chat.", within: 30)
  }

  func testLoadsTheCoreFromTheURLGivenAtLaunch() async throws {
    let node = try ScratchNode()
    // Nothing is served there, so an app that fell back to its own core would show itself.
    app.launchEnvironment["RYCO_CORE_URL"] = node.coreURL.absoluteString + ".missing"
    app.launch()
    try require(app.staticTexts["Ryco could not start"], "The missing core went unnoticed.")

    app.launchEnvironment["RYCO_CORE_URL"] = node.coreURL.absoluteString
    app.launch()
    try require(app.textFields["pairing.link"], "The served core did not start.")
  }

  private struct Missing: LocalizedError {
    let errorDescription: String?
  }

  /// Ends the test when the element does not appear. `continueAfterFailure`
  /// would do that with an exception, which crashes the runner in an async test.
  private func require(
    _ element: XCUIElement, _ message: String, within limit: TimeInterval = 20
  ) throws {
    if element.waitForExistence(timeout: limit) { return }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  private func messages(_ identifier: String, containing text: String) -> XCUIElementQuery {
    app.staticTexts.matching(identifier: identifier)
      .matching(NSPredicate(format: "label CONTAINS %@", text))
  }

  private func message(_ identifier: String, containing text: String) -> XCUIElement {
    messages(identifier, containing: text).firstMatch
  }

  private func screenshot(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
