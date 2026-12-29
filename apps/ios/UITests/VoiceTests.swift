import XCTest

/// Dictating, having a reply read aloud, and code that wraps. The phone's ears are a script
/// (`App/Voice/ScriptedVoice.swift`), and the voice is silent, except where a test wants the real one.
@MainActor final class VoiceTests: UITestCase {
  func testDictatesBehindWhatWasTyped() async throws {
    _ = try await openChat(hearing: "hear the bill\nwait 1\nfinal the build\nwait 60\nlast  and test it.")
    XCTAssertTrue(mic.isHittable)
    let send = app.buttons["composer.send"]
    XCTAssertLessThanOrEqual(mic.frame.maxX, send.frame.minX, "The microphone is not left of the send button.")
    screenshotInBothAppearances("dictation idle")

    field.tap()
    field.typeText("Fix")
    mic.tap()
    try require(finish, "The controls did not change.")
    try waitUntil(field, "never showed the words") { self.text(of: $0) == "Fix the build" }
    screenshotInBothAppearances("dictation listening")
    finish.tap()
    try waitUntil(field, "lost the last words") {
      self.text(of: $0) == "Fix the build and test it."
    }
    try require(mic, "The controls did not come back.")
    try waitUntil(send, "is not enabled") { $0.isEnabled }
    screenshot("dictation done")
    try tapSend()
    try require(
      sent(containing: "Fix the build and test it.").firstMatch, "It was not sent.")
  }

  func testCancellingGivesTheTextBack() async throws {
    _ = try await openChat(hearing: "hear something else entirely\nwait 60")
    field.tap()
    field.typeText("Fix the build")
    mic.tap()
    try waitUntil(field, "never showed the words") { self.text(of: $0).contains("entirely") }
    app.buttons["composer.dictate.cancel"].tap()
    try waitUntil(field, "kept the words") { self.text(of: $0) == "Fix the build" }
    try require(mic, "The controls did not come back.")
  }

  func testTypingEndsIt() async throws {
    _ = try await openChat(hearing: "hear Fix the\nwait 3\nhear Fix the build\nwait 60")
    field.tap()
    mic.tap()
    try waitUntil(field, "never showed the words") { self.text(of: $0) == "Fix the" }
    field.typeText(" door")
    try require(mic, "Typing did not end it.")
    try await Task.sleep(for: .seconds(4))
    XCTAssertEqual(text(of: field), "Fix the door")
  }

  func testACallAndLeavingTheAppKeepTheWords() async throws {
    _ = try await openChat(hearing: "hear Fix the build\nwait 2\ncall")
    mic.tap()
    try waitUntil(field, "never showed the words") { self.text(of: $0) == "Fix the build" }
    try require(mic, "The call did not end it.")
    XCTAssertEqual(text(of: field), "Fix the build")
    XCTAssertFalse(notice.exists, "A call is not an error.")

    mic.tap()
    try waitUntil(field, "never showed the words") {
      self.text(of: $0) == "Fix the build Fix the build"
    }
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    app.activate()
    try require(mic, "Leaving the app did not end it.")
    XCTAssertEqual(text(of: field), "Fix the build Fix the build")
  }

  func testSaysWhyItCannotAndHowToChangeIt() async throws {
    _ = try await openChat(hearing: "refused")
    mic.tap()
    try require(notice, "A refused permission went unnoticed.")
    XCTAssertTrue(app.buttons["composer.dictate.settings"].isHittable)
    screenshotInBothAppearances("dictation refused")
    app.buttons["composer.dictate.dismiss"].tap()
    XCTAssertTrue(notice.waitForNonExistence(timeout: 10), "The notice cannot be dismissed.")
    XCTAssertTrue(mic.isHittable)
  }

  func testRefusesALanguageThePhoneDoesNotKnow() async throws {
    _ = try await openChat(hearing: "languages ja-JP")
    mic.tap()
    try require(notice, "It said nothing about the language.")
    XCTAssertFalse(app.buttons["composer.dictate.settings"].exists)
    XCTAssertEqual(text(of: field), "")
    screenshotInBothAppearances("dictation language")
  }

  func testLargestTextAndGerman() async throws {
    _ = try await openChat(
      hearing: "languages de-DE\nhear die Tests laufen wieder\nwait 60", language: "de", largest: true)
    screenshotInBothAppearances("largest idle")
    mic.tap()
    try waitUntil(field, "never showed the words") { self.text(of: $0).contains("wieder") }
    screenshotInBothAppearances("largest dictation")
    app.buttons["composer.dictate.cancel"].tap()
    try require(mic, "The controls did not come back.")
    // A reader at this size has long replies: the button is at the end of the last one.
    let read = app.buttons["thread.readAloud"].firstMatch
    try require(read, "The reply has no button.")
    read.tap()
    try require(bar, "The player is missing.")
    XCTAssertTrue(app.buttons["reader.stop"].isHittable)
    XCTAssertLessThanOrEqual(bar.frame.maxY, field.frame.minY)
    screenshotInBothAppearances("largest player")
  }

  func testLargestTextRefused() async throws {
    _ = try await openChat(hearing: "languages ja-JP", language: "de", largest: true)
    mic.tap()
    try require(notice, "It said nothing about the language.")
    let screen = app.windows.firstMatch.frame
    XCTAssertGreaterThan(notice.frame.minY, screen.height * 0.3, "The notice covers the chat.")
    XCTAssertLessThanOrEqual(notice.frame.maxY, field.frame.minY)
    XCTAssertTrue(app.buttons["composer.dictate.dismiss"].isHittable)
    screenshotInBothAppearances("largest language")
  }

  func testReadsAReplyAloud() async throws {
    let node = try await openChat(prompt: "[long 12]")
    try await node.send("[speech]", to: chat)
    try require(replies(containing: "Der Fehler ist behoben").firstMatch, "The reply is missing.")
    let read = app.buttons.matching(identifier: "thread.readAloud")
    // The last one: every finished reply has it.
    let last = read.element(boundBy: read.count - 1)
    try waitUntil(last, "cannot be tapped") { $0.exists && $0.isHittable }
    let copy = app.buttons.matching(identifier: "thread.copy").element(
      boundBy: app.buttons.matching(identifier: "thread.copy").count - 1)
    XCTAssertGreaterThanOrEqual(
      last.frame.midX - copy.frame.midX, 44, "The touch areas of the two buttons overlap.")
    last.tap()
    try require(bar, "The player is missing.")
    screenshotInBothAppearances("reader speaking")

    // Scrolling away takes nothing from it, and a tap on it goes back.
    app.collectionViews["thread.timeline"].swipeDown(velocity: .fast)
    app.collectionViews["thread.timeline"].swipeDown(velocity: .fast)
    XCTAssertTrue(bar.exists, "Scrolling ended it.")
    app.buttons["reader.pause"].tap()
    try require(app.buttons["reader.resume"], "It did not pause.")
    screenshotInBothAppearances("reader paused")

    app.buttons["reader.speed"].tap()
    let faster = app.buttons["1.5×"].firstMatch
    try require(faster, "The speeds are missing.")
    screenshot("reader speeds")
    faster.tap()
    try waitUntil(app.buttons["reader.speed"], "does not show the speed") {
      $0.value as? String == "1.5×"
    }
    app.buttons["reader.resume"].tap()
    try require(app.buttons["reader.pause"], "It did not go on.")

    // As when the phone is locked: it waits there, paused.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    app.activate()
    try require(app.buttons["reader.resume"], "It did not pause in the background.")

    app.buttons["reader.stop"].tap()
    XCTAssertTrue(bar.waitForNonExistence(timeout: 10), "It did not stop.")
  }

  func testStopsWithItsChatAndStartsFromTheMenu() async throws {
    _ = try await openChat(prompt: "[speech]")
    app.buttons["thread.menu"].tap()
    let item = app.buttons["Read last reply aloud"].firstMatch
    try require(item, "The menu does not offer it.")
    screenshotInBothAppearances("reader menu")
    item.tap()
    try require(bar, "The player is missing.")
    app.navigationBars.buttons.firstMatch.tap()
    try open(chat: chat)
    try require(mic, "The chat did not open again.")
    XCTAssertFalse(bar.exists, "It went on without its chat.")
  }

  /// The one test with the simulator's own synthesizer: it starts, and says when it is done.
  func testThePhonesOwnVoiceComesToAnEnd() async throws {
    _ = try await openChat(prompt: "[steps]", silent: false)
    let read = app.buttons["thread.readAloud"].firstMatch
    try require(read, "The reply has no button.")
    read.tap()
    try require(bar, "The player is missing.")
    XCTAssertTrue(bar.waitForNonExistence(timeout: 60), "It never finished.")
  }

  func testLongLinesOfCodeScrollOrWrap() async throws {
    let node = try await openChat(prompt: "[long 12]")
    try await node.send("[speech]", to: chat)
    let reply = replies(containing: "restored it from the last commit").firstMatch
    try require(reply, "The reply is missing.")
    let code = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'describeEverythingThatHappened'")).firstMatch
    try require(code, "The code is missing.")
    screenshotInBothAppearances("code scrolling")
    let height = code.frame.height
    let before = code.screenshot().pngRepresentation
    code.swipeLeft()
    XCTAssertNotEqual(code.screenshot().pngRepresentation, before, "The code does not scroll.")
    screenshot("code scrolled sideways")

    // A drag up or down that starts on the code still moves the chat.
    let top = reply.frame.minY
    let start = code.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.5))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(.init(dx: 0, dy: 150)), withVelocity: .slow,
      thenHoldForDuration: 0.1)
    XCTAssertGreaterThan(reply.frame.minY, top, "The code holds the chat still.")

    app.navigationBars.buttons.firstMatch.tap()
    try require(app.tabBars.buttons["Settings"], "The tabs are missing.")
    app.tabBars.buttons["Settings"].tap()
    let page = app.buttons["settings.appearance"].firstMatch
    try require(page, "The settings are missing.")
    page.tap()
    let row = app.switches["settings.wrap-code"].firstMatch
    for _ in 0..<12 where !(row.exists && row.isHittable) { app.swipeUp(velocity: .slow) }
    try require(row, "The setting is missing.")
    // The row is a switch that has the one to tap in it.
    row.switches.firstMatch.exists ? row.switches.firstMatch.tap() : row.tap()
    try waitUntil(row, "did not change") { $0.value as? String == "1" }
    screenshotInBothAppearances("code setting")
    app.navigationBars.buttons.firstMatch.tap()
    try require(app.tabBars.buttons["tab.Chats"], "The tabs are missing.")
    app.tabBars.buttons["tab.Chats"].tap()
    try open(chat: chat)
    try require(code, "The code is missing.")
    screenshotInBothAppearances("code wrapped")
    XCTAssertGreaterThan(code.frame.height, height + 20, "The code did not wrap.")
  }

  // MARK: Helpers

  private var chat = ""
  private var field: XCUIElement { app.textViews["composer.text"] }
  private var mic: XCUIElement { app.buttons["composer.dictate"] }
  private var finish: XCUIElement { app.buttons["composer.dictate.finish"] }
  private var notice: XCUIElement { any("composer.dictate.error") }
  private var bar: XCUIElement { any("reader.bar") }

  private func any(_ id: String) -> XCUIElement {
    app.descendants(matching: .any)[id].firstMatch
  }

  private func openChat(
    hearing script: String? = nil, prompt: String = "[speech]", silent: Bool = true,
    language: String = "en", largest: Bool = false
  ) async throws -> ScratchNode {
    let node = try ScratchNode()
    chat = try await node.startChat("Voice", prompt)
    app.launchEnvironment["RYCO_DICTATION"] = script
    if silent { app.launchEnvironment["RYCO_SILENT_VOICE"] = "1" }
    launchFresh(
      pairingLink: try await node.pairingLink(), language: language,
      arguments: largest
        ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : [])
    try open(chat: chat)
    try require(field, "The chat has no composer.")
    try waitUntil(app.buttons["composer.model"], "is not enabled") { $0.exists && $0.isEnabled }
    return node
  }
}
