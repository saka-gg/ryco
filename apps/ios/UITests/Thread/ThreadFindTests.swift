import XCTest

/// Find in chat against a real node: every match comes into view, wherever it is.
@MainActor final class ThreadFindTests: UITestCase {
  private var field: XCUIElement { app.textFields["thread.find.field"].firstMatch }
  private var status: XCUIElement { app.staticTexts["thread.find.status"].firstMatch }
  private var older: XCUIElement { app.buttons["thread.find.older"].firstMatch }
  private var timeline: XCUIElement { app.collectionViews["thread.timeline"].firstMatch }

  private func openFind() throws {
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    let item = app.buttons["Find in chat"].firstMatch
    try require(item, "The menu does not offer it.")
    item.tap()
    // A menu that is still opening can lose the tap.
    if !field.waitForExistence(timeout: 3), item.exists { item.tap() }
    try require(field, "Nothing to search with.")
  }

  private func wait(for label: String, within limit: TimeInterval = 20) throws {
    try waitUntil(status, "does not say “\(label)”", within: limit) {
      $0.exists && $0.label == label
    }
    // The list goes there, and the text says where it is.
    settle(1)
  }

  /// The mark of the current match is the only thing of its color in these chats.
  private func assertMatchIsVisible(_ message: String) throws {
    let isVisible = try hasPixel(timeline) { red, green, blue in
      red > 120 && red - blue > 60 && green - blue > 25
    }
    if !isVisible { screenshot("failure") }
    XCTAssertTrue(isVisible, message)
  }

  func testGoesToEachMatchInsideALongReply() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Needles", "[needles]")
    try await node.send("[needles] and a needle of my own", to: chat)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: "Paragraph 39").firstMatch, "The reply is missing.")
    try openFind()
    screenshotInBothAppearances("find empty")
    field.typeText("needle")
    // Two replies with four each, "needles" twice in what was sent, and the needle in it.
    try wait(for: "11 of 11")
    for match in stride(from: 11, through: 7, by: -1) {
      try wait(for: "\(match) of 11")
      try assertMatchIsVisible("Match \(match) is not on the screen.")
      if match > 7 {
        screenshot("find match \(match)")
        older.tap()
      } else {
        screenshotInBothAppearances("find match in own message")
      }
    }
    app.buttons["thread.find.newer"].tap()
    try wait(for: "8 of 11")

    field.typeText("x")
    try wait(for: "No results")
    screenshotInBothAppearances("find nothing")
    XCTAssertFalse(app.textViews["composer.text"].isHittable, "The composer takes the chat's room.")
    // Its middle: a plain tap may land on its corner, outside the bar's rounded one.
    app.buttons["thread.find.close"]
      .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    try waitUntil(app.textViews["composer.text"].firstMatch, "did not come back") { $0.isHittable }
  }

  func testFindsAtTheLargestTextSize() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Large needles", "[needles]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try open(chat: chat)
    try openFind()
    field.typeText("needle")
    try wait(for: "5 of 5")
    try assertMatchIsVisible("The match is not on the screen.")
    screenshotInBothAppearances("find largest text")
  }

  /// The reader is at the end; the word is only at the very start, which is not loaded.
  func testFindsAtTheStartOfAChatWithThousandsOfRows() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Thousands", "A haystack to begin with")
    try await node.send("[long 1500]", to: chat)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: "Part 1500").firstMatch, "The chat never ended.", within: 240)
    relaunch()
    try open(chat: chat)
    try require(timeline, "The conversation is missing.")
    try openFind()
    field.typeText("haystack")
    let start = Date.now
    try wait(for: "1 of 1", within: 60)
    print("FIND first of 3000 rows: \(Date.now.timeIntervalSince(start)) s")
    try require(sent(containing: "A haystack to begin with").firstMatch, "It did not go there.")
    try assertMatchIsVisible("The match is not on the screen.")
    screenshot("find in thousands")

    // Hundreds of matches: the count is there, and stepping stays quick.
    let clear = field.buttons.firstMatch
    if clear.exists { clear.tap() } else { field.typeText(String(repeating: "\u{8}", count: 8)) }
    field.typeText("doubled")
    try waitUntil(status, "does not say there are more", within: 60) {
      $0.exists && $0.label.hasSuffix("or more")
    }
    let before = status.label
    older.tap()
    try waitUntil(status, "does not step") { $0.label != before }
    settle(1)
    try assertMatchIsVisible("The match before is not on the screen.")
    screenshot("find many in thousands \(status.label)")
  }
}
