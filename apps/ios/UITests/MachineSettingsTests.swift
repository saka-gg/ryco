import XCTest

/// A machine's own settings: its pages against a real node, and what one cannot be made to show.
@MainActor final class MachineSettingsTests: SettingsTestCase {
  func testChangesAProviderAndNeverShowsItsSecret() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)")
    let providers = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Providers'"))
      .firstMatch
    try reach(providers)
    screenshotInBothAppearances("machine page")
    providers.tap()
    try require(app.navigationBars["Providers"], "The providers did not open.")
    screenshotInBothAppearances("providers")

    // Another account of a provider, which every other test does without.
    try reach(control("add.cursor"))
    control("add.cursor").tap()
    let name = app.textFields["settings.prompt.name"]
    try require(name, "Nothing asks what the account is called.")
    screenshotInBothAppearances("provider add")
    let account = "Second \(UUID().uuidString.prefix(4))"
    name.tap()
    name.typeText(account)
    app.buttons["settings.prompt.confirm"].tap()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", account)).firstMatch
    try reach(row)
    screenshot("providers with a second account")
    row.tap()
    try require(app.navigationBars[account], "The account's page did not open.")
    screenshotInBothAppearances("provider")

    let secret = "s3cret-\(UUID().uuidString)"
    try reach(control("add-variable"))
    screenshotInBothAppearances("provider middle")
    control("add-variable").tap()
    let variable = app.textFields["settings.prompt.name"]
    try require(variable, "Nothing asks for the variable.")
    screenshotInBothAppearances("provider variable")
    variable.tap()
    variable.typeText("DEMO_TOKEN")
    app.secureTextFields["settings.prompt.value"].tap()
    app.secureTextFields["settings.prompt.value"].typeText(secret)
    app.buttons["settings.prompt.confirm"].tap()
    let saved = control("env.DEMO_TOKEN")
    try reach(saved)
    XCTAssertFalse(anything(contains: secret).exists, "The page shows the secret.")
    screenshotInBothAppearances("provider with a variable")
    saved.tap()
    let value = app.secureTextFields["settings.prompt.value"]
    try require(value, "The variable did not open.")
    XCTAssertEqual(text(of: value), "", "The stored secret came back.")
    screenshotInBothAppearances("provider saved variable")
    app.buttons["settings.prompt.remove"].tap()
    try await eventually("The variable was not removed.") { !saved.exists }

    let remove = control("remove")
    try reach(remove)
    screenshotInBothAppearances("provider end")
    remove.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before the account was removed.")
    screenshot("provider remove asks")
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(remove.exists, "The account went without a yes.")
    remove.tap()
    try require(alert, "The second tap did not ask.")
    alert.buttons["Remove"].tap()
    try require(app.navigationBars["Providers"], "The page of the removed account stayed.")
    try await eventually("The account is still listed.") { !row.exists }
  }

  func testRefusesWhatTheMachineWouldRefuse() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/work")
    try require(app.navigationBars["Work"], "The page did not open.")
    screenshotInBothAppearances("work")
    let prefix = control("branch-prefix")
    try reach(prefix)
    prefix.tap()
    let field = app.textFields.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.prompt.'")
    ).firstMatch
    try require(field, "The prefix cannot be changed.")
    field.tap()
    field.typeText(" not a..branch")
    app.buttons["settings.prompt.confirm"].tap()
    let error = app.descendants(matching: .any)["settings.prompt.error"].firstMatch
    try require(error, "Nothing says what is wrong.")
    screenshotInBothAppearances("work wrong prefix")
    app.navigationBars.buttons["Cancel"].firstMatch.tap()
    app.swipeUp()
    screenshotInBothAppearances("work middle")
    app.swipeUp()
    app.swipeUp()
    screenshotInBothAppearances("work end")
  }

  func testChangesHowTheMachineRunsAgents() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/machine")
    try require(app.navigationBars["System"], "The page did not open.")
    screenshotInBothAppearances("system")
    let priority = app.switches["settings.lower-priority"].firstMatch
    try reach(priority)
    let before = priority.value as? String
    flip(priority)
    try await eventually("The switch did not change.") { priority.value as? String != before }
    screenshotInBothAppearances("system end")
    flip(priority)
    try await eventually("The switch did not change back.") { priority.value as? String == before }

    try reach(control("updates"))
    control("updates").tap()
    try require(app.scrollViews["settings.page.updates"], "The updates did not open.")
    try require(app.navigationBars["Update everything"], "The page has no title.")
    screenshotInBothAppearances("updates")
  }

  func testAClientReadsAndChangesNothing() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink(role: "client"))
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
    openLink("settings/machines/\(node.environmentID)/machine")
    let note = app.staticTexts["settings.read-only"].firstMatch
    try require(note, "Nothing says why it cannot be changed.")
    XCTAssertFalse(app.switches["settings.devices"].firstMatch.isEnabled, "A client may change it.")
    screenshotInBothAppearances("system read-only")
    app.navigationBars.buttons.firstMatch.tap()
    openLink("settings/machines/\(node.environmentID)/providers")
    try require(control("cursor"), "The providers are not listed.")
    XCTAssertFalse(control("add.cursor").isEnabled, "A client may add an account.")
    screenshotInBothAppearances("providers read-only")
  }

  func testAMachineThatIsAway() async throws {
    let node = try ScratchNode()
    try await launch(node)
    try await node.setOnline(false)
    do {
      openLink("settings/machines/\(node.environmentID)/agents")
      let away = app.descendants(matching: .any)["settings.not-connected"].firstMatch
      try require(away, "The agents say nothing.", within: 60)
      screenshotInBothAppearances("agents away")
      app.navigationBars.buttons.firstMatch.tap()
      openLink("settings/machines/\(node.environmentID)/machine")
      let note = app.staticTexts["settings.read-only"].firstMatch
      try require(note, "The settings it last had are gone.", within: 60)
      screenshotInBothAppearances("system away")
    } catch {
      try await node.setOnline(true)
      throw error
    }
    try await node.setOnline(true)
  }

  func testTheAgentsOfAMachine() async throws {
    let node = try ScratchNode()
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/agents")
    try require(app.navigationBars["Agents"], "The page did not open.")
    screenshotInBothAppearances("agents without any")

    let page = try Self.fixture("MachineAgentsPage")
    let script = Self.answering(page: "machine-agents", "show('settings.page', \(page));")
    try await changeCore(of: node, with: script)
    relaunch()
    try require(app.tabBars.buttons["Settings"], "The app did not start again.", within: 30)
    openLink("settings/machines/\(node.environmentID)/agents")
    let server = control("mcp.server.codex:home.github")
    try require(server, "The servers are missing.")
    screenshotInBothAppearances("agents")
    server.tap()
    try require(app.switches["settings.prompt.toggle"], "The server cannot be switched off.")
    screenshotInBothAppearances("agents server")
    app.buttons["settings.prompt.remove"].tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before the server was removed.")
    screenshot("agents server remove asks")
    alert.buttons["Cancel"].tap()
    app.navigationBars.buttons["Cancel"].firstMatch.tap()
    app.swipeUp()
    screenshotInBothAppearances("agents end")
  }

  func testUpdatesEveryMachine() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.updating)
    try await launch(node)
    openLink("settings/machines/\(node.environmentID)/machine")
    try reach(control("updates"))
    control("updates").tap()
    let update = control("update-everything")
    try require(update, "Nothing can be updated.")
    screenshotInBothAppearances("updates waiting")
    update.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing says that chats stop.")
    screenshot("updates stop chats")
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(update.isEnabled, "It started without a yes.")
    update.tap()
    try require(alert, "The second tap did not ask.")
    alert.buttons["Update"].tap()
    try await eventually("The update did not start.") { !update.isEnabled }
    screenshotInBothAppearances("updates running")
    try require(control("dismiss"), "It never ended.")
    screenshotInBothAppearances("updates failed")
    control("dismiss").tap()
    try await eventually("The result stayed.") { !self.control("dismiss").exists }
  }

  func testTheHubOfThisPhone() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try await openHub()
    let domain = control("domain")
    try require(domain, "The Hub has no address.")
    XCTAssertTrue(domain.label.contains("Not configured"), domain.label)
    screenshotInBothAppearances("hub none")
    domain.tap()
    let field = app.textFields["settings.prompt.origin"]
    try require(field, "The address cannot be entered.")
    field.tap()
    field.typeText("http://hub.example.test/path")
    app.buttons["settings.prompt.confirm"].tap()
    let error = app.descendants(matching: .any)["settings.prompt.error"].firstMatch
    try require(error, "Nothing says what is wrong with it.")
    screenshotInBothAppearances("hub wrong address")
  }

  func testAsksBeforeItLeavesAHub() async throws {
    // Nothing listens there.
    let node = try ScratchNode()
    app.launchEnvironment["RYCO_HUB_URL"] = "https://localhost:1"
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = "localhost"
    launchFresh(pairingLink: try await node.pairingLink())
    try await openHub()
    let domain = control("domain")
    try require(domain, "The Hub has no address.")
    XCTAssertTrue(domain.label.contains("localhost:1"), domain.label)
    screenshotInBothAppearances("hub")
    domain.tap()
    let field = app.textFields["settings.prompt.origin"]
    try require(field, "The address cannot be entered.")
    screenshotInBothAppearances("hub address")
    field.tap()
    field.typeText("2")
    app.buttons["settings.prompt.confirm"].tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before leaving the Hub.")
    screenshotInBothAppearances("hub leave asks")
    alert.buttons.element(boundBy: alert.buttons.count - 1).tap()
    let error = app.descendants(matching: .any)["settings.prompt.error"].firstMatch
    if !error.waitForExistence(timeout: 30), alert.exists {
      throw Missing(errorDescription: "The question did not close.")
    }
    try require(error, "A Hub that does not answer was taken.", within: 30)
    screenshotInBothAppearances("hub unreachable")
    app.navigationBars.buttons["Cancel"].firstMatch.tap()
    XCTAssertTrue(domain.label.contains("localhost:1"), "The old Hub is gone.")
  }

  func testTheLargestText() async throws {
    let node = try ScratchNode()
    let page = try Self.fixture("MachineAgentsPage")
    try await changeCore(
      of: node, with: Self.answering(page: "machine-agents", "show('settings.page', \(page));"))
    try await launch(node, largestText: true)
    openLink("settings/machines/\(node.environmentID)")
    try await photograph("machine page")
    for (path, title) in [
      ("providers", "Providers"), ("providers/cursor", "Grok Build"), ("agents", "Agents"),
      ("work", "Work"), ("machine", "System"),
    ] {
      openLink("settings/machines/\(node.environmentID)/\(path)")
      try require(app.navigationBars[title], "\(title) did not open.")
      try await photograph(title)
    }
    try reach(control("add-host"))
    control("add-host").tap()
    try require(app.buttons["settings.prompt.confirm"], "The form did not open.")
    try await photograph("System add Mac")
  }

  // MARK: Helpers

  private func launch(_ node: ScratchNode, largestText: Bool = false) async throws {
    launchFresh(pairingLink: try await node.pairingLink())
    if largestText {
      try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
      app.launchArguments += Self.largestText
      relaunch()
    }
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
  }

  private func openHub() async throws {
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
    app.tabBars.buttons["Settings"].tap()
    app.buttons["settings.account"].tap()
    let hub = app.buttons["account.hub"]
    try reach(hub)
    hub.tap()
    try require(app.scrollViews["settings.page.hub"], "The Hub's page did not open.")
  }

  /// The whole page, one screenshot per swipe.
  private func photograph(_ name: String) async throws {
    try await Task.sleep(for: .seconds(1))
    for part in 1...3 {
      screenshot("largest \(name) \(part)")
      app.swipeUp()
    }
  }

  private func anything(contains text: String) -> XCUIElement {
    app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)
    ).firstMatch
  }

  /// No scratch node has a release to update to. As the core shows it, from the plan to the result.
  private static let updating = answering(
    page: "updates",
    """
    const row = (id, label, control, more) => ({
      id, label, detail: null, value: null, symbol: null, isEnabled: true, isDestructive: false,
      confirm: null, control, ...more,
    });
    const note = (id, label, tone = "plain", isBusy = false) =>
      row(id, label, { kind: "note", tone, isBusy });
    const button = (id, label, symbol, more) => row(id, label, { kind: "button" }, { symbol, ...more });
    const none = { kind: "none" };
    const confirm = {
      title: "Stop running chats?",
      message: "Chats run on Studio. They stop when its Ryco restarts and do not go on by themselves.",
      confirmLabel: "Update",
    };
    const page = (busy, summary, outcome, studio, attic) =>
      show("settings.page", {
        state: {
          loading: null, title: "Update everything", intro: null, footer: null, canRefresh: true,
          searchPlaceholder: null, cancelLabel: "Cancel", changeFailed: "Not changed",
        },
        lists: {
          sections: [
            {
              id: "all", title: null,
              footer: busy ? "Updates keep running when you leave this page." : null,
              rows: [
                note("summary", summary, "plain", busy),
                button("update-everything", busy ? "Updating…" : "Update everything",
                  "arrow.down.circle", { isEnabled: !busy, confirm }),
                button("check", "Check for updates", "arrow.clockwise", { isEnabled: !busy }),
              ],
            },
            ...(outcome
              ? [{
                  id: "outcome", title: null, footer: null,
                  rows: [note("outcome", outcome, "danger"), button("dismiss", "Dismiss", null)],
                }]
              : []),
            {
              id: "studio", title: "Studio · npm",
              footer: busy ? null : "2 chats are running and stop when Ryco restarts.",
              rows: [
                row("studio.ryco", "Ryco", none, { symbol: "desktopcomputer", value: "0.1.77 → 0.1.78" }),
                row("studio.codex", "Codex", none, { symbol: "terminal", value: "0.98.0 → 0.99.1" }),
                ...studio,
                ...(busy ? [] : [button("studio.update", "Update this machine", "arrow.down.circle", { confirm })]),
              ],
            },
            {
              id: "attic", title: "Attic, the server under the roof", footer: null,
              rows: [
                row("attic.ryco", "Ryco", none, {
                  symbol: "desktopcomputer", value: "0.1.78", detail: "Up to date",
                }),
                note("attic.manual.claude",
                  "Claude was installed another way. Run: npm install -g @anthropic-ai/claude-code@latest", "muted"),
                ...attic,
              ],
            },
          ],
        },
      });
    page(false, "2 updates on 1 machine", null, [], []);
    commands["settings.change"] = ({ row }) => {
      if (row === "dismiss") page(false, "1 update on 1 machine", null, [], []);
      if (row === "update-everything") {
        page(true, "0 of 2 done", null, [note("studio.status", "Updating Codex", "plain", true)], []);
        setTimeout(() =>
          page(false, "1 update on 1 machine", "Some updates failed\\n1 of 2 updates did not finish.", [
            note("studio.status", "Failed"),
            note("studio.failure.0", "Codex: npm could not write to its folder.", "danger"),
          ], []), 6000);
      }
      return { isDone: false };
    };
    """)
}
