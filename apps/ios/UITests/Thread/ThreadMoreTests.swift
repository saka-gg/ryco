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
}
