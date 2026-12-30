import XCTest

/// The forms and longer lists of a machine's settings, against a real node.
@MainActor final class SettingsMoreTests: SettingsTestCase {
  /// The scratch node's agent keeps its servers in a file of the node's own home.
  func testAddsChangesAndRemovesAnMCPServer() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/agents")
    try require(app.navigationBars["Agents"], "The page did not open.")
    try reach(control("mcp.add"))
    screenshotInBothAppearances("mcp servers")
    control("mcp.add").tap()
    try require(app.navigationBars["Add server"], "The form did not open.")
    screenshotInBothAppearances("mcp new")

    let name = "files-\(UUID().uuidString.prefix(6).lowercased())"
    let secret = "s3cret-\(UUID().uuidString)"
    try type(name, into: "name")
    // Without a command the form says so and keeps everything.
    app.buttons["settings.action"].tap()
    let refusal = app.descendants(matching: .any)["settings.refusal"].firstMatch
    try require(refusal, "Nothing says what is missing.")
    screenshotInBothAppearances("mcp refused")
    try type("npx", into: "command")

    try reach(control("add-secret.env"))
    control("add-secret.env").tap()
    try require(app.textFields["settings.prompt.name"], "Nothing asks for the secret.")
    app.textFields["settings.prompt.name"].tap()
    app.textFields["settings.prompt.name"].typeText("API_TOKEN")
    app.secureTextFields["settings.prompt.value"].tap()
    app.secureTextFields["settings.prompt.value"].typeText(secret)
    screenshotInBothAppearances("mcp secret")
    app.buttons["settings.prompt.confirm"].tap()
    let row = control("secret.env.API_TOKEN")
    try reach(row)
    XCTAssertTrue(row.label.contains("New value"), row.label)
    XCTAssertFalse(anything(contains: secret).exists, "The form shows the secret.")
    screenshotInBothAppearances("mcp form with a secret")

    // Leaving asks, and staying loses nothing.
    app.buttons["shell.close"].firstMatch.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "The form closed without asking.")
    screenshot("mcp leaving asks")
    alert.buttons["Keep editing"].tap()
    app.buttons["settings.action"].tap()

    let saved = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.mcp.server.' AND label CONTAINS %@", name)
    ).firstMatch
    try reach(saved)
    screenshotInBothAppearances("mcp saved")

    saved.tap()
    try require(app.navigationBars["Edit server"], "The server did not open.")
    try reach(row)
    XCTAssertTrue(row.label.contains("Set"), row.label)
    XCTAssertFalse(anything(contains: secret).exists, "The stored secret came back.")
    row.tap()
    let value = app.secureTextFields["settings.prompt.value"]
    try require(value, "The secret did not open.")
    XCTAssertEqual(text(of: value), "", "The stored secret came back.")
    screenshotInBothAppearances("mcp stored secret")
    app.buttons["settings.prompt.remove"].tap()
    try await eventually("The secret is not marked.") { row.label.contains("Clears on save") }
    app.buttons["settings.action"].tap()
    try requireGone(app.navigationBars["Edit server"], "The change was not saved.")

    try reach(saved)
    saved.tap()
    try reach(control("remove"))
    XCTAssertFalse(row.exists, "The cleared secret is still stored.")
    screenshotInBothAppearances("mcp end")
    control("remove").tap()
    try require(alert, "Nothing asked before the server was removed.")
    screenshot("mcp remove asks")
    alert.buttons["Cancel"].tap()
    control("remove").tap()
    try require(alert, "The second tap did not ask.")
    alert.buttons["Remove"].tap()
    try requireGone(app.navigationBars["Edit server"], "The form of the removed server stayed.")
    try await eventually("The server is still listed.") { !saved.exists }
  }

  // MARK: Helpers

  private func launch(_ node: ScratchNode, language: String = "en") async throws {
    launchFresh(pairingLink: try await node.pairingLink(), language: language)
    try require(app.tabBars.buttons.element(boundBy: 3), "The workspace never appeared.", within: 30)
  }

  /// Into a row of a form.
  private func type(_ text: String, into row: String) throws {
    let id = "settings.\(row)"
    let field = app.textFields[id].exists ? app.textFields[id] : app.textViews[id]
    try reach(field)
    // Half under the bar it can be hit, but not written into.
    if field.frame.minY < 220 {
      let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.4))
      middle.press(
        forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: 160)))
    }
    field.tap()
    field.typeText(text)
  }

  private func anything(contains text: String) -> XCUIElement {
    app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)
    ).firstMatch
  }
}
