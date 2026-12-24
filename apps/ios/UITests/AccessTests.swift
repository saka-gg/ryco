import XCTest

/// How a person gets in, and the machines this phone knows.
@MainActor final class AccessTests: UITestCase {
  func testPairsWithAPastedLink() async throws {
    let node = try ScratchNode()
    launchFresh()
    // This build has no Hub: it says so and leads to a machine of one's own.
    try require(app.staticTexts["access.title"], "The first run never appeared.")
    try require(app.buttons["access.add-machine"], "The first run has no way in.")
    screenshotInBothAppearances("first run")

    let field = try addMachine()
    screenshotInBothAppearances("pairing form")
    app.buttons["pairing.method.lan"].tap()
    try require(app.textFields["pairing.host-field"], "The LAN fields are missing.")
    screenshot("pairing form lan")
    app.buttons["pairing.method.url"].tap()

    // Nothing answers there.
    let wrong = "http://127.0.0.1:1/pair#token=ABC"
    field.tap()
    field.typeText(wrong + "\n")
    try require(app.staticTexts["pairing.error"], "The failed pairing said nothing.")
    screenshotInBothAppearances("pairing failed")

    // At the end of the text: a tap puts the caret where it lands.
    field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: wrong.count))
    let link = try await node.pairingLink()
    field.typeText(link + "\n")
    try require(chatRow(node), "Pairing did not open the workspace.", within: 30)
  }

  func testAnOpenedLinkAsksFirst() async throws {
    let node = try ScratchNode()
    let link = try await node.pairingLink()
    launchFresh()
    try require(app.buttons["access.add-machine"], "The first run never appeared.")

    openPairing(link)
    let host = app.staticTexts["pairing.host"]
    try require(host, "The link did not ask.")
    XCTAssertEqual(host.label, try XCTUnwrap(URL(string: link)?.authority))
    screenshotInBothAppearances("opened link")

    app.buttons["pairing.cancel"].tap()
    try require(app.textFields["pairing.link"], "Cancel did not go back to the form.")
    XCTAssertFalse(host.exists)

    openPairing(link)
    try require(app.buttons["pairing.confirm"], "The link did not ask again.")
    app.buttons["pairing.confirm"].tap()
    try require(chatRow(node), "Confirming did not open the workspace.", within: 30)

    // Used up now, and for a machine this phone has.
    openPairing(link)
    try require(app.buttons["pairing.confirm"], "The used link did not ask.")
    screenshot("opened link for a saved machine")
    app.buttons["pairing.confirm"].tap()
    try require(app.staticTexts["pairing.error"], "The used link said nothing.")
    screenshotInBothAppearances("opened link failed")
    app.buttons["pairing.cancel"].tap()
    app.navigationBars.buttons.firstMatch.tap()
    try require(chatRow(node), "The saved machine did not survive the failed pairing.")
  }

  /// A simulator has no camera: from what it would decode onwards this is the real path.
  func testAScannedCodeAsksFirst() async throws {
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_SCANNED_CODE"] = try await node.pairingLink()
    launchFresh()
    _ = try addMachine()
    app.buttons["pairing.scan"].tap()
    try require(app.staticTexts["pairing.question"], "The scanned code did not ask.")
    XCTAssertTrue(app.staticTexts["pairing.detail"].label.contains("scanned code"))
    screenshot("scanned code")
    app.buttons["pairing.confirm"].tap()
    try require(chatRow(node), "Confirming did not open the workspace.", within: 30)
  }

  func testASavedAddressChangesOnlyWhenConfirmed() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(node), "The chats list never showed the chat.", within: 30)

    // The same machine under another name.
    let link = try await node.pairingLink().replacingOccurrences(of: "127.0.0.1", with: "localhost")
    openPairing(link)
    try require(app.buttons["pairing.confirm"], "The link did not ask.")
    app.buttons["pairing.confirm"].tap()
    let previous = app.staticTexts["pairing.previous-address"]
    try require(previous, "The address changed without a question.")
    XCTAssertTrue(previous.label.contains("127.0.0.1"))
    XCTAssertTrue(app.staticTexts["pairing.address"].label.contains("localhost"))
    screenshotInBothAppearances("address change")
    app.buttons["pairing.cancel"].tap()
    try require(app.textFields["pairing.link"], "Cancel did not go back to the form.")
    openLink("connections?environmentId=\(node.environmentID)")
    try require(text(containing: "127.0.0.1"), "The address changed although it was cancelled.")

    openPairing(link)
    try require(app.buttons["pairing.confirm"], "The link did not ask again.")
    app.buttons["pairing.confirm"].tap()
    try require(previous, "The address changed without a question.")
    app.buttons["pairing.confirm"].tap()
    XCTAssertTrue(previous.waitForNonExistence(timeout: 20))
    openLink("connections?environmentId=\(node.environmentID)")
    try require(text(containing: "localhost"), "The confirmed address was not saved.")
  }

  func testMachinesListPageRenameAndRemove() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(node), "The chats list never showed the chat.", within: 30)

    openLink("connections")
    let row = app.buttons["machines.row.\(node.environmentID)"]
    try require(row, "Machines does not list the machine.")
    try require(connected, "The machine never connected.")
    screenshotInBothAppearances("machines")

    row.tap()
    try require(app.staticTexts["machine.title"], "The machine's page did not open.")
    screenshotInBothAppearances("machine")
    app.swipeUp()
    screenshotInBothAppearances("machine end")

    app.buttons["machine.name"].tap()
    let field = app.textFields["machine.name-field"]
    try require(field, "The rename sheet did not open.")
    field.press(forDuration: 1)
    if app.menuItems["Select All"].waitForExistence(timeout: 2) {
      app.menuItems["Select All"].tap()
    }
    field.typeText("Workbench")
    screenshotInBothAppearances("rename")
    app.buttons["machine.save-name"].tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    app.swipeDown()
    try require(text(containing: "Workbench"), "The new name does not show.")

    app.buttons["machine.action.access"].tap()
    try require(app.buttons["machine-access.add-device"], "Access did not open.")
    screenshotInBothAppearances("machine access")
    app.buttons["machine-access.add-device"].tap()
    // The scratch node listens on this Mac only, so there is nothing to offer another device.
    try require(text(containing: "advertises no address"), "The sheet does not say why.")
    screenshotInBothAppearances("add device unreachable")
    let done = app.buttons["shell.done"]
    XCTAssertFalse(try showsBlue(done), "Done has the system's color.")
    done.tap()
    try require(app.buttons["machine-access.add-device"], "Done did not close the sheet.")
    XCTAssertFalse(app.buttons["Revoke"].exists, "A code nobody can use was made.")
    app.navigationBars.buttons.firstMatch.tap()

    try require(app.staticTexts["machine.title"], "Back did not lead to the page.")
    app.swipeUp()
    app.buttons["machine.forget"].tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Forgetting did not ask.")
    screenshotInBothAppearances("forget")
    XCTAssertFalse(try showsBlue(alert.buttons["Cancel"]), "The alert has the accent.")
    XCUIDevice.shared.appearance = .dark
    try await Task.sleep(for: .seconds(1))
    XCTAssertTrue(
      try showsWhite(alert.buttons["Cancel"]), "The open alert did not follow the appearance.")
    XCUIDevice.shared.appearance = .light
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(app.buttons["machine.forget"].waitForExistence(timeout: 5))
    app.buttons["machine.forget"].tap()
    try require(alert, "Forgetting did not ask again.")
    alert.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    try require(app.buttons["access.add-machine"], "The last machine's end did not lock the app.")
  }

  func testSwitchesAMachineOffAndOn() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(node), "The chats list never showed the chat.", within: 30)
    // Settings leads to the same page.
    app.tabBars.buttons["Settings"].tap()
    try require(app.buttons["settings.machines"], "Settings has no row for machines.")
    screenshotInBothAppearances("settings with machines")
    app.buttons["settings.machines"].tap()
    let row = app.buttons["machines.row.\(node.environmentID)"]
    try require(row, "Settings does not list the machine.")
    try require(connected, "The machine never connected.")
    row.tap()
    let toggle = app.switches["machine.switch"]
    try require(toggle, "The page has no switch.")
    toggle.switches.firstMatch.exists ? toggle.switches.firstMatch.tap() : toggle.tap()
    let isOff = NSPredicate(format: "value == '0'")
    await fulfillment(of: [expectation(for: isOff, evaluatedWith: toggle)], timeout: 10)
    screenshotInBothAppearances("machine switched off")
    toggle.switches.firstMatch.exists ? toggle.switches.firstMatch.tap() : toggle.tap()
    let status = app.staticTexts["machine.status"]
    let isConnected = NSPredicate(format: "label BEGINSWITH 'Connected'")
    await fulfillment(of: [expectation(for: isConnected, evaluatedWith: status)], timeout: 30)
  }

  private var connected: XCUIElement {
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'Connected'")).firstMatch
  }

  private func text(containing text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func openPairing(_ link: String) {
    let value = link.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    openLink("pair?pairingUrl=\(value)")
  }
}

extension URL {
  fileprivate var authority: String? {
    host().map { host in port.map { "\(host):\($0)" } ?? host }
  }
}
