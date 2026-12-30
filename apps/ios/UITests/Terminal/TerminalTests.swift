import XCTest

/// Shells of a real node, typed into from the app.
@MainActor final class TerminalTests: UITestCase {
  private var output: XCUIElement { app.descendants(matching: .any)["terminal.output"].firstMatch }

  private func key(_ kind: String) -> XCUIElement { app.buttons["terminal.key.\(kind)"] }

  private func isShown(_ text: String) -> Bool {
    (output.value as? String)?.contains(text) ?? false
  }

  private func waitForOutput(
    _ text: String, _ message: String? = nil, within limit: TimeInterval = 30
  ) throws {
    try waitUntil(output, message ?? "never showed \"\(text)\"", within: limit) {
      ($0.value as? String)?.contains(text) ?? false
    }
  }

  private func openTerminal(_ node: ScratchNode, _ chat: String) {
    openLink("threads/\(node.environmentID)/\(chat)/terminal")
  }

  /// A chat of its own, with a shell that is ready.
  @discardableResult private func startShell(_ node: ScratchNode, _ title: String) async throws
    -> String
  {
    let chat = try await node.startChat(title, "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let pill = app.buttons["thread.title"].firstMatch
    try require(pill, "The title is missing.")
    pill.tap()
    let button = app.buttons["thread.terminal"]
    try require(button, "The chat's details do not lead to its terminal.")
    button.tap()
    let start = app.buttons["Start terminal"]
    try require(start, "There is no button that starts a terminal.", within: 30)
    screenshotInBothAppearances("terminal none")
    start.tap()
    try waitUntil(key("interrupt"), "cannot be used", within: 30) { $0.exists && $0.isEnabled }
    // The same prompt on every Mac, and none of its names in the pictures.
    try type("PS1='$ '; RPROMPT=; clear\n")
    try waitUntil(output, "never got its new prompt") {
      ($0.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == "$"
    }
    return chat
  }

  private func type(_ text: String) throws {
    if !app.keyboards.firstMatch.exists { output.tap() }
    try require(app.keyboards.firstMatch, "The keyboard did not open.")
    app.typeText(text)
  }

  /// The system draws its button anew when the clipboard changes, and that one takes the touch.
  private func tapPaste() throws {
    settle(1)
    let button = app.buttons["terminal.paste"].firstMatch
    try waitUntil(button, "cannot be used") { $0.exists && $0.isEnabled }
    button.tap()
  }

  func testTypesAndReadsAndStops() async throws {
    let node = try ScratchNode()
    try await startShell(node, "A shell")
    try type("echo $((6 * 7)) apples\n")
    try waitForOutput("42 apples")
    screenshotInBothAppearances("terminal keyboard")

    // What runs is named in the list, and one touch stops it, also without the keyboard.
    try type("sleep 600\n")
    app.buttons["terminal.keyboard"].tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10), "It stays open.")
    app.buttons["terminal.list"].tap()
    let working = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'terminal.row.' AND label CONTAINS 'running'"))
    try require(working.firstMatch, "The list does not say that something runs.")
    screenshotInBothAppearances("terminal list")
    working.firstMatch.tap()
    key("interrupt").tap()
    try waitForOutput("^C")
    try type("echo $((6 * 8)) pears\n")
    try waitForOutput("48 pears", "is still busy")

    // Control is held for the next letter.
    try type("echo gone")
    key("control").tap()
    XCTAssertTrue(key("control").isSelected)
    app.typeText("u")
    XCTAssertFalse(key("control").isSelected)
    app.typeText("echo $((6 * 9)) plums\n")
    try waitForOutput("54 plums")
    XCTAssertFalse(isShown("gone"), "Control and U did not empty the line.")
  }

  func testScrollsBackAndReopensWhereItWas() async throws {
    let node = try ScratchNode()
    let chat = try await startShell(node, "A long output")
    try type("i=0; while [ $i -lt 5000 ]; do i=$((i+1)); echo \"row $i of many\"; done\n")
    try waitForOutput("row 5000 of many", within: 60)
    app.buttons["terminal.keyboard"].tap()

    output.swipeDown(velocity: .fast)
    let toEnd = app.buttons["terminal.to-end"]
    try require(toEnd, "Scrolling up offers no way back to the end.")
    XCTAssertFalse(isShown("row 5000 of many"))
    screenshot("terminal scrolled up")
    // More output does not move what is read.
    let read = output.value as? String
    try await Task.sleep(for: .seconds(1))
    XCTAssertEqual(output.value as? String, read)
    toEnd.tap()
    try waitForOutput("row 5000 of many")
    XCTAssertTrue(toEnd.waitForNonExistence(timeout: 5))

    // From nothing, with everything that was printed.
    app.terminate()
    openTerminal(node, chat)
    try waitForOutput("row 5000 of many", within: 40)
    output.swipeDown(velocity: .fast)
    try require(toEnd, "The history is missing.")
  }

  func testAProgramWithItsOwnScreen() async throws {
    let node = try ScratchNode()
    try await startShell(node, "A program")
    try type("seq 1 500 | less\n")
    try waitForOutput("17")
    app.buttons["terminal.keyboard"].tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
    output.swipeUp()
    try waitUntil(output, "did not scroll the program") {
      !(($0.value as? String)?.hasPrefix("1\n") ?? true)
    }
    screenshot("terminal program")
    try type("q")
    try waitForOutput("less", "did not come back from the program")
  }

  func testAsksBeforeItPastesSeveralLines() async throws {
    let node = try ScratchNode()
    try await startShell(node, "Pasting")
    UIPasteboard.general.string = "echo first$((1 + 1))\necho second$((1 + 1))\n"
    try tapPaste()
    let question = app.alerts.firstMatch
    try require(question, "Several lines were pasted without a question.")
    XCTAssertTrue(question.staticTexts.element(boundBy: 0).label.contains("2 lines"))
    screenshotInBothAppearances("terminal paste")
    question.buttons["Cancel"].tap()
    XCTAssertFalse(isShown("echo first"))
    try tapPaste()
    try require(question, "It did not ask again.")
    question.buttons["Paste"].tap()
    try waitForOutput("second")
    // One line at once.
    app.typeText("\n")
    try waitForOutput("second2")
    UIPasteboard.general.string = "echo third$((1 + 1))"
    try tapPaste()
    try waitForOutput("echo third")
    XCTAssertFalse(question.exists)
  }

  func testCopiesAWord() async throws {
    let node = try ScratchNode()
    try await startShell(node, "Copying")
    try type("clear; echo wonderful\n")
    try waitForOutput("wonderful")
    output.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 30, dy: 12))
      .press(forDuration: 0.8)
    let copy = app.menuItems["Copy"].firstMatch
    try require(copy, "Nothing offers to copy.")
    screenshotInBothAppearances("terminal selection")
    copy.tap()
    // Pasted back it is on screen twice.
    try type("echo again ")
    try tapPaste()
    try waitForOutput("again wonderful")
  }

  func testHandsATerminalOver() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Sign in here", "[signin]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let show = app.buttons["thread.user-action.show"]
    try require(show, "The card does not lead to the terminal.")
    screenshotInBothAppearances("terminal hand-off in chat")
    show.tap()
    try waitForOutput("WDJB-MJHT")
    screenshotInBothAppearances("terminal hand-off")
    try type("typed answer")
    try waitForOutput("typed answer")
    let done = app.buttons["terminal.hand-off.done"]
    try require(done, "Done is not in reach while something is typed.")
    screenshotInBothAppearances("terminal hand-off keyboard")
    app.typeText("\n")
    XCTAssertTrue(done.waitForNonExistence(timeout: 30), "It is still handed over.")
  }

  /// A password is asked for: the keyboard keeps nothing, and pictures of the app show nothing.
  func testHidesAPassword() async throws {
    let node = try ScratchNode()
    try await startShell(node, "A password")
    try type("printf 'Password: '; stty -echo; read -r secret; stty echo; echo; echo ${#secret}\n")
    try waitForOutput("Password:")
    app.typeText("not-a-real-one")
    try await Task.sleep(for: .seconds(1))
    XCTAssertFalse(isShown("not-a-real-one"))
    screenshot("terminal password")
    // Up from the lower edge, and wait: the system's overview of the apps.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999)).press(
      forDuration: 0.05,
      thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
      withVelocity: .default, thenHoldForDuration: 1)
    try await Task.sleep(for: .seconds(1))
    let overview = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    overview.name = "terminal overview"
    overview.lifetime = .keepAlways
    add(overview)
    // Back by its picture, as a person does. After `activate()` the keyboard's own keys work, but
    // what XCTest types goes nowhere.
    let card = springboard.descendants(matching: .any).matching(
      NSPredicate(format: "identifier BEGINSWITH 'card:dev.ryco.app.native'")
    ).firstMatch
    try require(card, "The overview does not show the app.")
    // Its left edge: another app's card may lie in the middle, and this one half outside.
    card.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap()
    try waitForOutput("Password:")
    try await Task.sleep(for: .seconds(2))
    try waitUntil(app.keyboards.firstMatch, "did not come back") { $0.exists }
    app.typeText("\n")
    try waitForOutput("14")
    XCTAssertFalse(isShown("not-a-real-one"))
  }

  func testStaysReadableWhileTheMachineIsAway() async throws {
    let node = try ScratchNode()
    try await startShell(node, "Away")
    try type("echo $((6 * 7)) still here\n")
    try waitForOutput("42 still here")
    try await node.setOnline(false)
    do {
      let notice = app.descendants(matching: .any)["terminal.notice"].firstMatch
      try require(notice, "Nothing says that the machine is away.", within: 60)
      XCTAssertFalse(key("interrupt").isEnabled)
      XCTAssertTrue(isShown("42 still here"), "What was there is gone.")
      try waitUntil(app.keyboards.firstMatch, "stays for nothing") { !$0.exists }
      screenshotInBothAppearances("terminal offline")
    } catch {
      try await node.setOnline(true)
      throw error
    }
    try await node.setOnline(true)
    try waitUntil(key("interrupt"), "cannot be used again", within: 90) { $0.isEnabled }
    try waitUntil(app.keyboards.firstMatch, "did not come back") { $0.exists }
    app.typeText("echo $((6 * 7)) back again\n")
    try waitForOutput("42 back again")
  }

  func testOpensAnotherAndClosesIt() async throws {
    let node = try ScratchNode()
    try await startShell(node, "Two shells")
    try type("echo $((6 * 7)) in the first\n")
    try waitForOutput("42 in the first")
    let list = app.buttons["terminal.list"]
    list.tap()
    app.buttons["terminal.new"].tap()
    try waitUntil(output, "still shows the first terminal", within: 30) {
      !(($0.value as? String)?.contains("in the first") ?? false)
    }
    try waitUntil(key("interrupt"), "cannot be used", within: 30) { $0.exists && $0.isEnabled }
    try type("exit\n")
    let notice = app.descendants(matching: .any)["terminal.notice"].firstMatch
    try require(notice, "Nothing says that the shell ended.")
    screenshotInBothAppearances("terminal ended")
    list.tap()
    let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'terminal.row.'"))
    try waitUntil(rows.element(boundBy: 1), "is missing") { $0.exists }
    XCTAssertEqual(rows.count, 2)
    let ended = rows.matching(NSPredicate(format: "label CONTAINS 'Ended'")).firstMatch
    try require(ended, "The list does not say which one ended.")
    ended.swipeLeft()
    // Not the sheet's own.
    app.collectionViews.buttons["Close"].firstMatch.tap()
    if app.alerts.firstMatch.waitForExistence(timeout: 2) { app.alerts.buttons["Close"].tap() }
    XCTAssertTrue(ended.waitForNonExistence(timeout: 20), "It is still in the list.")
    rows.firstMatch.tap()
    try waitForOutput("42 in the first", "does not show the first terminal")
  }

  func testInGermanAndWithTheLargestText() async throws {
    let node = try ScratchNode()
    let chat = try await startShell(node, "Large text")
    try type("seq 1 300; sleep 600\n")
    try waitForOutput("300")
    app.terminate()
    app.launchArguments = [
      "-AppleLanguages", "(de)", "-AppleLocale", "de_DE", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try require(app.tabBars.firstMatch, "The app did not start again.", within: 30)
    openTerminal(node, chat)
    try waitForOutput("300", within: 40)
    try waitUntil(key("interrupt"), "cannot be used", within: 30) { $0.isEnabled }
    XCTAssertGreaterThanOrEqual(key("interrupt").frame.height, 43)
    XCTAssertGreaterThanOrEqual(key("interrupt").frame.width, 43)
    screenshotInBothAppearances("terminal largest text")
    app.buttons["terminal.list"].tap()
    try require(app.buttons["terminal.new"], "The list did not open.")
    screenshotInBothAppearances("terminal largest list")
    app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'terminal.row.'")).firstMatch
      .tap()
    app.buttons["terminal.menu"].tap()
    try require(app.buttons["Neues Terminal"], "The menu is not in German.")
    screenshot("terminal largest menu")
  }
}
