import XCTest

/// The Automations screens over what `scripts/scratchAutomations.ts` puts on the node.
@MainActor final class AutomationsTests: UITestCase {
  /// None is left for the tests that follow: a due run waits on more screens than these.
  override func tearDown() async throws {
    try? await ScratchNode().resetAutomations(only: ["none"])
  }

  func testListsAndShowsEveryKind() async throws {
    let node = try await start()
    try require(row("nightly"), "The list never came.", within: 60)
    try require(app.buttons["Run now"].firstMatch, "The due run never asked.", within: 60)
    screenshotInBothAppearances("list")
    XCTAssertTrue(
      row("nightly").label.contains("Asia/Tokyo") || row("nightly").label.contains("Tokyo"))
    XCTAssertTrue(row("nightly").label.contains("Failed"), row("nightly").label)
    XCTAssertTrue(row("packages").label.contains("Has not run yet"), row("packages").label)
    scroll(to: row("webhook"))
    XCTAssertTrue(row("webhook").label.contains("When its webhook is called"))
    XCTAssertTrue(app.switches["automations.switch.webhook"].exists)
    scroll(to: row("past"))
    XCTAssertFalse(app.switches["automations.switch.past"].exists, "A finished one has a switch.")
    screenshotInBothAppearances("list further down")

    row("webhook").tap()
    try require(any("automation.fact.trigger"), "The webhook's page does not say what starts it.")
    screenshotInBothAppearances("webhook")
    app.buttons["automation.edit"].tap()
    try require(app.textFields["automation.form.name"], "The form did not open.")
    screenshotInBothAppearances("webhook form")
    app.buttons["shell.close"].tap()
    goBack()

    app.swipeDown()
    try open("nightly")
    screenshotInBothAppearances("detail")
    app.swipeUp()
    screenshotInBothAppearances("detail history")
    app.swipeUp()
    screenshot("detail end")
    goBack()
    _ = node
  }

  func testRunsWhatIsDue() async throws {
    _ = try await start(only: ["due", "past"])
    let approve = app.buttons["Run now"].firstMatch
    try require(approve, "The due run never asked.", within: 60)
    approve.tap()
    XCTAssertTrue(approve.waitForNonExistence(timeout: 60), "The run still waits.")
    try open("due")
    let run = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'automation.run.'"))
      .firstMatch
    try waitUntil(run, "never started a chat", within: 60) { $0.exists && $0.isEnabled }
    screenshot("run started")
    run.tap()
    try require(app.textViews["composer.text"], "The run's chat did not open.")
    try require(replies(containing: try node().reply).firstMatch, "The agent never answered.")
    screenshot("run chat")
  }

  func testAsksBeforeTheSwitchCounts() async throws {
    let node = try await start(only: ["packages", "paused"])
    let packages = app.switches["automations.switch.packages"]
    try require(packages, "The list never came.", within: 60)
    XCTAssertEqual(packages.value as? String, "1")
    toggle(packages)
    let approve = any("automations.approve")
    try require(approve, "Nothing asks for the second tap.")
    screenshotInBothAppearances("switch waits")
    any("automations.reject").tap()
    XCTAssertTrue(approve.waitForNonExistence(timeout: 30))
    XCTAssertEqual(packages.value as? String, "1", "A rejected change is shown as made.")

    try waitUntil(packages, "cannot be used again") { $0.isEnabled }
    toggle(packages)
    try require(approve, "Nothing asks for the second tap.")
    approve.tap()
    try waitUntil(packages, "is not off", within: 30) { $0.value as? String == "0" && $0.isEnabled }
    XCTAssertTrue(approve.waitForNonExistence(timeout: 30))

    // The machine has another one than the phone.
    try await node.moveAutomation("paused")
    let paused = app.switches["automations.switch.paused"]
    XCTAssertEqual(paused.value as? String, "0")
    toggle(paused)
    try require(app.buttons["core.notice"], "Nobody says that the machine refused.")
    screenshotInBothAppearances("switch refused")
    try waitUntil(paused, "stays where the machine refused it") { $0.value as? String == "0" }
    XCTAssertFalse(approve.exists)
  }

  func testMakesANewOne() async throws {
    _ = try await start(only: ["past"])
    try require(row("past"), "The list never came.", within: 60)
    app.buttons["automations.new"].tap()
    let name = app.textFields["automation.form.name"]
    try require(name, "The form did not open.")
    screenshotInBothAppearances("new")

    // It says what is missing, and where.
    app.buttons["automation.form.save"].tap()
    try require(text(containing: "Say what the agent should do"), "Nothing says what is missing.")
    screenshotInBothAppearances("new missing")

    name.tap()
    name.typeText("Tidy up")
    let prompt =
      app.textViews["automation.form.prompt"].exists
      ? app.textViews["automation.form.prompt"] : app.textFields["automation.form.prompt"]
    prompt.tap()
    prompt.typeText("Look for dead code.\nRemove it.\nRun the tests.\nSay what you did.")
    let keyboard = app.keyboards.firstMatch
    if keyboard.exists {
      XCTAssertLessThanOrEqual(prompt.frame.maxY, keyboard.frame.minY, "The keyboard covers it.")
    }
    screenshot("new typing")

    // It asks before anything typed is lost.
    app.buttons["shell.close"].tap()
    let discard = app.alerts.firstMatch
    try require(discard, "It closes without asking.")
    screenshotInBothAppearances("new discard")
    discard.buttons["Keep editing"].tap()
    XCTAssertTrue(name.exists)
    XCTAssertEqual(text(of: name), "Tidy up")

    let interval = app.segmentedControls.buttons["Interval"]
    scroll(to: interval)
    interval.tap()
    app.segmentedControls.buttons["Minutes"].tap()
    let shorter = app.buttons["Shorter interval"]
    try require(shorter, "The interval cannot be changed.")
    XCTAssertFalse(app.keyboards.firstMatch.exists, "The keyboard stays over the other fields.")
    shorter.tap()
    try require(text(containing: "15 min"), "The shortest interval is not 15 minutes.")
    XCTAssertFalse(shorter.exists && shorter.isEnabled, "It can be shorter than the machine takes.")
    app.swipeUp(velocity: .slow)
    screenshotInBothAppearances("new interval")
    app.swipeUp()
    screenshotInBothAppearances("new end")
    any("automation.form.model").tap()
    let composer = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Composer 2'"))
      .firstMatch
    try require(composer, "The models did not open.")
    screenshotInBothAppearances("new models")
    composer.tap()

    app.buttons["automation.form.save"].tap()
    let approve = any("automations.approve")
    try require(approve, "The new one does not wait for its approval.", within: 30)
    screenshotInBothAppearances("new waits")
    approve.tap()
    XCTAssertTrue(approve.waitForNonExistence(timeout: 30))
    let made = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'automations.row.' AND label CONTAINS 'Tidy up'")
    ).firstMatch
    try require(made, "The new one is not in the list.")
    made.tap()
    try require(any("automation.screen"), "Its page did not open.")
    screenshotInBothAppearances("new made")
  }

  func testOffersTokenModesOnlyWhereTheMachineSavesTokens() async throws {
    let node = try await start(only: ["past"])
    addTeardownBlock { try? await node.setTokenSaving(false) }
    try require(row("past"), "The list never came.", within: 60)
    app.buttons["automations.new"].tap()
    let permissions = any("automation.form.permissions")
    try require(app.textFields["automation.form.name"], "The form did not open.")
    scroll(to: permissions)
    XCTAssertFalse(any("automation.form.tokens").exists, "It offers what the machine ignores.")
    app.buttons["shell.close"].tap()

    try await node.setTokenSaving(true)
    let new = app.buttons["automations.new"]
    try waitUntil(new, "cannot be used again", within: 60) { $0.exists && $0.isEnabled }
    new.tap()
    let tokens = any("automation.form.tokens")
    scroll(to: tokens)
    try require(tokens, "It does not offer token modes.", within: 60)
    screenshotInBothAppearances("token saving")
    tokens.tap()
    let balanced = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Balanced'"))
      .firstMatch
    try require(balanced, "The modes did not open.")
    screenshot("token modes")
    balanced.tap()
    try waitUntil(tokens, "does not show the mode") {
      "\($0.label) \($0.value ?? "")".contains("Balanced")
    }
  }

  func testPicksDaysAndTimes() async throws {
    _ = try await start(only: ["past"])
    try require(row("past"), "The list never came.", within: 60)
    app.buttons["automations.new"].tap()
    try require(app.textFields["automation.form.name"], "The form did not open.")
    let days = app.segmentedControls.buttons["On days"]
    scroll(to: days)
    days.tap()
    // Every day but Sunday, one at a time.
    let sunday = app.buttons["automation.form.day.0"]
    try require(sunday, "There are no weekdays.")
    for day in 1...6 {
      let chip = app.buttons["automation.form.day.\(day)"]
      if chip.isSelected { chip.tap() }
    }
    if !sunday.isSelected { sunday.tap() }
    try waitUntil(sunday, "is not selected") { $0.isSelected }
    sunday.tap()
    try await Task.sleep(for: .seconds(1))
    XCTAssertTrue(sunday.isSelected, "It runs on no day.")
    app.swipeUp(velocity: .slow)
    screenshotInBothAppearances("days")
    let start = app.datePickers["automation.form.start"]
    try require(start, "There is no picker for the first run.")
    start.buttons.element(boundBy: 0).tap()
    try await Task.sleep(for: .seconds(1))
    screenshotInBothAppearances("date picker")
    let outside = app.buttons["PopoverDismissRegion"]
    try require(outside, "The calendar did not open.")
    // Its middle is under the calendar.
    outside.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.1)).tap()
    XCTAssertTrue(outside.waitForNonExistence(timeout: 5))
    start.buttons.matching(NSPredicate(format: "label BEGINSWITH '9:00'")).firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    screenshotInBothAppearances("time picker")
    let hours = app.pickerWheels.element(boundBy: 0)
    try require(hours, "The time did not open.")
    hours.adjust(toPickerWheelValue: "3")
    // XCUITest's turn can stop short of the hour it was given. What counts is that it stays there.
    // While it settles it says "3", later "3 o’clock".
    let hour = { (hours.value as? String)?.prefix { $0.isNumber } }
    let turned = try XCTUnwrap(hour())
    XCTAssertNotEqual(turned, "9", "The wheel did not turn.")
    try await Task.sleep(for: .seconds(2))
    XCTAssertEqual(hour(), turned, "The wheel jumped back.")
    screenshot("time picked")
  }

  func testChangesAndCancels() async throws {
    _ = try await start(only: ["packages"])
    try open("packages")
    app.buttons["automation.edit"].tap()
    let name = app.textFields["automation.form.name"]
    try require(name, "The form did not open.")
    app.buttons["shell.close"].tap()
    XCTAssertTrue(name.waitForNonExistence(timeout: 10), "It asks about nothing.")

    app.buttons["automation.edit"].tap()
    try require(name, "The form did not open again.")
    scroll(to: app.segmentedControls.buttons["On days"])
    app.segmentedControls.buttons["On days"].tap()
    app.buttons["automation.form.save"].tap()
    let approve = any("automation.approve")
    try require(approve, "The change does not wait.", within: 30)
    app.swipeDown()
    screenshotInBothAppearances("change waits")
    approve.tap()
    XCTAssertTrue(approve.waitForNonExistence(timeout: 30))

    let cancel = any("automation.cancel")
    scroll(to: cancel)
    try waitUntil(cancel, "cannot be tapped") { $0.isEnabled }
    cancel.tap()
    try require(app.alerts.firstMatch, "It does not ask.")
    screenshotInBothAppearances("cancel")
    app.alerts.firstMatch.buttons["Cancel automation"].tap()
    app.swipeDown()
    app.swipeDown()
    try require(approve, "The cancellation does not wait.", within: 30)
    screenshot("cancel waits")
    approve.tap()
    try require(
      text(containing: "Automation cancelled"), "It does not say that it is gone.", within: 30)
    screenshotInBothAppearances("cancelled")
  }

  func testSaysWhenTheMachineIsAwayOrHasNone() async throws {
    let node = try await start(only: ["packages"])
    let packages = app.switches["automations.switch.packages"]
    try require(packages, "The list never came.", within: 60)
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    try require(any("automations.notice"), "Nobody says that the machine is away.", within: 60)
    XCTAssertFalse(packages.isEnabled, "The switch of a machine that is away can be used.")
    screenshotInBothAppearances("offline")
    try open("packages")
    try require(any("automation.readonly"), "The page does not say why it cannot be changed.")
    screenshotInBothAppearances("offline detail")
    goBack()
    try await node.resetAutomations(only: ["none"])
    try require(any("automations.empty"), "The empty list says nothing.", within: 90)
    screenshotInBothAppearances("empty")
  }

  func testKeepsTheSecretOfAWebhook() async throws {
    let node = try await start(only: ["webhook"])
    try open("webhook")
    let secret = any("automation.webhook.secret")
    try require(secret, "The webhook never came.", within: 30)
    scroll(to: any("automation.webhook.last"))
    XCTAssertEqual(secret.label, "Hidden")
    XCTAssertTrue(any("automation.webhook.last").label.contains("None yet"))
    screenshotInBothAppearances("webhook hidden")

    let show = app.buttons["automation.webhook.show"]
    show.tap()
    try waitUntil(secret, "does not show") { $0.label != "Hidden" }
    let first = secret.label
    screenshot("webhook shown")
    show.tap()
    try waitUntil(secret, "stays") { $0.label == "Hidden" }

    // It does not wait on screen for whoever takes the phone next.
    show.tap()
    try waitUntil(secret, "does not show again") { $0.label != "Hidden" }
    XCUIDevice.shared.press(.home)
    app.activate()
    try waitUntil(secret, "is back with the app") { $0.exists }
    XCTAssertEqual(secret.label, "Hidden")

    // A call with a wrong signature is told, and by itself starts nothing.
    try await node.callWebhookUnsigned(of: "webhook")
    for _ in 1...3 { app.swipeDown() }
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.25)).press(
      forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.95)))
    settle(3)
    scroll(to: any("automation.webhook.last"))
    try waitUntil(any("automation.webhook.last"), "does not say that it was refused", within: 30) {
      $0.label.contains("refused: bad signature")
    }
    screenshotInBothAppearances("webhook refused a call")

    app.buttons["automation.webhook.regenerate"].tap()
    try require(app.alerts.firstMatch, "It makes a new secret without asking.")
    screenshot("webhook regenerate")
    app.alerts.firstMatch.buttons["Regenerate secret"].tap()
    try waitUntil(show, "cannot be used") { $0.isEnabled }
    show.tap()
    try waitUntil(secret, "does not show the new one") { $0.label != "Hidden" }
    XCTAssertNotEqual(secret.label, first, "The secret is still the old one.")

    // Nor is it for those who watch.
    openLink("settings/workspace")
    let sharing = app.switches["settings.sharing-mode"]
    try require(sharing, "There is no sharing mode.")
    scroll(to: sharing)
    toggle(sharing)
    openLink("todo/scheduled")
    try open("webhook")
    try require(any("automation.webhook.blocked"), "It does not say why it is hidden.", within: 30)
    XCTAssertEqual(secret.label, "Hidden")
    XCTAssertFalse(show.isEnabled, "The secret can be shown to everybody.")
    screenshot("webhook while sharing")
  }

  func testMakesOneForAWebhookAndAsksBeforeALink() async throws {
    _ = try await start(only: ["past"])
    try require(row("past"), "The list never came.", within: 60)
    app.buttons["automations.new"].tap()
    let name = app.textFields["automation.form.name"]
    try require(name, "The form did not open.")
    name.tap()
    name.typeText("Answer mail")

    // A link closes no form with something in it, unless the person says so.
    openLink("usage")
    let question = app.alerts.firstMatch
    try require(question, "A link closes the form without asking.")
    screenshotInBothAppearances("link asks")
    question.buttons["Keep editing"].tap()
    XCTAssertEqual(text(of: name), "Answer mail")
    XCTAssertTrue(app.buttons["automation.form.save"].exists)

    let prompt =
      app.textViews["automation.form.prompt"].exists
      ? app.textViews["automation.form.prompt"] : app.textFields["automation.form.prompt"]
    prompt.tap()
    prompt.typeText("Answer it.")
    let webhook = app.segmentedControls.buttons["Webhook"]
    scroll(to: webhook)
    webhook.tap()
    try require(text(containing: "URL and secret show once"), "It does not say what comes next.")
    screenshotInBothAppearances("webhook new")
    let branch = app.textFields["automation.form.branch"]
    scroll(to: branch)
    branch.tap()
    branch.typeText("main")
    let unattended = app.switches["automation.form.unattended"]
    scroll(to: unattended)
    XCTAssertEqual(unattended.value as? String, "0", "Runs start without asking from the start.")
    toggle(unattended)
    try waitUntil(unattended, "stays off") { $0.value as? String == "1" }
    screenshotInBothAppearances("unattended")
    app.buttons["automation.form.save"].tap()

    let approve = any("automations.approve")
    try require(approve, "The new one does not wait for its approval.", within: 30)
    let made = app.buttons.matching(
      NSPredicate(
        format: "identifier BEGINSWITH 'automations.row.' AND label CONTAINS 'Answer mail'")
    ).firstMatch
    made.tap()
    try require(any("automation.webhook.notice"), "It does not say when its address comes.")
    screenshot("webhook waits")
    goBack()
    approve.tap()
    XCTAssertTrue(approve.waitForNonExistence(timeout: 30))
    made.tap()
    try require(any("automation.webhook.direct"), "The webhook has no address.", within: 30)
    let approval = any("automation.fact.approval")
    scroll(to: approval)
    XCTAssertTrue(approval.label.contains("Runs without asking"), approval.label)
    XCTAssertTrue(any("automation.fact.branch").label.contains("main"))
    screenshotInBothAppearances("webhook made")

    // Discarding goes where the link led.
    app.buttons["automation.edit"].tap()
    try require(name, "The form did not open again.")
    name.tap()
    name.typeText("s")
    openLink("usage")
    try require(question, "A link closes the form without asking.")
    question.buttons["Discard"].tap()
    XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    try waitUntil(app.tabBars.buttons["Usage"], "is not where the link led") { $0.isSelected }
  }

  func testFitsTheLargestText() async throws {
    _ = try await start()
    try require(row("nightly"), "The list never came.", within: 60)
    useLargestText()
    openLink("todo/scheduled")
    try require(app.buttons["Run now"].firstMatch, "The due run never asked.", within: 60)
    for page in 1...5 {
      screenshot("largest list \(page)")
      app.swipeUp()
    }
    for _ in 1...6 { app.swipeDown() }
    app.buttons["automations.new"].tap()
    try require(app.textFields["automation.form.name"], "The form did not open.")
    app.buttons["automation.form.save"].tap()
    for page in 1...7 {
      screenshot("largest form \(page)")
      app.swipeUp()
    }
    app.buttons["shell.close"].tap()
    scroll(to: row("nightly"))
    row("nightly").tap()
    try require(any("automation.screen"), "The page did not open.")
    for page in 1...5 {
      screenshot("largest detail \(page)")
      app.swipeUp()
    }
  }

  func testSpeaksGerman() async throws {
    _ = try await start(language: ["(de)", "de_DE"])
    try require(row("nightly"), "The list never came.", within: 60)
    screenshot("german list")
    row("nightly").tap()
    try require(any("automation.screen"), "The page did not open.")
    screenshot("german detail")
    app.swipeUp()
    screenshot("german detail history")
    app.buttons["automation.edit"].tap()
    try require(app.textFields["automation.form.name"], "The form did not open.")
    app.swipeUp(velocity: .slow)
    screenshot("german form")
    app.swipeUp(velocity: .slow)
    screenshot("german form end")
    app.datePickers["automation.form.start"].buttons.element(boundBy: 0).tap()
    try await Task.sleep(for: .seconds(1))
    screenshot("german calendar")
    app.buttons["PopoverDismissRegion"].coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.1))
      .tap()
    let permissions = any("automation.form.permissions")
    scroll(to: permissions)
    XCTAssertTrue(
      ["Beaufsichtigt", "Änderungen automatisch", "Vollzugriff"].contains(
        permissions.value as? String), "\(permissions.value ?? "")")
    screenshot("german permissions")
    app.buttons["shell.close"].tap()
    goBack()
    try open("webhook")
    try require(any("automation.webhook.secret"), "The webhook never came.", within: 30)
    screenshot("german webhook")
  }

  // MARK: -

  private func node() throws -> ScratchNode { try ScratchNode() }

  private func start(only ids: [String] = [], language: [String]? = nil) async throws
    -> ScratchNode
  {
    let node = try ScratchNode()
    try await node.resetAutomations(only: ids)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    if let language {
      app.terminate()
      app.launchArguments = ["-AppleLanguages", language[0], "-AppleLocale", language[1]]
      app.launch()
      try showChatRow(node)
    }
    openLink("todo/scheduled")
    return node
  }

  private func any(_ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }

  private func row(_ id: String) -> XCUIElement { app.buttons["automations.row.\(id)"] }

  private func open(_ id: String) throws {
    try require(row(id), "The list has no \(id).", within: 60)
    scroll(to: row(id))
    row(id).tap()
    try require(any("automation.screen"), "The page of \(id) did not open.")
  }

  private func goBack() { app.navigationBars.buttons.firstMatch.tap() }

  /// A tap on the middle of a switch with a label misses its knob.
  private func toggle(_ element: XCUIElement) {
    let knob = element.switches.firstMatch
    (knob.exists ? knob : element).tap()
  }

  private func text(containing text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func scroll(to element: XCUIElement) {
    for _ in 1...8 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
  }
}
