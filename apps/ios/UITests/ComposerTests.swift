import XCTest

/// Writing in a chat, against a real node.
@MainActor final class ComposerTests: UITestCase {
  func testSendsAndFollowsTheReply() async throws {
    _ = try await openChat("Compose")
    XCTAssertFalse(app.buttons["composer.send"].isEnabled, "An empty message can be sent.")
    screenshotInBothAppearances("composer empty")

    let question = unique("What is this") + askForStream
    type(question)
    try waitUntil(app.buttons["composer.send"], "is not enabled") { $0.isEnabled }
    screenshotInBothAppearances("composer typed")
    app.buttons["composer.send"].tap()
    try require(sent(containing: question).firstMatch, "The message is not in the chat.")
    try waitUntil(field, "still holds the message") { self.text(of: $0).isEmpty }
    try require(streamEnd, "The reply never ended.")
    screenshot("composer after a reply")
  }

  func testQueuesEditsRemovesAndStopsWhileATurnRuns() async throws {
    let node = try await openChat("Queue")
    try await node.send("[stream 600]", to: chat)
    let stop = app.buttons["composer.stop"]
    try require(stop, "A running turn has no stop button.")

    let first = unique("First")
    try send(first)
    try require(queueRows.firstMatch, "The message did not queue.")
    try send(unique("Second"))
    try waitUntil(queueRows.element(boundBy: 1), "never appeared") { $0.exists }
    try waitUntil(app.buttons.matching(identifier: "composer.queue.edit").firstMatch, "cannot be edited") {
      $0.isEnabled
    }
    screenshotInBothAppearances("composer queue")

    app.buttons.matching(identifier: "composer.queue.edit").firstMatch.tap()
    try waitUntil(field, "does not hold the queued message") { self.text(of: $0) == first }
    screenshot("composer editing a queued message")
    type(" changed")
    app.buttons["composer.send"].tap()
    let changed = queueRows.matching(NSPredicate(format: "label CONTAINS %@", first + " changed"))
    let changedText = app.staticTexts[first + " changed"]
    XCTAssertTrue(
      changedText.waitForExistence(timeout: 15) || changed.firstMatch.exists,
      "The change did not reach the queue.")

    app.buttons["composer.queue.pause"].tap()
    try require(app.buttons["Resume queued messages"], "The queue did not pause.")
    app.buttons.matching(identifier: "composer.queue.remove").firstMatch.tap()
    try waitUntil(queueRows.element(boundBy: 1), "was not removed") { !$0.exists }
    app.buttons.matching(identifier: "composer.queue.remove").firstMatch.tap()
    try waitUntil(queueRows.firstMatch, "was not removed") { !$0.exists }

    stop.tap()
    try waitUntil(stop, "is still there") { !$0.exists }
    try require(app.buttons["composer.send"], "There is no send button after the stop.")
  }

  func testSteersAQueuedMessage() async throws {
    let node = try await openChat("Steer")
    try await node.send("[stream 600]", to: chat)
    try require(app.buttons["composer.stop"], "The turn never started.")
    let message = unique("Now")
    try send(message)
    let steer = app.buttons.matching(identifier: "composer.queue.steer").firstMatch
    // The row comes in as the field empties, which moves it.
    var frame = CGRect.null
    try waitUntil(steer, "cannot be pressed") {
      guard $0.exists, $0.isEnabled else { return false }
      defer { frame = $0.frame }
      return $0.frame == frame
    }
    steer.tap()
    try require(sent(containing: message).firstMatch, "The message did not go out.")
    try waitUntil(queueRows.firstMatch, "is still queued") { !$0.exists }
  }

  func testChangesTheModelItsTuningAndAccess() async throws {
    _ = try await openChat("Models")
    let pill = app.buttons["composer.model"]
    pill.tap()
    let row = app.buttons.matching(identifier: "composer.models.row")
      .matching(NSPredicate(format: "label CONTAINS 'GPT-5.4'")).firstMatch
    try require(row, "The picker does not list the model.")
    screenshotInBothAppearances("composer models")
    row.tap()
    try waitUntil(pill, "does not show the model") { $0.label.contains("GPT-5.4") }
    if !app.otherElements["composer.dial"].waitForExistence(timeout: 5) { pill.tap() }
    let dial = app.descendants(matching: .any).matching(identifier: "composer.dial").firstMatch
    try require(dial, "The model has no dial.")
    screenshotInBothAppearances("composer dial")
    dial.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
    try waitUntil(dial, "did not move") { $0.value as? String == "Extra High" }
    screenshot("composer dial at its end")
    let search = app.textFields["composer.models.search"]
    search.tap()
    search.typeText("opus")
    try waitUntil(app.buttons.matching(identifier: "composer.models.row").element(boundBy: 1), "is still listed") {
      !$0.exists
    }
    screenshot("composer model search")
    closePopover()

    app.buttons["composer.controls"].tap()
    let access = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Supervised'"))
      .firstMatch
    try require(access, "The menu does not offer supervised access.")
    screenshotInBothAppearances("composer controls")
    access.tap()
    if access.exists { closePopover() }
    try waitUntil(app.buttons["composer.controls"], "does not show the access") {
      ($0.value as? String)?.contains("Supervised") == true
    }
  }

  func testSuggestsCommandsAndFiles() async throws {
    _ = try await openChat("Suggest")
    type("/")
    let suggestion = app.buttons.matching(identifier: "composer.suggestion")
    try require(suggestion.firstMatch, "A slash suggests nothing.")
    screenshotInBothAppearances("composer commands")
    type("summ")
    let command = suggestion.matching(NSPredicate(format: "label CONTAINS 'summarize'")).firstMatch
    try require(command, "The agent's command is not offered.")
    command.tap()
    try waitUntil(field, "does not hold the command") {
      self.text(of: $0).hasPrefix("/summarize")
    }

    type("@READ")
    let file = suggestion.matching(NSPredicate(format: "label CONTAINS 'README.md'")).firstMatch
    try require(file, "The project's file is not offered.")
    screenshot("composer files")
    file.tap()
    try waitUntil(suggestion.firstMatch, "is still there") { !$0.exists }
    screenshotInBothAppearances("composer chip")
  }

  func testAttachesFilesAndSendsThem() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let notes = folder.appending(path: "notes.txt")
    try Data("Some notes.\n".utf8).write(to: notes)
    let picture = folder.appending(path: "picture.png")
    let image = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).image {
      UIColor.systemTeal.setFill()
      $0.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
      UIColor.systemOrange.setFill()
      $0.fill(CGRect(x: 100, y: 50, width: 100, height: 100))
    }
    try XCTUnwrap(image.pngData()).write(to: picture)
    app.launchEnvironment["RYCO_PICKED_FILES"] = "\(notes.path)\n\(picture.path)"
    _ = try await openChat("Attach")

    app.buttons["composer.attach"].tap()
    let files = app.buttons["Choose Files"]
    try require(files, "The attach menu did not open.")
    screenshotInBothAppearances("composer attach menu")
    files.tap()
    let remove = app.buttons.matching(identifier: "composer.attachment.remove")
    try waitUntil(remove.element(boundBy: 1), "is missing") { $0.exists }
    try require(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Uploaded'")).firstMatch,
      "The file did not upload.")
    screenshotInBothAppearances("composer attachments")
    app.buttons["Remove picture.png"].tap()
    try waitUntil(remove.element(boundBy: 1), "was not removed") { !$0.exists }

    let message = unique("Read this") + askForStream
    try send(message)
    try waitUntil(remove.firstMatch, "stayed after the send") { !$0.exists }
    try require(sent(containing: message).firstMatch, "The message is not in the chat.")
    try require(streamEnd, "The machine did not take the file.")
  }

  func testASendWaitsForFilesThatAreStillBeingCopied() async throws {
    let picture = FileManager.default.temporaryDirectory.appending(path: "slow-picture.png")
    let image = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 800)).image {
      UIColor.systemTeal.setFill()
      $0.fill(CGRect(x: 0, y: 0, width: 1200, height: 800))
      UIColor.systemOrange.setFill()
      $0.fill(CGRect(x: 400, y: 200, width: 400, height: 400))
    }
    try XCTUnwrap(image.pngData()).write(to: picture)
    app.launchEnvironment["RYCO_PICKED_FILES"] = picture.path
    app.launchEnvironment["RYCO_SLOW_COPY"] = "12"
    _ = try await openChat("Slow copy")
    app.buttons["composer.attach"].tap()
    let files = app.buttons["Choose Files"]
    try require(files, "The attach menu did not open.")
    files.tap()
    let remove = app.buttons["Remove slow-picture.png"]
    try require(remove, "A file that is being copied does not show.", within: 5)
    XCTAssertGreaterThanOrEqual(remove.frame.width, 44)
    XCTAssertGreaterThanOrEqual(remove.frame.height, 44)
    let message = unique("With a file") + askForStream
    type(message)
    let send = app.buttons["composer.send"]
    XCTAssertFalse(send.isEnabled, "The message could leave without its file.")
    try require(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Adding'")).firstMatch,
      "Nothing says what the send waits for.", within: 5)
    screenshotInBothAppearances("composer pending attachment")
    try waitUntil(send, "did not become enabled") { $0.isEnabled }
    send.tap()
    try waitUntil(remove, "stayed after the send") { !$0.exists }
    try require(sent(containing: message).firstMatch, "The message is not in the chat.")
    let tile = app.descendants(matching: .any)["thread.attachment"].firstMatch
    try require(tile, "The message left without its file.")
    try waitUntil(tile, "did not load its preview") { ($0.value as? String) == "Loaded" }
    try require(streamEnd, "The machine did not take the file.")
    let timeline = app.descendants(matching: .any)["thread.timeline"].firstMatch
    timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(
      forDuration: 0.05,
      thenDragTo: timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
    screenshotInBothAppearances("image tile")
  }

  func testShrinksWhileTheReaderScrollsBack() async throws {
    _ = try await openChat("Shrink", "[long 40]")
    app.swipeDown()
    let bubble = app.buttons["composer.bubble"]
    try waitUntil(bubble, "did not appear") { $0.exists && $0.isHittable }
    screenshotInBothAppearances("composer shrunk")
    bubble.tap()
    try waitUntil(field, "did not come back") { $0.exists && $0.isHittable }
    try require(app.keyboards.firstMatch, "The field is not ready to write in.")
  }

  func testKeepsAMessageWhileTheNodeIsGone() async throws {
    let node = try await openChat("Offline")
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    let message = unique("Later") + askForStream
    type(message)
    try waitUntil(
      app.staticTexts.matching(
        NSPredicate(format: "identifier IN {'composer.note', 'composer.blocked'}")
      ).firstMatch, "does not say that the machine is away", within: 60
    ) { $0.exists }
    screenshotInBothAppearances("composer offline")
    let button = app.buttons["composer.send"]
    if button.isEnabled { button.tap() }
    try await node.setOnline(true)
    if text(of: field).contains(message) {
      try waitUntil(button, "is not enabled again", within: 60) { $0.isEnabled }
      button.tap()
    }
    try require(
      streamEnd, "The message never got a reply.", within: 60)
    XCTAssertEqual(sent(containing: message).count, 1, "The message was sent twice.")
  }

  func testSaysThatStoredDraftsAndMessagesCannotBeRead() async throws {
    try await changeCore(of: ScratchNode(), with: Self.unreadableStorage)
    _ = try await openChat("Unreadable")
    let problem = app.staticTexts["composer.storage"]
    try require(problem, "Nothing says that the drafts are missing.")
    XCTAssertTrue(problem.label.hasPrefix("Your drafts and waiting messages"), problem.label)
    screenshotInBothAppearances("composer unreadable storage")
    // Nothing but a word of warning: a message goes out all the same.
    let message = unique("Meanwhile")
    try send(message)
    try require(sent(containing: message).firstMatch, "The message is not in the chat.")
    XCTAssertTrue(problem.exists, "The warning went away unread.")

    XCUIDevice.shared.press(.home)
    app.activate()
    XCTAssertTrue(problem.waitForNonExistence(timeout: 20), "The storage answers again.")
  }

  /// The app's storage does not answer for what the composer keeps, until the app was away once.
  private static let unreadableStorage = """
    (() => {
      const host = globalThis.__rycoHost;
      const core = globalThis.__rycoCore;
      const { callService } = host;
      const { receive } = core;
      let fails = true;
      host.callService = (id, name, payload) => {
        const isStored = /ryco\\.(composer\\.drafts|threadOutbox)/.test(payload);
        if (!fails || name !== "storage.get" || !isStored) return callService(id, name, payload);
        const answer = { type: "service-error", id, message: "The storage does not answer." };
        Promise.resolve().then(() => receive(JSON.stringify(answer)));
      };
      core.receive = (json) => {
        const { type, name, payload } = JSON.parse(json);
        if (type === "signal" && name === "app-phase" && payload.phase !== "active") fails = false;
        receive(json);
      };
    })();
    """

  /// The scratch node's agent cannot forget turns, so this only gets as far as being told that.
  func testOffersToEditFromAnEarlierMessage() async throws {
    _ = try await openChat("Rewind")
    let edit = app.buttons["Edit from here"]
    try require(edit, "The message cannot be edited.")
    edit.tap()
    try require(app.alerts["Edit from here?"], "It did not ask how far to go back.")
    app.alerts.buttons.firstMatch.tap()
    let refusal = app.buttons["core.notice"]
    try require(refusal, "The refusal went unnoticed.")
    XCTAssertTrue(refusal.label.contains("Could not go back"), refusal.label)
    screenshotInBothAppearances("failure notice")
    refusal.tap()
    XCTAssertTrue(refusal.waitForNonExistence(timeout: 5), "The notice stayed.")
    XCTAssertEqual(text(of: field), "")
  }

  func testTypingKeepsUp() async throws {
    _ = try await openChat("Typing")
    let text = String(repeating: "the quick brown fox jumps ", count: 12)
    field.tap()
    let start = Date.now
    field.typeText(text)
    let elapsed = Date.now.timeIntervalSince(start)
    XCTAssertEqual(self.text(of: field), text, "Characters were lost or changed.")
    let note = XCTAttachment(
      string: "\(text.count) characters in \(String(format: "%.2f", elapsed)) s")
    note.name = "typing"
    note.lifetime = .keepAlways
    add(note)
    screenshotInBothAppearances("composer at its full height")

    // What was typed is there after the app was ended.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    relaunch()
    try open(chat: chat)
    try waitUntil(field, "lost the draft") { self.text(of: $0) == text }
  }

  // MARK: Helpers

  private var chat = ""
  private var field: XCUIElement { app.textViews["composer.text"] }
  private var queueRows: XCUIElementQuery {
    app.descendants(matching: .any).matching(identifier: "composer.queue.row")
  }

  private func openChat(_ title: String, _ prompt: String = "Say hello") async throws -> ScratchNode {
    let node = try ScratchNode()
    chat = try await node.startChat(title, prompt)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(field, "The chat has no composer.")
    try waitUntil(app.buttons["composer.model"], "is not enabled") { $0.exists && $0.isEnabled }
    return node
  }

  private func unique(_ text: String) -> String { "\(text) \(UUID().uuidString.prefix(6))" }

  private func type(_ text: String) {
    if !field.hasFocus { field.tap() }
    field.typeText(text)
  }

  private func send(_ text: String) throws {
    type(text)
    let button = app.buttons["composer.send"]
    try waitUntil(button, "is not enabled") { $0.exists && $0.isEnabled }
    let frame = button.frame
    button.tap()
    // Typed text hides the simulator's keyboard, and the next touch brings it back: the button may
    // move out from under that touch.
    var mayHaveMissed = true
    try waitUntil(field, "still holds the message") {
      if self.text(of: $0).isEmpty { return true }
      if mayHaveMissed, button.exists, button.isEnabled, button.frame != frame {
        mayHaveMissed = false
        button.tap()
      }
      return false
    }
  }

  /// An empty field answers with its placeholder.
  private func text(of field: XCUIElement) -> String {
    let value = field.value as? String ?? ""
    return value == field.placeholderValue ? "" : value
  }

  private func closePopover() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
  }

  /// Asks the agent for a reply that no chat starts with.
  private let askForStream = " [stream 3]"
  private var streamEnd: XCUIElement { replies(containing: "End of the stream").firstMatch }

  private func waitUntil(
    _ element: XCUIElement, _ problem: String, within limit: TimeInterval = 20,
    _ condition: @escaping (XCUIElement) -> Bool
  ) throws {
    let deadline = Date.now.addingTimeInterval(limit)
    while !condition(element) {
      if Date.now > deadline {
        screenshot("failure")
        throw Missing(errorDescription: "\(element) \(problem).")
      }
      RunLoop.current.run(until: .now.addingTimeInterval(0.2))
    }
  }
}
