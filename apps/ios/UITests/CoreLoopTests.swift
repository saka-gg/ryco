import XCTest

/// Pairing, the chats list and a chat that updates live, against a real node.
@MainActor final class CoreLoopTests: UITestCase {
  func testPairsFromTheLaunchEnvironmentAndFollowsAChat() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())

    let chat = chatRow(node)
    try require(chat, "The chats list never showed the chat.", within: 30)
    try require(chatRow(titled: "Second chat"), "The second chat is missing.")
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
    launchFresh()

    let field = app.textFields["pairing.link"]
    try require(field, "The pairing screen never appeared.")
    field.tap()
    field.typeText("hello\n")
    try require(app.staticTexts["pairing.error"], "A bad link had no message.")
    screenshot("pairing error")

    field.tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
    field.typeText(try await node.pairingLink() + "\n")
    try require(chatRow(titled: "First chat"), "The chats list never showed the chat.", within: 30)
  }

  func testLoadsTheCoreFromTheURLGivenAtLaunch() async throws {
    let node = try ScratchNode()
    // Nothing is served there, so an app that fell back to its own core would show itself.
    app.launchEnvironment["RYCO_CORE_URL"] = node.coreURL.absoluteString + ".missing"
    launchFresh()
    try require(app.staticTexts["Ryco could not start"], "The missing core went unnoticed.")

    app.launchEnvironment["RYCO_CORE_URL"] = node.coreURL.absoluteString
    launchFresh()
    try require(app.textFields["pairing.link"], "The served core did not start.")
  }

  private func messages(_ identifier: String, containing text: String) -> XCUIElementQuery {
    app.staticTexts.matching(identifier: identifier)
      .matching(NSPredicate(format: "label CONTAINS %@", text))
  }

  private func message(_ identifier: String, containing text: String) -> XCUIElement {
    messages(identifier, containing: text).firstMatch
  }
}
