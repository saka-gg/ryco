import XCTest

/// Against a real Hub, with the scratch node enrolled there: `scripts/e2e-hub.ts` runs it.
@MainActor final class HubLiveTests: UITestCase {
  private struct Hub {
    let url: String, relyingParty: String, node: String
    let username: String, password: String, code: String

    init() throws {
      let environment = ProcessInfo.processInfo.environment
      func value(_ name: String) throws -> String {
        guard let value = environment["RYCO_E2E_HUB_\(name)"] else {
          throw XCTSkip("Run these tests with apps/ios/scripts/e2e-hub.ts.")
        }
        return value
      }
      url = try value("URL")
      relyingParty = try value("RELYING_PARTY")
      node = try value("NODE")
      username = try value("USERNAME")
      password = try value("PASSWORD")
      code = try value("CODE")
    }
  }

  func testSignsInVerifiesAMachineAndChats() async throws {
    let hub = try Hub()
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_HUB_URL"] = hub.url
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = hub.relyingParty
    app.launchEnvironment["RYCO_SCANNED_CODE_URL"] = node.approvalCodeURL.absoluteString
    launchFresh()
    try signIn(hub)
    try require(app.tabBars.firstMatch, "Signing in did not open the workspace.", within: 60)
    screenshotInBothAppearances("signed in chats")

    try showAccount()
    // The machine trusts the account, so its chats are there before anybody verified it.
    try chat(node, "chat over the relay")
    try await changeMachine(hub)
    // From here on it wants to know the phone, too.
    try await node.ask("require-approval")
    try await verifyWithACode(hub, node)
    try chat(node, "chat after verifying")
    try signOut()
  }

  func testComesBackAfterTheSystemFrozeIt() async throws {
    let hub = try Hub()
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_HUB_URL"] = hub.url
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = hub.relyingParty
    launchFresh()
    try signIn(hub)
    try require(app.tabBars.firstMatch, "Signing in did not open the workspace.", within: 60)
    try chat(node, "chat before leaving")
    try await leaveAndComeBack(node) { away in
      try chat(node, "chat after \(away)")
    }
  }

  func testComparesTheSafetyNumber() async throws {
    let hub = try Hub()
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_HUB_URL"] = hub.url
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = hub.relyingParty
    launchFresh()
    try cancelSignIn()
    try signIn(hub)
    try require(app.tabBars.firstMatch, "Signing in did not open the workspace.", within: 60)

    try openVerification(hub)
    app.buttons["verification.switch-path"].tap()
    let field = app.descendants(matching: .any)["verification.fingerprint"].firstMatch
    try require(field, "The other way does not ask for the fingerprint.")
    screenshotInBothAppearances("verification fingerprint")
    field.tap()
    // It says so once the fingerprint is complete, not while one is typed.
    let wrong = "SHA256:" + String(repeating: "A", count: 43)
    field.typeText(wrong)
    try require(app.staticTexts["verification.fingerprint-error"], "A wrong one says nothing.")
    screenshotInBothAppearances("verification wrong fingerprint")
    field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.9)).tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: wrong.count))
    field.typeText(try await node.ask("node-fingerprint"))
    let number = element("verification.number")
    try require(number, "The right fingerprint shows no safety number.")
    XCTAssertFalse(app.buttons["verification.confirm"].exists, "It can be confirmed unread.")
    screenshotInBothAppearances("verification safety number")
    element("verification.affirm").tap()
    let confirm = app.buttons["verification.confirm"]
    try require(confirm, "The comparison cannot be confirmed.")
    screenshotInBothAppearances("verification compared")
    // Pulling down is no answer. The first pull only makes the sheet smaller.
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    XCTAssertTrue(number.exists, "A pull closed the verification.")
    app.swipeUp()
    try waitUntil(confirm) { $0.isHittable }
    confirm.tap()
    XCTAssertTrue(number.waitForNonExistence(timeout: 30), "The verification stayed open.")
    screenshotInBothAppearances("security after comparing")

    let forget = app.buttons["security.forget-identity"]
    try require(forget, "The verified machine cannot be forgotten.", within: 30)
    forget.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Forgetting did not ask.")
    screenshotInBothAppearances("forget identity question")
    alert.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    XCTAssertTrue(forget.waitForNonExistence(timeout: 30), "The machine is still verified.")
    screenshotInBothAppearances("security after forgetting")
  }

  // MARK: Steps

  /// On the Hub's own page, with a password: a simulator has no passkeys to offer.
  private func signIn(_ hub: Hub) throws {
    let button = app.buttons["access.sign-in.browser"]
    try require(button, "The first run offers no sign-in.")
    screenshotInBothAppearances("first run with a Hub")
    button.tap()
    answerSystemQuestion(button: 1)
    let approve = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Continue as'"))
      .firstMatch
    let other = app.buttons["Other ways to sign in"]
    // The browser may still be signed in from an earlier run.
    try require(
      app.buttons.matching(
        NSPredicate(format: "label BEGINSWITH 'Continue as' OR label == 'Other ways to sign in'")
      ).firstMatch, "The Hub's page did not open.", within: 60)
    if approve.exists { app.buttons["Use another account"].tap() }
    try require(other, "The Hub's page asks for no sign-in.")
    screenshot("sign-in page")
    other.tap()
    try enterPassword(hub)
    // The Hub's page then goes to its own workspace instead of on with this sign-in. The
    // question is still there, two pages back.
    let back = app.buttons["BackButton"]
    for _ in 0..<3 where !approve.waitForExistence(timeout: 10) {
      declineToSavePassword()
      if back.exists { back.tap() }
    }
    try require(approve, "The page does not ask about this device.")
    screenshot("sign-in approval page")
    approve.tap()
  }

  private func enterPassword(_ hub: Hub) throws {
    let name = app.textFields["Username or verified email"]
    try require(name, "The page asks for no name.")
    // The keyboard covers the second field, so that one goes first.
    fill(app.secureTextFields["Password"], hub.password)
    fill(name, hub.username + "\n")
    if hub.code.isEmpty { return }
    let code = app.textFields.matching(NSPredicate(format: "label ENDSWITH 'code'")).firstMatch
    if !code.waitForExistence(timeout: 10) { declineToSavePassword() }
    try require(code, "The page asks for no code.")
    fill(code, hub.code + "\n")
  }

  /// The system asks once per simulator, over the page and out of the reach of queries: "Later" is
  /// the last of its three buttons. Nothing is there on the pages under it.
  private func declineToSavePassword() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.69)).tap()
  }

  /// A field on a web page can miss a tap while the page moves.
  private func fill(_ field: XCUIElement, _ text: String) {
    let hasFocus = NSPredicate(format: "hasKeyboardFocus == true")
    for _ in 0..<4 {
      field.tap()
      let focus = XCTNSPredicateExpectation(predicate: hasFocus, object: field)
      if XCTWaiter.wait(for: [focus], timeout: 3) == .completed { break }
    }
    field.typeText(text)
  }

  private func cancelSignIn() throws {
    let button = app.buttons["access.sign-in.browser"]
    try require(button, "The first run offers no sign-in.")
    button.tap()
    screenshotInBothAppearances("signing in")
    answerSystemQuestion(button: 0)
    try require(app.staticTexts["access.cancelled"], "A closed page says nothing.")
    screenshotInBothAppearances("sign-in cancelled")
  }

  /// Whether the app may use the Hub to sign in. In the system's language, so by position.
  private func answerSystemQuestion(button: Int) {
    let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    if alert.waitForExistence(timeout: 20) { alert.buttons.element(boundBy: button).tap() }
  }

  private func showAccount() throws {
    app.tabBars.buttons["Settings"].tap()
    try require(app.buttons["settings.account"], "Settings has no Hub account.")
    screenshotInBothAppearances("settings signed in")
    app.buttons["settings.account"].tap()
    try require(app.buttons["account.sign-out"], "The account cannot be signed out of.")
    screenshotInBothAppearances("account")
    app.navigationBars.buttons.firstMatch.tap()
  }

  private func changeMachine(_ hub: Hub) async throws {
    let row = try showMachines(hub)
    screenshotInBothAppearances("machines")
    row.tap()
    try require(app.staticTexts["machine.title"], "The machine's page did not open.")
    let use = app.buttons["machine.action.use"]
    if use.exists, use.isEnabled {
      use.tap()
      try await Task.sleep(for: .seconds(5))
    }
    screenshotInBothAppearances("machine")
    app.swipeUp()
    screenshotInBothAppearances("machine end")
    // Only an owner of the machine may; the account may be something less.
    if app.buttons["machine.icon"].isEnabled { try rename(hub) }
    closeSheet()
  }

  private func rename(_ hub: Hub) throws {
    app.buttons["machine.icon"].tap()
    let icon = app.buttons["machine.icon.laptop"]
    try require(icon, "The icons did not open.")
    icon.tap()
    XCTAssertTrue(icon.waitForNonExistence(timeout: 20), "The icon was not saved.")
    app.buttons["machine.name"].tap()
    let field = app.textFields["machine.name-field"]
    try require(field, "The rename sheet did not open.")
    field.typeText(" 2")
    screenshotInBothAppearances("machine rename")
    app.buttons["machine.save-name"].tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 20), "The name was not saved.")
    app.swipeDown()
    try require(app.staticTexts[hub.node + " 2"], "The new name does not show.")
    screenshotInBothAppearances("machine renamed")
  }

  /// The row of this run's machine; the Hub lists those of earlier ones, too.
  private func showMachines(_ hub: Hub) throws -> XCUIElement {
    openLink("connections")
    let row = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'hub.row.' AND label CONTAINS %@", hub.node)
    ).firstMatch
    try require(row, "The Hub's machine is not listed.", within: 30)
    return row
  }

  private func openVerification(_ hub: Hub) throws {
    try showMachines(hub).tap()
    try require(app.staticTexts["machine.title"], "The machine's page did not open.")
    let verify = app.buttons["machine.action.verify"]
    let use = app.buttons["machine.action.use"]
    if verify.waitForExistence(timeout: 15) {
      screenshotInBothAppearances("machine not verified")
      verify.tap()
    } else {
      if use.exists, use.isEnabled { use.tap() }
      let security = app.buttons["machine.security"]
      try waitUntil(security) { $0.isEnabled }
      security.tap()
    }
    let warning = app.buttons["security.unverified-hub"]
    try require(warning, "Verifying did not open the machine's security.", within: 60)
    screenshotInBothAppearances("security unverified")
    app.swipeUp()
    screenshotInBothAppearances("security unverified end")
    warning.tap()
    try require(app.staticTexts["verification.title"], "The verification did not open.")
    try require(app.buttons["verification.request"], "Approval cannot be asked for.", within: 30)
    screenshotInBothAppearances("verification")
  }

  private func verifyWithACode(_ hub: Hub, _ node: ScratchNode) async throws {
    try openVerification(hub)
    app.buttons["verification.request"].tap()
    let number = element("verification.number")
    try require(number, "Asking for approval shows no safety number.", within: 40)
    screenshotInBothAppearances("verification requested")
    // Never in the log: only whether they are the same.
    let digits = { (text: String) in text.filter(\.isNumber) }
    let isSame = digits(number.label) == digits(try await node.ask("safety-number"))
    XCTAssertTrue(isSame, "The phone and the machine show different safety numbers.")
    try await node.ask("approve-phone")
    try await Task.sleep(for: .seconds(3))
    screenshotInBothAppearances("verification approved")
    app.buttons["verification.scan"].tap()
    XCTAssertTrue(
      app.staticTexts["verification.title"].waitForNonExistence(timeout: 40),
      "The scanned code did not end the verification.")
    let channel = app.staticTexts["security.channel"]
    try require(channel, "The machine's security did not come back.")
    try await Task.sleep(for: .seconds(3))
    screenshotInBothAppearances("security verified")
    app.navigationBars.buttons.firstMatch.tap()
    screenshotInBothAppearances("machine verified")
    closeSheet()
  }

  private func chat(_ node: ScratchNode, _ name: String) throws {
    app.tabBars.buttons["Chats"].tap()
    let row = try showChatRow(node)
    row.tap()
    try require(replies(containing: node.reply).firstMatch, "The chat did not open.", within: 30)
    let question = "Over the relay \(UUID().uuidString.prefix(8))"
    let field = app.textViews["composer.text"]
    try require(field, "The chat has no composer.")
    field.tap()
    field.typeText(question)
    app.buttons["composer.send"].tap()
    let message = sent(containing: question).firstMatch
    try require(message, "The message is not in the chat.")
    // Under it: the replies before look the same.
    try waitUntil(replies(containing: node.replyEnd).firstMatch) { _ in
      replies(containing: node.replyEnd).allElementsBoundByIndex.contains {
        $0.frame.minY > message.frame.maxY
      }
    }
    screenshotInBothAppearances(name)
    app.navigationBars.buttons.firstMatch.tap()
  }

  private func signOut() throws {
    app.tabBars.buttons["Settings"].tap()
    app.buttons["settings.account"].tap()
    let signOut = app.buttons["account.sign-out"]
    try require(signOut, "The account cannot be signed out of.")
    signOut.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Signing out did not ask.")
    screenshotInBothAppearances("sign out question")
    alert.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    try require(
      app.buttons["access.sign-in.browser"], "Signing out did not lead back.", within: 30)
    screenshotInBothAppearances("signed out")
  }

  private func waitUntil(_ element: XCUIElement, _ isTrue: (XCUIElement) -> Bool) throws {
    let end = Date.now.addingTimeInterval(30)
    while Date.now < end {
      if element.exists, isTrue(element) { return }
      Thread.sleep(forTimeInterval: 0.5)
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) is not as expected.")
  }

  /// Its first page has the button that closes it.
  private func closeSheet() {
    let close = app.buttons["shell.close"].firstMatch
    if !close.waitForExistence(timeout: 2) { app.navigationBars.buttons.firstMatch.tap() }
    if close.waitForExistence(timeout: 5) { close.tap() }
  }

  private func element(_ id: String) -> XCUIElement {
    app.descendants(matching: .any)[id].firstMatch
  }
}
