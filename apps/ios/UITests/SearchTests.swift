import XCTest

/// Search over chats this test starts; the agent repeats nothing of what it is asked.
@MainActor final class SearchTests: UITestCase {
  func testFindsAChatByItsTitleAndByItsText() async throws {
    let node = try ScratchNode()
    let titled = try await node.start("Zebra crossing")
    let told = try await node.startChat("Plain name", "Say hello to the marmalade cat")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    let field = try openSearch()
    try require(empty, "Nothing says what can be searched.")
    screenshotInBothAppearances("search prompt")

    field.typeText("zebra")
    let byTitle = result(chat: titled)
    try require(byTitle, "The title was not found.", within: 60)
    XCTAssertFalse(result(chat: told).exists)
    screenshotInBothAppearances("search by title")
    byTitle.tap()
    try require(app.textViews["composer.text"].firstMatch, "The result did not open its chat.")
    XCTAssertTrue(sent(containing: "Say hello").firstMatch.waitForExistence(timeout: 20))
    app.navigationBars.buttons.firstMatch.tap()

    // The question is still there, and what it found.
    try require(byTitle, "The results did not stay.")
    XCTAssertEqual(text(of: field), "zebra")
    app.buttons["Clear text"].tap()
    try require(empty, "An empty field still shows results.")
    field.tap()
    field.typeText("marmalade")
    let byText = result(chat: told)
    try require(byText, "The message was not found.", within: 60)
    screenshotInBothAppearances("search by message")
    byText.tap()
    try require(
      sent(containing: "marmalade").firstMatch, "The result did not open at its message.")
  }

  func testNarrowsToAScopeAndSaysThatNothingWasFound() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Quokka census")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    let field = try openSearch()
    field.typeText("quokka")
    let found = result(chat: thread)
    try require(found, "The title was not found.", within: 60)

    try scope("Tasks").tap()
    try require(empty, "The scope did not leave out the chat.", within: 60)
    XCTAssertFalse(found.exists)
    screenshotInBothAppearances("search in tasks")

    try scope("PRs").tap()
    try require(app.buttons["All repositories"], "There is no choice of repositories.")
    app.buttons["All repositories"].tap()
    try require(empty, "Searching every repository never ended.", within: 90)
    screenshotInBothAppearances("search in all repositories")

    try scope("Everything").tap()
    try require(found, "Everything does not have the chat again.", within: 60)
    app.buttons["Clear text"].tap()
    field.tap()
    field.typeText("xyzzy nothing has this")
    try require(empty, "Nothing says that nothing was found.", within: 60)
    XCTAssertFalse(found.exists)
    screenshotInBothAppearances("search without results")
  }

  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    let thread = try await node.startChat(
      "Ocelot habitat survey of the northern valleys", "Where does the ocelot sleep at noon?")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    useLargestText()
    let field = try openSearch()
    screenshot("search prompt largest text")
    field.typeText("ocelot")
    let found = result(chat: thread)
    try require(found, "The title was not found.", within: 60)
    screenshot("search largest text typing")
    app.swipeUp()
    screenshot("search largest text")
    XCTAssertGreaterThanOrEqual(found.frame.height, 44)
    for _ in 0..<4 where !found.isHittable { app.swipeDown() }
    found.tap()
    try require(app.textViews["composer.text"].firstMatch, "The result did not open its chat.")
  }

  private func openSearch() throws -> XCUIElement {
    let button = app.buttons["chats.search"]
    try require(button, "The Chats screen has no search.", within: 30)
    button.tap()
    // The Chats tab looks among chats first.
    let everything = app.buttons["chats.search.everything"]
    try require(everything, "The search of Chats does not lead on.")
    everything.tap()
    try require(app.navigationBars["Search"], "Search did not open.")
    let field = app.textFields["search.field"]
    try require(field, "Search has no field.")
    // It opens ready to type.
    try waitUntil(app.keyboards.firstMatch, "did not come up") { $0.exists }
    return field
  }

  /// A scope's chip; "Tasks" is a tab too.
  private func scope(_ title: String) throws -> XCUIElement {
    let scope = app.scrollViews["search.scopes"].buttons[title]
    try require(scope, "There is no scope \(title).")
    return scope
  }

  private var empty: XCUIElement {
    app.descendants(matching: .any)["search.empty"].firstMatch
  }

  /// The chat itself, or a message in it.
  private func result(chat thread: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'search.result.' AND identifier CONTAINS %@", thread)
    ).firstMatch
  }
}
