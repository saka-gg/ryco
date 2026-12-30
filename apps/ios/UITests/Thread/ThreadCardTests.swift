import XCTest

/// What waits on the reader, asked by a real node and answered from the app.
@MainActor final class ThreadCardTests: UITestCase {
  func testAllowsAnApproval() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Approval", "[approve]", asksFirst: true, detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let allow = app.buttons["thread.approval.allow"]
    try require(allow, "The approval is missing.")
    screenshotInBothAppearances("card approval")
    allow.tap()
    try require(replies(containing: "You allowed it.").firstMatch, "The answer never arrived.")
    XCTAssertFalse(allow.exists)
  }

  func testTheEndOfALongCommandCanBeReadBeforeItIsAllowed() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat(
      "Long command", "[approve 1]", asksFirst: true, detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let more = app.descendants(matching: .any)["thread.request.more"].firstMatch
    try require(more, "Nothing says that the command goes on.")
    let command = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH '| sh'")).firstMatch
    XCTAssertTrue(command.exists, "The end of the command is missing.")
    screenshotInBothAppearances("card long command")
    // Inside the box, whose lower edge the cue marks.
    more.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -1.5))
      .press(
        forDuration: 0.05,
        thenDragTo: more.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -20)))
    let end = app.descendants(matching: .any)["thread.request.end"].firstMatch
    try require(end, "The end of the command cannot be scrolled to.", within: 5)
    XCTAssertLessThanOrEqual(command.frame.maxY, end.frame.minY + 1, "The last line is cut off.")
    XCTAssertTrue(app.buttons["thread.approval.allow"].isHittable)
    screenshotInBothAppearances("card long command end")
  }

  /// Leaving the chat and coming back keeps the cards and what was typed into them.
  func testAHalfTypedSecretOutlivesAVisitToAnotherScreen() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Half a secret", "[secret]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let field = app.secureTextFields["thread.secret.value"]
    try require(field, "The secret's card is missing.")
    field.tap()
    field.typeText("half")
    let typed = field.value as? String
    app.buttons["thread.title"].tap()
    let files = app.buttons["thread.files"].firstMatch
    try require(files, "The chat's details did not open.")
    files.tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 10), "No other screen opened.")
    app.navigationBars.buttons.firstMatch.tap()
    try require(field, "The card is gone.")
    XCTAssertEqual(field.value as? String, typed)
  }

  func testDeclinesAnApproval() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Approval", "[approve]", asksFirst: true, detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let deny = app.buttons["thread.approval.deny"]
    try require(deny, "The approval is missing.")
    deny.tap()
    try require(replies(containing: "You declined it.").firstMatch, "The answer never arrived.")
  }

  func testAnswersAQuestion() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Question", "[ask]", detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let submit = app.buttons["thread.question.submit"]
    try require(submit, "The question is missing.")
    XCTAssertFalse(submit.isEnabled)
    app.buttons.matching(identifier: "thread.question.option").element(boundBy: 0).tap()
    await fulfillment(
      of: [expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: submit)],
      timeout: 5)
    screenshotInBothAppearances("card question")
    submit.tap()
    try require(
      app.staticTexts["thread.exchange.answer"].firstMatch, "The answer is not in the chat.")
    XCTAssertEqual(app.staticTexts["thread.exchange.answer"].firstMatch.label, "Workspace")
    screenshotInBothAppearances("thread exchange")
  }

  func testAnswersASecret() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Secret", "[secret]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let field = app.secureTextFields["thread.secret.value"]
    try require(field, "The secret's card is missing.")
    screenshotInBothAppearances("card secret")
    field.tap()
    field.typeText("not-a-real-key")
    let submit = app.buttons["thread.secret.submit"]
    try requireInReach(submit, of: "The secret's Submit button")
    screenshotInBothAppearances("card secret keyboard")
    submit.tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 20), "The secret was not taken.")
    screenshot("card secret answered")
  }

  func testTheKeyboardsDoneAnswersASecret() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Secret by keyboard", "[secret]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let field = app.secureTextFields["thread.secret.value"]
    try require(field, "The secret's card is missing.")
    field.tap()
    field.typeText("not-a-real-key\n")
    XCTAssertTrue(field.waitForNonExistence(timeout: 20), "The secret was not taken.")
  }

  /// Ends the test unless the whole button shows in the cards, above the composer and the keyboard.
  private func requireInReach(_ button: XCUIElement, of name: String) throws {
    // A tap would scroll to it by itself, so where it is has to be looked at first.
    let composer = app.textViews["composer.text"]
    let cards = app.descendants(matching: .any)["thread.requests"].firstMatch
    let keyboard = app.keyboards.firstMatch
    try require(keyboard, "The keyboard is missing.")
    let end = Date.now.addingTimeInterval(5)
    while Date.now < end {
      if cards.frame.contains(button.frame), button.frame.maxY <= composer.frame.minY,
        composer.frame.maxY <= keyboard.frame.minY
      {
        return
      }
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(name) is out of reach while the keyboard is up.")
  }

  func testFinishesASignIn() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Sign in", "[signin]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(app.staticTexts["WDJB-MJHT"], "The code is missing.")
    screenshotInBothAppearances("card sign-in")
    app.buttons["thread.user-action.done"].tap()
    XCTAssertTrue(
      app.buttons["thread.user-action.done"].waitForNonExistence(timeout: 20), "It is still open.")
    screenshot("card sign-in answered")
  }

  func testRejectsAProposal() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Proposal", "[propose]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let reject = app.buttons["thread.proposal.reject"]
    try require(reject, "The proposal is missing.")
    screenshotInBothAppearances("card proposal")
    reject.tap()
    XCTAssertTrue(reject.waitForNonExistence(timeout: 20), "The proposal is still there.")
  }
}
