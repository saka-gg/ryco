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
    // So does a link, which would close the sheet from outside.
    openLink("usage")
    try require(alert, "A link closed the form without asking.")
    screenshot("mcp link asks")
    alert.buttons["Keep editing"].tap()
    try reach(row)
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

  /// A form in a sheet of its page is as safe from a link as one the router opened.
  func testALinkAsksBeforeItClosesAForm() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/agents")
    try require(app.navigationBars["Agents"], "The page did not open.")
    try reach(control("mcp.add"))
    control("mcp.add").tap()
    let form = app.navigationBars["Add server"]
    try require(form, "The form did not open.")
    try type("files", into: "name")
    openLink("usage")
    try require(app.alerts.firstMatch, "A link closed the form without asking.")
    app.alerts.firstMatch.buttons["Discard"].tap()
    try requireGone(form, "The form stayed.")
    try waitUntil(app.tabBars.buttons["Usage"], "is not where the link led") { $0.isSelected }

    // With nothing in it there is nothing to ask.
    openLink("settings/machines/\(node.environmentID)/agents")
    try reach(control("mcp.add"))
    control("mcp.add").tap()
    try require(form, "The form did not open again.")
    openLink("usage")
    try requireGone(form, "The empty form stayed over what the link opened.")
    XCTAssertFalse(app.alerts.firstMatch.exists, "An empty form asks.")
    try waitUntil(app.tabBars.buttons["Usage"], "is not where the link led") { $0.isSelected }
  }

  /// An agent of the scratch node's own that wants a sign-in, and the registry it could come from.
  func testAddsAnACPAgentAndSignsItIn() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/providers")
    try require(app.navigationBars["Providers"], "The page did not open.")
    try reach(control("add.registry-agent"))
    control("add.registry-agent").tap()
    try require(app.navigationBars["ACP Registry"], "The registry did not open.")
    // The registry is on the internet; without it the page says so.
    let answer = app.descendants(matching: .any).matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.agent.' OR identifier == 'settings.error'")
    ).firstMatch
    try require(answer, "The registry neither answered nor failed.", within: 40)
    screenshotInBothAppearances("acp registry")
    let first = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.agent.' AND enabled == true")
    ).firstMatch
    if first.exists {
      first.tap()
      try require(app.alerts.firstMatch, "An agent would be installed without a question.")
      screenshot("acp install asks")
      app.alerts.firstMatch.buttons["Cancel"].tap()
    }
    app.buttons["shell.close"].firstMatch.tap()
    try requireGone(app.navigationBars["ACP Registry"], "The registry stayed open.")

    let name = "Demo \(UUID().uuidString.prefix(6))"
    try reach(control("add.acpRegistry"))
    control("add.acpRegistry").tap()
    try require(app.textFields["settings.prompt.name"], "Nothing asks for the command.")
    app.textFields["settings.prompt.name"].tap()
    app.textFields["settings.prompt.name"].typeText(name)
    app.textFields["settings.prompt.command"].tap()
    app.textFields["settings.prompt.command"].typeText("~/demo-agent")
    app.buttons["settings.prompt.confirm"].tap()

    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    try reach(row)
    // Clear of the bar, which lies over the top of the list.
    app.swipeDown()
    row.tap()
    try require(app.navigationBars[name], "The provider did not open.")
    try reach(control("check-sign-in"))
    control("check-sign-in").tap()
    let browser = control("sign-in.browser")
    try require(browser, "The ways to sign in are not listed.", within: 40)
    try reach(browser)
    XCTAssertTrue(anything(contains: "DEMO_API_KEY").exists, "Nothing names the variable.")
    screenshotInBothAppearances("acp sign in")
    browser.tap()
    try require(anything(contains: "Signed in. Start a chat"), "Nothing says it worked.", within: 40)
    screenshotInBothAppearances("acp signed in")

    try reach(control("remove"))
    control("remove").tap()
    app.alerts.firstMatch.buttons["Remove"].tap()
    try requireGone(app.navigationBars[name], "The provider's page stayed.")
  }

  func testSetsAndRemovesAUsagePrice() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/work")
    try reach(control("usage-prices"))
    control("usage-prices").tap()
    try require(app.navigationBars["Usage prices"], "The prices did not open.")
    try reach(control("add"))
    control("add").tap()
    try require(app.navigationBars["Add a model"], "The form did not open.")
    let model = "demo-\(UUID().uuidString.prefix(6).lowercased())"
    try type(model, into: "model")
    app.buttons["settings.action"].tap()
    let refusal = app.descendants(matching: .any)["settings.refusal"].firstMatch
    try require(refusal, "Nothing says what is missing.")
    screenshotInBothAppearances("price refused")
    try type("3.5", into: "inputUsdPerMillion")
    try type("15", into: "outputUsdPerMillion")
    screenshotInBothAppearances("price form")
    app.buttons["settings.action"].tap()

    let price = control("price.\(model)")
    try reach(price)
    XCTAssertTrue(price.label.contains("$3.5"), price.label)
    screenshotInBothAppearances("prices")
    price.tap()
    try reach(control("remove"))
    control("remove").tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before the price was removed.")
    alert.buttons["Remove"].tap()
    try requireGone(price, "The price is still listed.")
  }

  func testFindsAConversationToImport() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)")
    let open = app.buttons["machine.import"].firstMatch
    try reach(open)
    open.tap()
    try require(app.navigationBars["Import conversations"], "The page did not open.")
    try reach(control("source"))
    screenshotInBothAppearances("import")
    control("source").tap()
    app.buttons["Claude Code"].firstMatch.tap()
    try await eventually("The store is not chosen.") { self.control("find").isEnabled }
    try reach(control("project"))
    control("project").tap()
    app.buttons["Demo project"].firstMatch.tap()
    try reach(control("find"))
    control("find").tap()
    let found = app.buttons.matching(
      NSPredicate(
        format: "identifier BEGINSWITH 'settings.conversation.' AND label CONTAINS 'vegetable garden'")
    ).firstMatch
    try reach(found)
    found.tap()
    try await eventually("The conversation is not chosen.") { found.isSelected }
    screenshotInBothAppearances("import chosen")
    // The scratch node has no Claude Code to go on with it.
    XCTAssertFalse(app.buttons["settings.action"].isEnabled, "It would import without an agent.")
  }

  /// The longest words of the new pages.
  func testFitsGermanAndTheLargestText() async throws {
    let node = try ScratchNode()
    try await launch(node, language: "de")
    try photograph(node, "german")
    useLargestText()
    try photograph(node, "german largest")
  }

  private func photograph(_ node: ScratchNode, _ kind: String) throws {
    for page in ["usage-prices", "import", "providers", "agents"] {
      openLink("settings/machines/\(node.environmentID)/\(page)")
      try require(
        app.scrollViews["settings.page.machine-\(page)"], "\(page) did not open.", within: 30)
      screenshotInBothAppearances("\(kind) \(page)")
      guard page == "usage-prices" else { continue }
      try reach(control("add"))
      control("add").tap()
      try require(app.scrollViews["settings.page.machine-usage-price"], "The form did not open.")
      screenshotInBothAppearances("\(kind) price form")
      app.buttons["shell.close"].firstMatch.tap()
      try requireGone(app.scrollViews["settings.page.machine-usage-price"], "The form stayed.")
    }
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
