import XCTest

/// What a chat offers beside its conversation, on a real node: its side chat, its agents' controls,
/// its goal, what fills its context, and what its pages may ask for.
@MainActor final class ThreadMoreTests: UITestCase {
  private func any(_ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }

  private func choose(_ item: String) throws {
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    let entry = app.buttons[item].firstMatch
    try require(entry, "The menu has no \(item).")
    entry.tap()
  }

  private func type(_ text: String, into field: XCUIElement) throws {
    try require(field, "The field is missing.")
    field.tap()
    field.typeText(text)
  }

  /// Typed text hides the simulator's keyboard, and the next touch brings it back: a sheet that
  /// follows it moves the button out from under that touch.
  private func tapMoving(_ button: XCUIElement) {
    settle(1)
    let frame = button.frame
    button.tap()
    settle(1)
    if let now = try? button.snapshot(), now.isEnabled, now.frame != frame { button.tap() }
  }

  // MARK: Agents

  func testStopsAnAgentAndWritesToOne() async throws {
    let node = try ScratchNode()
    try await node.setProvider(.claude, isOn: true)
    do {
      let chat = try await node.startChat(
        "Two agents", "[agents] go", detached: true, with: .claude)
      launchFresh(pairingLink: try await node.pairingLink())
      try open(chat: chat)
      let entry = app.buttons["thread.agents"].firstMatch
      try require(entry, "The chat does not offer its agents.", within: 60)
      entry.tap()
      let rows = app.descendants(matching: .any).matching(identifier: "thread.agent")
      let stops = app.buttons.matching(identifier: "thread.agent.stop")
      try waitUntil(app, "does not offer to stop both agents") { _ in stops.count == 2 }

      rows.element(boundBy: 0).tap()
      let field = any("thread.agent.message")
      try type("Skip the old ones", into: field)
      screenshotInBothAppearances("agents writing")
      app.buttons["thread.agent.send"].firstMatch.tap()
      let note = any("thread.agent.messageNote")
      try waitUntil(note, "does not say that it was sent") {
        $0.exists && $0.label.contains("Sent")
      }
      try waitUntil(field, "still holds the message") { self.text(of: $0) != "Skip the old ones" }

      stops.element(boundBy: 0).tap()
      try waitUntil(rows.element(boundBy: 0), "does not say that it stops") {
        $0.label.contains("Stopping")
      }
      screenshotInBothAppearances("agents stopping")
      try waitUntil(app, "still offers to stop the first agent", within: 30) { _ in
        stops.count == 1
      }
      stops.element(boundBy: 0).tap()
      try waitUntil(app, "still offers to stop an agent", within: 30) { _ in stops.count == 0 }
      app.buttons["Close"].firstMatch.tap()
      try require(
        replies(containing: "Both agents were stopped").firstMatch, "The chat did not go on.")

      try await node.send("[agents] again", to: chat)
      app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
      relaunch()
      try open(chat: chat)
      try require(entry, "The chat does not offer its agents.", within: 60)
      entry.tap()
      try require(stops.firstMatch, "The agents cannot be stopped.")
      rows.element(boundBy: 0).tap()
      settle(1)
      screenshotInBothAppearances("agents german largest text")
    } catch {
      try await node.setProvider(.claude, isOn: false)
      throw error
    }
    try await node.setProvider(.claude, isOn: false)
  }

  // MARK: The goal

  func testSetsChangesAndClearsAGoal() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("With a goal", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)

    // Asked for from the composer, where there is none yet.
    try type("/goal", into: app.textViews["composer.text"].firstMatch)
    app.buttons["composer.send"].firstMatch.tap()
    try require(any("goal.empty"), "/goal did not show the goal.")
    screenshotInBothAppearances("goal empty")
    try type("Every test passes twice", into: any("goal.field"))
    tapMoving(app.buttons["goal.save"].firstMatch)
    let objective = any("goal.objective")
    try waitUntil(objective, "does not show the goal") { $0.exists && $0.label.contains("twice") }
    try require(app.buttons["goal.pause"].firstMatch, "It cannot be paused.")
    settle(1)
    screenshotInBothAppearances("goal set")

    app.buttons["goal.edit"].firstMatch.tap()
    try type(" and quickly", into: any("goal.field"))
    screenshotInBothAppearances("goal editing")
    app.buttons["goal.save"].firstMatch.tap()
    try waitUntil(objective, "does not show the change") {
      $0.exists && $0.label.contains("quickly")
    }

    let pause = app.buttons["goal.pause"].firstMatch
    try waitUntil(pause, "is not enabled") { $0.exists && $0.isEnabled }
    pause.tap()
    let resume = app.buttons["goal.resume"].firstMatch
    try waitUntil(resume, "is not offered") { $0.exists && $0.isEnabled }
    app.buttons["Close"].firstMatch.tap()
    let chip = app.buttons["thread.goal"].firstMatch
    try waitUntil(chip, "does not say that the goal is paused") {
      $0.exists && $0.label.contains("paused")
    }
    settle(1)
    screenshotInBothAppearances("goal chip")
    chip.tap()
    try require(resume, "The chip does not open the goal.")

    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
    relaunch()
    try open(chat: chat)
    try require(chip, "The chat does not show its goal.")
    chip.tap()
    try require(resume, "The goal cannot be resumed.")
    settle(1)
    screenshotInBothAppearances("goal german largest text")
    let clear = app.buttons["goal.clear"].firstMatch
    if !clear.isHittable { app.swipeUp() }
    clear.tap()
    let confirm = app.alerts.buttons.element(boundBy: 0)
    try require(confirm, "Clearing does not ask first.")
    let destructive = app.alerts.buttons.matching(
      NSPredicate(format: "NOT (label IN {'Abbrechen'})")
    ).firstMatch
    destructive.tap()
    try require(any("goal.empty"), "The goal was not cleared.")
  }

  // MARK: The context window

  func testSaysWhatFillsTheContextWindow() async throws {
    let node = try ScratchNode()
    let plain = try await node.startChat("Some context", "[usage 35] Say hello")
    try await node.setProvider(.claude, isOn: true)
    do {
      let cached = try await node.startChat("With a cache", "[cache] go", with: .claude)
      launchFresh(pairingLink: try await node.pairingLink())
      let ring = app.buttons["composer.context"].firstMatch
      let use = any("context.use")
      try open(chat: plain)
      try waitUntil(ring, "does not show the use") { $0.exists && $0.label.contains("35") }
      ring.tap()
      try waitUntil(use, "does not say how full it is") {
        $0.exists && $0.label.contains("70k of 200k")
      }
      XCTAssertFalse(any("context.cache").exists, "A cache nobody reported.")
      settle(1)
      screenshotInBothAppearances("context plain")
      app.buttons["Close"].firstMatch.tap()
      app.navigationBars.buttons.firstMatch.tap()

      try open(chat: cached)
      try waitUntil(ring, "does not know the use") { $0.exists && $0.label.contains("used") }
      ring.tap()
      try require(any("context.parts"), "It does not say what fills it.")
      try waitUntil(any("context.cache"), "does not tell the cache") {
        $0.exists && $0.label.contains("38k read")
      }
      settle(1)
      screenshotInBothAppearances("context parts")
      app.buttons["Close"].firstMatch.tap()

      // The model picker has its short form, and leads here.
      app.buttons["composer.model"].firstMatch.tap()
      let note = app.buttons["composer.models.cache"].firstMatch
      try waitUntil(note, "does not tell the cache") {
        $0.exists && $0.label.contains("38k read")
      }
      settle(1)
      screenshotInBothAppearances("picker cache")
      note.tap()
      try require(any("context.cache"), "The note did not open the details.")
      app.buttons["Close"].firstMatch.tap()

      // A model with everything to tune, whose name the composer has to fit.
      app.buttons["composer.model"].firstMatch.tap()
      let opus = app.buttons.matching(identifier: "composer.models.row")
        .matching(NSPredicate(format: "label BEGINSWITH 'Opus 5.5'")).firstMatch
      try require(opus, "The picker does not list the model.")
      opus.tap()
      let dial = any("composer.dial")
      if !dial.waitForExistence(timeout: 5) { app.buttons["composer.model"].firstMatch.tap() }
      try require(dial, "The model has no dial.")
      settle(1)
      screenshotInBothAppearances("picker dial")
      XCTAssertGreaterThanOrEqual(dial.frame.height, 44)
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
      XCTAssertTrue(dial.waitForNonExistence(timeout: 10), "The picker stayed open.")
      settle(1)
      screenshotInBothAppearances("composer tuned")
      app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
      relaunch()
      try open(chat: cached)
      try require(ring, "The ring is missing.")
      ring.tap()
      try require(use, "The details did not open.")
      app.swipeUp()
      settle(1)
      screenshotInBothAppearances("context german largest text")
      app.swipeDown()
      app.buttons["Close"].firstMatch.tap()
      app.buttons["composer.model"].firstMatch.tap()
      try require(app.buttons["composer.models.cache"].firstMatch, "The picker has no room for the note.")
      XCTAssertTrue(
        app.buttons.matching(identifier: "composer.models.row").firstMatch.isHittable,
        "The picker has no room for a model.")
      settle(1)
      screenshotInBothAppearances("picker german largest text")
    } catch {
      try await node.setProvider(.claude, isOn: false)
      throw error
    }
    try await node.setProvider(.claude, isOn: false)
  }

  // MARK: Small controls

  /// Taps where a finger still counts: `x` and `y` points from the middle, out of 22.
  private func tap(_ button: XCUIElement, x: CGFloat = 0, y: CGFloat = 0) throws {
    try require(button, "The button is missing.")
    button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .withOffset(CGVector(dx: x, dy: y)).tap()
  }

  /// 44 pt each, also between neighbours, however small they are drawn.
  func testReachesSmallControlsAtTheirEdges() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Small controls", "[usage 35] Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let ring = app.buttons["composer.context"].firstMatch
    try waitUntil(ring, "does not show the use") { $0.exists && $0.label.contains("35") }
    settle(1)
    screenshotInBothAppearances("small controls")

    for (x, y) in [(-20, 0), (20, 0), (0, -20), (0, 20)] {
      try tap(ring, x: CGFloat(x), y: CGFloat(y))
      try require(any("context.use"), "The ring does not answer at \(x), \(y).")
      app.buttons["Close"].firstMatch.tap()
      XCTAssertTrue(any("context.use").waitForNonExistence(timeout: 10), "It stayed open.")
      settle(1)
    }

    let mode = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Build'")).firstMatch
    try tap(app.buttons["composer.controls"].firstMatch, x: 28)
    try require(mode, "The menu does not answer beside its icon.")
    dismissPopover(showing: mode)

    let copies = app.buttons.matching(identifier: "thread.copy")
    let copy = copies.element(boundBy: 0)
    let edit = app.buttons["Edit from here"].firstMatch
    try tap(copy, x: 20)
    try waitUntil(copy, "did not copy at its right edge") { $0.label == "Copied" }
    XCTAssertFalse(app.alerts.firstMatch.exists, "The edit button took the tap.")
    for (x, y) in [(-20, 0), (0, 20)] {
      try tap(edit, x: CGFloat(x), y: CGFloat(y))
      try require(app.alerts["Edit from here?"], "Edit does not answer at \(x), \(y).")
      app.alerts.buttons.firstMatch.tap()
      XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 10), "It stayed open.")
      let notice = app.buttons["core.notice"]
      if notice.waitForExistence(timeout: 5) { notice.tap() }
      settle(1)
    }

    app.buttons["composer.model"].firstMatch.tap()
    let star = app.buttons.matching(NSPredicate(format: "label ENDSWITH 'to favorites'"))
      .firstMatch
    try require(star, "The picker has no stars.")
    let name = star.label.replacing("Add ", with: "").replacing(" to favorites", with: "")
    settle(1)
    screenshotInBothAppearances("picker controls")
    for tab in app.buttons.matching(identifier: "composer.models.tab").allElementsBoundByIndex {
      XCTAssertGreaterThanOrEqual(tab.frame.width, 44)
      XCTAssertGreaterThanOrEqual(tab.frame.height, 44)
    }
    let row = app.buttons.matching(identifier: "composer.models.row").firstMatch
    XCTAssertGreaterThanOrEqual(row.frame.height, 44)
    try tap(star, x: -20)
    let starred = app.buttons["Remove \(name) from favorites"].firstMatch
    try require(starred, "The star does not answer at its left edge.")
    try tap(starred, x: 20)
    try require(app.buttons["Add \(name) to favorites"].firstMatch, "The star stayed.")
  }

  private func dismissPopover(showing content: XCUIElement) {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
    XCTAssertTrue(content.waitForNonExistence(timeout: 10), "The menu stayed open.")
    settle(1)
  }

  // MARK: The pull request

  func testHasTheChatsPullRequestWatched() async throws {
    let node = try ScratchNode()
    let link = try await node.forgeNodePairingLink()
    // Its unit tests fail.
    let chat = try await node.startForgeChat(
      "Retry the exports", pull: 52, startedBy: "Claude Desktop")
    launchFresh(pairingLink: link)
    try open(chat: chat)
    let startedBy = any("thread.started-by")
    try waitUntil(startedBy, "does not say who started the chat") {
      $0.exists && $0.label == "Started by Claude Desktop"
    }

    let title = any("thread.title")
    let details = app.buttons["thread.details.watch"].firstMatch
    title.tap()
    try waitUntil(details, "does not offer to fix the checks") {
      $0.exists && $0.label.contains("52")
    }
    settle(1)
    screenshotInBothAppearances("watch details")
    details.tap()
    let autoFix = app.switches["watch.auto-fix"].firstMatch
    let status = any("watch.status")
    try require(autoFix, "Auto-fix CI is not offered.")
    XCTAssertEqual(autoFix.value as? String, "0")
    settle(1)
    screenshotInBothAppearances("watch offered")
    autoFix.switches.firstMatch.tap()
    let stop = app.buttons["watch.stop"].firstMatch
    try require(stop, "Nothing is watched.", within: 60)
    XCTAssertEqual(autoFix.value as? String, "1")
    // The machine sees the failed check and has the agent fix it, which it does not.
    let resume = app.buttons["watch.resume"].firstMatch
    try require(resume, "The fix that brought nothing did not pause it.", within: 150)
    XCTAssertTrue(status.label.contains("paused"), status.label)
    settle(1)
    screenshotInBothAppearances("watch paused")
    app.buttons["Close"].firstMatch.tap()
    let chip = app.buttons["thread.watch"].firstMatch
    try require(chip, "The chat does not say that it waits for its person.")
    settle(1)
    screenshotInBothAppearances("watch chip")

    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
    relaunch()
    try open(chat: chat)
    try require(chip, "The chat does not show its watch.", within: 60)
    settle(1)
    screenshotInBothAppearances("watch chip german largest text")
    chip.tap()
    try require(status, "The chip does not open the watch.")
    settle(1)
    screenshotInBothAppearances("watch german largest text")
    for _ in 0..<4 where !stop.isHittable { app.swipeUp() }
    stop.tap()
    try waitUntil(stop, "still offers to stop", within: 30) { !$0.exists }
    XCTAssertTrue(status.label.contains("ausgeschaltet"), status.label)
  }

  // MARK: The side chat

  private var sideField: XCUIElement { any("side.field") }
  private var sidePill: XCUIElement { app.buttons["composer.sideChat"].firstMatch }

  private func ask(_ question: String) throws {
    try type(question, into: sideField)
    let button = app.buttons["side.ask"].firstMatch
    try waitUntil(button, "is not enabled") { $0.exists && $0.isEnabled }
    button.tap()
  }

  private func chooseSideModel(_ name: String) throws {
    app.buttons["side.model"].firstMatch.tap()
    let tab = app.buttons.matching(identifier: "composer.models.tab")
      .matching(NSPredicate(format: "label CONTAINS 'Codex'")).firstMatch
    try require(tab, "The side chat's picker does not offer Codex.")
    tab.tap()
    let row = app.buttons.matching(identifier: "composer.models.row")
      .matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    try require(row, "The picker does not list the model.")
    row.tap()
    try waitUntil(app.buttons["side.model"].firstMatch, "does not show the model") {
      $0.label.contains(name)
    }
    settle(1)
    screenshotInBothAppearances("side chat model")
    if row.exists { app.navigationBars["Side chat"].firstMatch.staticTexts.firstMatch.tap() }
    XCTAssertTrue(row.waitForNonExistence(timeout: 10), "The picker stayed open.")
  }

  func testAsksInASideChat() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Main work", "Say hello")
    try await node.setProvider(.codex, isOn: true)
    do {
      launchFresh(pairingLink: try await node.pairingLink())
      try open(chat: chat)
      try choose("Side chat")
      try require(app.navigationBars["Side chat"], "The side chat did not open.")
      settle(1)
      screenshotInBothAppearances("side chat empty")

      // The chat's own agent cannot answer beside its work, and the question is not lost.
      try ask("Can you help?")
      try require(any("side.error"), "It does not say why there is no answer.", within: 60)
      XCTAssertEqual(text(of: sideField), "Can you help?")
      screenshotInBothAppearances("side chat refused")

      try chooseSideModel("GPT-Side")
      app.buttons["side.ask"].firstMatch.tap()
      let answers = app.descendants(matching: .any).matching(identifier: "side.answer")
      try require(answers.firstMatch, "No answer came.", within: 60)
      XCTAssertEqual(text(of: sideField), "")
      try ask("And a second one?")
      try waitUntil(app, "has no second answer", within: 60) { _ in
        self.replies(containing: "Questions before this one: 1").firstMatch.exists
      }
      settle(1)
      screenshotInBothAppearances("side chat answers")

      // Swiped away while it works: the chat says so, and leads back.
      try ask("[slow] Take your time")
      try require(any("side.answering"), "It does not say that it answers.")
      app.buttons["Close"].firstMatch.tap()
      try waitUntil(sidePill, "does not say that it answers") {
        $0.exists && $0.label.contains("Answering")
      }
      screenshotInBothAppearances("side chat pill")
      // Over screens as well.
      app.navigationBars.buttons.firstMatch.tap()
      try open(chat: chat)
      try waitUntil(sidePill, "is gone") { $0.exists && $0.isHittable }
      XCTAssertFalse(
        replies(containing: "You asked").firstMatch.exists, "The chat shows the side chat's answer."
      )
      sidePill.tap()
      let stop = app.buttons["side.stop"].firstMatch
      try require(stop, "The question cannot be stopped.")
      stop.tap()
      try waitUntil(sideField, "did not get the question back") {
        self.text(of: $0).contains("Take your time")
      }
      XCTAssertFalse(any("side.error").exists, "Stopping is no failure.")

      app.buttons["side.new"].firstMatch.tap()
      try waitUntil(app, "still shows answers") { _ in !answers.firstMatch.exists }
      app.buttons["Close"].firstMatch.tap()
      XCTAssertTrue(sidePill.waitForNonExistence(timeout: 10), "A pill for an empty side chat.")

      // From the composer.
      try type("/btw What is this?", into: app.textViews["composer.text"].firstMatch)
      app.buttons["composer.send"].firstMatch.tap()
      try require(app.navigationBars["Side chat"], "/btw did not open the side chat.")
      try require(any("side.question"), "The question was not asked.")
      app.buttons["Close"].firstMatch.tap()

      app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
      relaunch()
      try open(chat: chat)
      try choose("Nebenchat")
      try require(app.navigationBars["Nebenchat"], "The side chat did not open.")
      settle(1)
      screenshotInBothAppearances("side chat german largest text")
    } catch {
      try await node.setProvider(.codex, isOn: false)
      throw error
    }
    try await node.setProvider(.codex, isOn: false)
  }

  func testAPageWritesOnlyWhatTheReaderConfirms() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("A page that asks", "[page]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let web = app.webViews.firstMatch
    let short = web.buttons["Choose B"]
    try require(short, "The page is missing.")
    let written = any("page.ask.text")
    let send = app.buttons["page.ask.send"].firstMatch

    short.tap()
    try require(written, "Nothing was asked.")
    XCTAssertEqual(written.label, "Option B, with notes")
    XCTAssertTrue(any("page.ask.caption").label.contains("20 characters"))
    XCTAssertFalse(replies(containing: "Option B").firstMatch.exists)
    settle(1)
    screenshotInBothAppearances("page asks")
    app.buttons["page.ask.cancel"].firstMatch.tap()
    try require(
      web.staticTexts["The page heard: You cancelled the message."], "The page was not told.")
    // Asking again at once gets nothing.
    short.tap()
    try require(
      web.staticTexts["The page heard: You cancelled the last message. Try again in a moment."],
      "The page may ask again at once.")
    XCTAssertFalse(written.exists)

    // From the full size, all of a long text has to be seen first.
    app.buttons["thread.page.open"].firstMatch.tap()
    try require(app.buttons["thread.page.share"], "The page did not open.")
    try require(web.buttons["Choose all"], "The page is missing over the chat.")
    web.buttons["Choose all"].tap()
    try require(written, "Nothing was asked over the page.")
    settle(2)
    XCTAssertFalse(send.isEnabled, "It can be sent unread.")
    screenshotInBothAppearances("page asks long")
    for _ in 0..<6 where !send.isEnabled { app.swipeUp() }
    try waitUntil(send, "stays off after all was read") { $0.isEnabled }
    send.tap()
    try require(web.staticTexts["The page heard: sent"], "The page was not told that it went.")
    app.buttons["Close"].firstMatch.tap()
    let sent = app.descendants(matching: .any).matching(
      NSPredicate(format: "identifier == 'thread.user' AND label CONTAINS 'Option 20'"))
    try require(sent.firstMatch, "The message is not in the chat.", within: 60)

    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"] + Self.largestText
    relaunch()
    try open(chat: chat)
    try require(app.collectionViews["thread.timeline"], "The chat is missing in German.")
    settle(2)
    for _ in 0..<12 where !(short.exists && short.isHittable) { app.swipeDown() }
    settle(1)
    screenshot("page in place german largest text")
    short.tap()
    try require(written, "Nothing was asked in German.")
    settle(1)
    screenshotInBothAppearances("page asks german largest text")
  }
}
