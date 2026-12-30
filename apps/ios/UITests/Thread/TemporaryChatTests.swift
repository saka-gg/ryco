import XCTest

/// Chats their machine deletes: when, Keep, and that this phone writes nothing of them down.
@MainActor final class TemporaryChatTests: UITestCase {
  private var status: XCUIElement { app.staticTexts["thread.temporary.status"].firstMatch }
  private var keep: XCUIElement { app.buttons["thread.temporary.keep"].firstMatch }
  private var menu: XCUIElement { app.buttons["thread.menu"].firstMatch }
  private var field: XCUIElement { app.textViews["composer.text"].firstMatch }

  func testSaysWhenItGoesAndKeepsIt() async throws {
    let node = try ScratchNode()
    let title = unique("Try another parser")
    let chat = try await node.startChat(title, "[long 40]")
    try await node.makeTemporary(chat, .init(afterMinutes: 60))
    launchFresh(pairingLink: try await node.pairingLink())
    let row = chatRow(titled: title)
    try waitUntil(row, "is not marked", within: 40) {
      $0.exists && $0.label.contains("Temporary chat")
    }
    screenshotInBothAppearances("home")
    row.tap()
    try waitUntil(app.otherElements["thread.banner.temporary"].firstMatch, "does not say when") {
      _ in self.says("Deleted in 60 minutes") || self.says("Deleted in 59 minutes")
    }
    try waitUntil(keep, "is not enabled") { $0.exists && $0.isEnabled }
    screenshotInBothAppearances("banner")

    menu.tap()
    try require(app.buttons["Keep this chat"], "The menu does not offer Keep.")
    screenshotInBothAppearances("menu")
    dismissMenu()

    // Keeping it leaves the reader where they are, with what they wrote.
    field.tap()
    field.typeText("Half a thought")
    app.swipeDown(velocity: .slow)
    let line = try XCTUnwrap(firstReply(), "The conversation is not on the screen.")
    let before = line.frame.minY
    keep.tap()
    try requireGone(keep, "Keep did not make it an ordinary chat.")
    XCTAssertEqual(line.frame.minY, before, accuracy: 1, "The conversation moved.")
    XCTAssertEqual(text(of: field), "Half a thought")
    screenshotInBothAppearances("kept")
    menu.tap()
    try require(app.buttons["Rename…"], "The menu did not open.")
    XCTAssertFalse(app.buttons["Keep this chat"].exists)
    dismissMenu()
    goBack()
    try waitUntil(row, "is still marked in the list") {
      $0.exists && !$0.label.contains("Temporary")
    }
    screenshot("home kept")

    // As an ordinary one it is saved, draft included.
    try await wait("Its draft was not saved.") {
      try await !node.savedFiles(with: "Half a thought").isEmpty
    }
    relaunch()
    try require(row, "The list did not come back.", within: 30)
    row.tap()
    try waitUntil(field, "lost the draft") { self.text(of: $0) == "Half a thought" }
  }

  func testKeepsItFromTheMenu() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat(unique("Keep from the menu"), "Say hello")
    try await node.makeTemporary(chat)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try waitUntil(status, "does not say that nothing deletes it") { _ in
      self.says("Deleted only by you")
    }
    try waitUntil(keep, "is not enabled") { $0.exists && $0.isEnabled }
    menu.tap()
    try require(app.buttons["Keep this chat"], "The menu does not offer Keep.")
    app.buttons["Keep this chat"].tap()
    try requireGone(keep, "The menu's Keep did not keep it.")
  }

  func testIsGoneWhenItsTimeRunsOutOnTheScreen() async throws {
    let node = try ScratchNode()
    let title = unique("Gone in a minute")
    let chat = try await node.startChat(title, "Say hello")
    try await node.makeTemporary(chat, .init(afterMinutes: 1))
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try waitUntil(status, "does not count the seconds") { _ in self.says("seconds") }
    screenshot("last minute")
    let gone = app.staticTexts["This temporary chat is gone"].firstMatch
    try require(gone, "The screen does not say that it is gone.", within: 120)
    XCTAssertFalse(keep.exists)
    screenshotInBothAppearances("gone")
    goBack()
    XCTAssertTrue(chatRow(titled: title).waitForNonExistence(timeout: 10), "It is still listed.")
  }

  func testWaitsForItsMachine() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat(unique("Away"), "Say hello")
    try await node.makeTemporary(chat, .init(afterMinutes: 240))
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try waitUntil(keep, "is not enabled") { $0.exists && $0.isEnabled }
    try await whileAway(node) {
      try waitUntil(keep, "still promises something", within: 60) { $0.exists && !$0.isEnabled }
      XCTAssertTrue(says("decides alone"), "It does not say why.")
      XCTAssertTrue(says("last heard"), "It still counts as if it knew.")
      screenshotInBothAppearances("away")
    }
    try waitUntil(keep, "did not come back", within: 90) { $0.exists && $0.isEnabled }
    keep.tap()
    try requireGone(keep, "Keep did not make it an ordinary chat.")
  }

  func testStaysWhileTheAgentWorks() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat(unique("At work"), "Say hello")
    try await node.makeTemporary(chat, .init(afterMinutes: 60))
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try waitUntil(status, "does not count") { _ in self.says("Deleted in") }
    try await node.send("[work]", to: chat)
    try waitUntil(status, "still counts") { _ in self.says("Stays while the agent works") }
    screenshot("at work")
  }

  /// The files of the app itself, which `simctl` shows: nothing of it is in any of them.
  func testWritesNothingOfItDown() async throws {
    let node = try ScratchNode()
    let (secret, plain) = (unique("Quartz"), unique("Granite"))
    let brief = try await node.startChat("\(secret) title", "Say \(secret) hello")
    let ordinary = try await node.startChat("\(plain) title", "Say \(plain) hello")
    try await node.makeTemporary(brief, .init(afterMinutes: 240))
    launchFresh(pairingLink: try await node.pairingLink())
    for (id, word) in [(brief, secret), (ordinary, plain)] {
      try open(chat: id)
      try waitUntil(field, "is not there") { $0.exists && $0.isHittable }
      try require(sent(containing: word).firstMatch, "The chat is empty.")
      field.tap()
      field.typeText("\(word) draft")
      goBack()
    }
    // Everything is written when the app goes to the background.
    XCUIDevice.shared.press(.home)
    try await wait("The ordinary chat's draft is not saved, so this proves nothing.") {
      try await !node.savedFiles(with: "\(plain) draft").isEmpty
    }
    let files = try await node.savedFiles(with: secret)
    XCTAssertEqual(files, [], "Something of the temporary chat is on the phone.")

    // While the app runs the draft is there.
    app.activate()
    try open(chat: brief)
    try waitUntil(field, "lost the draft") { self.text(of: $0) == "\(secret) draft" }
  }

  func testHoldsAtTheLargestTextAndInGerman() async throws {
    let node = try ScratchNode()
    let title = unique("Parser")
    let chat = try await node.startChat(title, "Say hello")
    try await node.makeTemporary(chat, .init(afterMinutes: 60))
    launchFresh(
      pairingLink: try await node.pairingLink(), language: "de", arguments: Self.largestText)
    let row = chatRow(titled: title)
    try waitUntil(row, "is not marked", within: 40) {
      $0.exists && $0.label.contains("Temporär")
    }
    try reachRow(row)
    screenshotInBothAppearances("largest home")
    row.tap()
    try waitUntil(keep, "is not there") { $0.exists && $0.isEnabled }
    XCTAssertEqual(keep.label, "Behalten")
    XCTAssertTrue(app.frame.contains(keep.frame), "Keep is not on the screen.")
    screenshotInBothAppearances("largest banner")
    menu.tap()
    try require(app.buttons["Diesen Chat behalten"], "The menu does not offer Keep.")
    screenshot("largest menu")
    dismissMenu()

    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de"]
    relaunch()
    try require(row, "The list did not come back.", within: 30)
    row.tap()
    try waitUntil(keep, "is not there") { $0.exists && $0.isEnabled }
    screenshotInBothAppearances("german banner")
  }

  // MARK: Steps

  /// The banner's text is one element for VoiceOver.
  private func says(_ text: String) -> Bool {
    let predicate = NSPredicate(format: "label CONTAINS %@", text)
    return app.descendants(matching: .any)["thread.banner.temporary"].firstMatch
      .descendants(matching: .any).matching(predicate).firstMatch.exists
  }

  private func firstReply() -> XCUIElement? {
    let reply = app.textViews.matching(NSPredicate(format: "identifier != 'composer.text'"))
      .firstMatch
    return reply.waitForExistence(timeout: 10) ? reply : nil
  }

  private func dismissMenu() {
    // The keyboard takes a tap for itself, also under an open menu.
    let height = app.keyboards.firstMatch.exists ? 0.45 : 0.75
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: height)).tap()
    // A button under the open menu cannot be tapped.
    _ = app.buttons["Rename…"].waitForNonExistence(timeout: 5)
  }

  private func goBack() { app.navigationBars.buttons.firstMatch.tap() }

  private func wait(_ problem: String, for condition: () async throws -> Bool) async throws {
    for _ in 0..<20 {
      if try await condition() { return }
      try await Task.sleep(for: .seconds(1))
    }
    screenshot("failure")
    throw Missing(errorDescription: problem)
  }
}
