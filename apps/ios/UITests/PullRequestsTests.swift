import XCTest

/// The Pull requests tab against a node whose `gh` is `scripts/scratchForge.ts`. The node is shared,
/// so every test that changes something has a pull request of its own.
@MainActor final class PullRequestsTests: ForgeTestCase {
  func testListsAndFilters() async throws {
    try await openList()
    for title in ["Needs your review", "Yours", "Others"] {
      try require(app.staticTexts[title].firstMatch, "The section \(title) is missing.", within: 60)
    }
    screenshotInBothAppearances("list")
    XCTAssertTrue(row(51).label.contains("Filter the invoice list by status"), row(51).label)

    chip("To review").tap()
    try require(row(51), "The one to review is missing.")
    try waitUntil(row(54), "is listed without a request") { !$0.exists }
    screenshot("needs my review")
    chip("All open").tap()
    try require(row(54), "The whole list did not come back.")

    app.buttons["pullrequests.filters"].tap()
    let failing = app.switches["pullrequests.filter.failing"]
    try require(failing, "The filters did not open.")
    screenshotInBothAppearances("filters")
    failing.switches.firstMatch.tap()
    app.buttons["shell.done"].tap()
    try require(row(52), "The one with failed checks is missing.")
    try waitUntil(row(51), "is listed though its checks passed") { !$0.exists }
    screenshot("failing checks")

    app.buttons["pullrequests.filters"].tap()
    try require(app.buttons["pullrequests.filter.reset"], "The filters did not open.")
    app.buttons["pullrequests.filter.reset"].tap()
    app.buttons["pullrequests.filter.state.merged"].tap()
    app.buttons["shell.done"].tap()
    try require(row(41), "The merged one is missing.")
    try waitUntil(row(51), "is listed as merged") { !$0.exists }
    // Hundreds of them.
    let list = app.scrollViews["pullrequests.list"]
    for _ in 0..<6 { list.swipeUp(velocity: .fast) }
    screenshot("merged")

    app.buttons["pullrequests.filters"].tap()
    try require(app.buttons["pullrequests.filter.reset"], "The filters did not open.")
    app.buttons["pullrequests.filter.reset"].tap()
    app.buttons["shell.done"].tap()
    app.buttons["pullrequests.search"].tap()
    let search = app.textFields["pullrequests.search.field"]
    try require(search, "The search did not open.")
    search.typeText("voucher")
    try require(row(57), "The search found nothing.")
    try waitUntil(row(51), "matches the search") { !$0.exists }
    screenshot("search")
    app.buttons["pullrequests.search.cancel"].tap()
    try require(row(51), "The list did not come back.")
  }

  func testShowsOne() async throws {
    try await openList()
    try open(51)
    XCTAssertEqual(
      app.staticTexts["pullrequest.title"].label, "Filter the invoice list by status")
    try waitUntil(element("pullrequest.checks"), "does not say that the checks passed") {
      $0.exists && $0.label.contains("2 ")
    }
    screenshotInBothAppearances("detail")
    let thread = element("pullrequest.thread")
    try reach(thread)
    screenshotInBothAppearances("review thread")

    chip("Checks").tap()
    try require(app.staticTexts["Unit tests"].firstMatch, "The checks are missing.")
    screenshot("checks")
    chip("Commits").tap()
    screenshot("commits")
    chip("Files").tap()
    let file = app.buttons["pullrequest.file.src/invoices/filter.ts"]
    try reach(file)
    screenshotInBothAppearances("files")
    file.tap()
    try require(element("pullrequest.file"), "The file did not open.")
    screenshot("file")
    app.navigationBars.buttons.firstMatch.tap()
    try require(element("pullrequest.detail"), "The pull request did not come back.")
  }

  func testCapturesATaskFromIt() async throws {
    try await openList()
    try open(51)
    app.buttons["pullrequest.menu"].firstMatch.tap()
    let add = app.buttons["pullrequest.add-task"].firstMatch
    try require(add, "The menu does not offer it.")
    add.tap()
    let link = app.staticTexts["tasks.capture.link"]
    try require(link, "It does not say what it links to.")
    XCTAssertTrue(link.label.contains("#51"), link.label)
    let task = unique("Read this again")
    let title = app.descendants(matching: .any).matching(identifier: "tasks.capture.title").firstMatch
    title.typeText(task)
    screenshotInBothAppearances("capture a task")
    app.buttons["tasks.capture.details"].tap()
    let name = app.descendants(matching: .any).matching(identifier: "task.title").firstMatch
    try waitUntil(name, "does not show the task") { $0.exists && $0.value as? String == task }
    let linked = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS '#51'")).firstMatch
    try require(linked, "The task does not link to it.")
    screenshot("task of a pull request")
  }

  func testCommentsAndAnswersAThread() async throws {
    try await openList()
    try open(51)
    let prompt = app.buttons["pullrequest.comment"]
    try reach(prompt)
    prompt.tap()
    let text = element("pullrequest.sheet.text")
    try require(text, "The form did not open.")
    let submit = app.buttons["pullrequest.sheet.submit"]
    XCTAssertFalse(submit.isEnabled, "An empty comment can be sent.")
    let comment = "From the phone \(UUID().uuidString.prefix(8))"
    text.typeText(comment)
    try waitUntil(submit, "is not enabled") { $0.isEnabled }
    XCTAssertFalse(shows(comment), "The comment was sent before its button was tapped.")
    screenshotInBothAppearances("comment")
    submit.tap()
    try waitUntil(text, "did not close", within: 40) { !$0.exists }
    screenshot("commented")
    try reach(said(comment))

    let reply = app.buttons["pullrequest.thread.reply"]
    try reach(reply)
    reply.tap()
    try require(text, "The reply did not open.")
    let answer = "Agreed \(UUID().uuidString.prefix(8))"
    text.typeText(answer)
    try waitUntil(submit, "is not enabled") { $0.isEnabled }
    screenshot("reply")
    submit.tap()
    try waitUntil(text, "did not close", within: 40) { !$0.exists }
    try reach(said(answer))

    let resolve = app.buttons["pullrequest.thread.resolve"]
    try reach(resolve)
    XCTAssertEqual(resolve.label, "Resolve")

    // It is resolved at the tap, and open again once the host has refused.
    try await node.setForge("resolve", .late(4))
    resolve.tap()
    let fold = app.buttons["pullrequest.thread.fold"]
    try waitUntil(fold, "does not show the thread as resolved at once", within: 3) {
      $0.exists && $0.label.contains("Resolved")
    }
    screenshot("resolving")
    try await node.setForge("resolve", .refused)
    try waitUntil(resolve, "never settled", within: 40) {
      $0.exists && $0.isEnabled && $0.label != "Resolve"
    }
    resolve.tap()
    let message = element("pullrequest.message")
    try waitUntil(message, "does not say that the thread is still resolved", within: 30) {
      $0.exists && $0.label.contains("server is busy")
    }
    XCTAssertNotEqual(resolve.label, "Resolve", "The thread shows what the host refused.")
    screenshotInBothAppearances("resolve refused")

    try await node.setForge("resolve", nil)
    try waitUntil(resolve, "stays disabled after the refusal", within: 40) {
      $0.exists && $0.isEnabled
    }
    resolve.tap()
    try waitUntil(resolve, "is not open again", within: 40) {
      $0.exists && $0.label == "Resolve"
    }
    try waitUntil(message, "still names the failure") {
      !$0.exists || !$0.label.contains("server is busy")
    }
  }

  func testMergesOnlyAfterItsForm() async throws {
    try await openList()
    try open(54)
    let merge = app.buttons["pullrequest.merge"]
    try waitUntil(merge, "is not offered", within: 40) { $0.exists && $0.isEnabled }
    merge.tap()
    let confirm = app.buttons["pullrequest.sheet.confirm"]
    try require(confirm, "Merging did not ask first.")
    screenshotInBothAppearances("merge")
    // Leaving it merges nothing.
    app.navigationBars.buttons["Cancel"].tap()
    try waitUntil(confirm, "did not close") { !$0.exists }
    XCTAssertTrue(element("pullrequest.state").label.contains("Open"))

    try waitUntil(merge, "is not offered again", within: 40) { $0.isHittable && $0.isEnabled }
    merge.tap()
    try require(confirm, "Merging did not ask the second time.")
    app.buttons["pullrequest.sheet.option.rebase"].tap()
    try waitUntil(confirm, "does not name the method") { $0.label.localizedCaseInsensitiveContains("rebase") }
    confirm.tap()
    try waitUntil(element("pullrequest.state"), "is not merged", within: 60) {
      $0.exists && $0.label.contains("Merged")
    }
    XCTAssertFalse(merge.exists, "A merged one can be merged.")
    screenshot("merged one")
  }

  func testApprovesAndReviewsAfterAskingAndUpdatesTheBranch() async throws {
    try await openList()
    try open(57)
    let approve = app.buttons["pullrequest.approve"]
    try waitUntil(approve, "is not offered", within: 40) { $0.exists && $0.isEnabled }
    approve.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Approving did not ask first.")
    screenshot("approve")
    alert.buttons["Cancel"].tap()
    try waitUntil(alert, "did not close") { !$0.exists }
    XCTAssertFalse(element("pullrequest.message").exists, "Leaving the question sent something.")
    approve.tap()
    try require(alert, "Approving did not ask the second time.")
    alert.buttons["Approve"].tap()
    try waitUntil(element("pullrequest.message"), "does not say that it is approved", within: 40) {
      $0.exists && $0.label.contains("Approved")
    }
    let review = app.buttons["pullrequest.review"]
    try waitUntil(review, "is not offered again", within: 40) { $0.exists && $0.isEnabled }

    review.tap()
    let changes = app.buttons["pullrequest.sheet.option.request_changes"]
    try require(changes, "The review did not open.")
    changes.tap()
    let text = element("pullrequest.sheet.text")
    text.tap()
    let summary = "Say which date \(UUID().uuidString.prefix(8))"
    text.typeText(summary)
    screenshotInBothAppearances("review")

    // It is kept for later as it is written.
    app.navigationBars.buttons["Cancel"].tap()
    try waitUntil(text, "did not close") { !$0.exists }
    app.buttons["pullrequest.review"].tap()
    try waitUntil(text, "lost what was written") {
      $0.exists && ($0.value as? String) == summary
    }
    let submit = app.buttons["pullrequest.sheet.submit"]
    try waitUntil(submit, "is not enabled") { $0.isEnabled }
    submit.tap()
    if alert.waitForExistence(timeout: 3) { alert.buttons.element(boundBy: 1).tap() }
    try waitUntil(text, "did not close", within: 40) { !$0.exists }
    try reach(said(summary))
    let verdict = NSPredicate(format: "label CONTAINS[c] 'requested changes'")
    XCTAssertTrue(
      app.descendants(matching: .any).matching(verdict).firstMatch.exists,
      "The review does not ask for changes.")
    screenshot("reviewed")

    let update = app.buttons["pullrequest.merge"]
    try waitUntil(update, "is not offered", within: 40) { $0.isEnabled }
    XCTAssertEqual(update.label, "Update branch")
    update.tap()
    try require(alert, "Updating did not ask first.")
    screenshot("update branch")
    alert.buttons.element(boundBy: 1).tap()
    try waitUntil(update, "still says that the branch is behind", within: 60) {
      !$0.exists || $0.label != "Update branch"
    }
    screenshot("updated branch")
  }

  func testEditsItsTitleAndLabels() async throws {
    try await openList()
    try open(53)
    let edit = app.buttons["pullrequest.edit"]
    try reach(edit)
    edit.tap()
    let title = element("pullrequest.sheet.title")
    try require(title, "The form did not open.")
    // Behind the last word.
    title.coordinate(withNormalizedOffset: .init(dx: 0.98, dy: 0.9)).tap()
    let more = " and in print \(UUID().uuidString.prefix(8))"
    title.typeText(more)
    screenshotInBothAppearances("edit")
    app.buttons["pullrequest.sheet.submit"].tap()
    try waitUntil(title, "did not close", within: 40) { !$0.exists }
    try waitUntil(app.staticTexts["pullrequest.title"], "is the old one", within: 40) {
      $0.exists && $0.label == "Receipts in the dark appearance\(more)"
    }

    let labels = element("pullrequest.labels")
    try reach(labels)
    labels.tap()
    let bug = app.buttons["pullrequest.sheet.pick.bug"]
    try require(bug, "The labels are missing.")
    bug.tap()
    try waitUntil(bug, "is not chosen") { $0.isSelected }
    screenshotInBothAppearances("labels")
    app.buttons["pullrequest.sheet.submit"].tap()
    try waitUntil(bug, "did not close", within: 40) { !$0.exists }
    try waitUntil(labels, "does not show the label", within: 40) { $0.label.contains("bug") }
  }

  func testRunsFailedChecksAgain() async throws {
    try await openList()
    try open(52)
    screenshot("failed checks")
    chip("Checks").tap()
    let rerun = app.buttons["pullrequest.rerun"]
    try reach(rerun)
    screenshotInBothAppearances("rerun")

    try await node.setForge("rerun", .refused)
    rerun.tap()
    try waitUntil(element("pullrequest.message"), "does not say what went wrong", within: 40) {
      $0.exists && $0.label.contains("server is busy")
    }
    try waitUntil(rerun, "is not offered again") { $0.exists && $0.isEnabled }
    screenshotInBothAppearances("rerun refused")
    try await node.setForge("rerun", nil)
    rerun.tap()
    // Nothing failed is left to run again.
    try waitUntil(rerun, "is still offered", within: 60) { !$0.exists }
    screenshot("running again")
  }

  func testKeepsTheListAndThePullRequestWhileTheMachineIsAway() async throws {
    try await openList()
    try open(54)
    try await setForgeOnline(false)
    try waitUntil(app.buttons["pullrequest.approve"], "can still be tapped", within: 60) {
      !$0.exists || !$0.isEnabled
    }
    screenshotInBothAppearances("offline detail")
    XCTAssertEqual(app.staticTexts["pullrequest.title"].label, "Update the image library")
    app.navigationBars.buttons.firstMatch.tap()
    try require(row(51), "The list went away with the machine.")
    screenshotInBothAppearances("offline list")
    relaunch()
    app.tabBars.buttons["Pull requests"].tap()
    // The app does not keep the machines' projects over a start yet: it must not say there are none.
    try require(app.staticTexts["No machine is connected"], "Nothing says why.", within: 60)
    screenshotInBothAppearances("offline list after a start")
    try await setForgeOnline(true)
    try open(54)
    try waitUntil(app.buttons["pullrequest.approve"], "does not come back", within: 90) {
      $0.exists && $0.isEnabled
    }
  }

  func testSaysWhyTheListCannotBeRead() async throws {
    try await node.setForge("pulls", .refused)
    try await launchPaired()
    app.tabBars.buttons["Pull requests"].tap()
    let empty = element("pullrequests.empty")
    let notice = element("pullrequests.notice")
    let end = Date.now.addingTimeInterval(90)
    while !empty.exists, !notice.exists, Date.now < end { _ = empty.waitForExistence(timeout: 1) }
    screenshotInBothAppearances("list refused")
    let reason = NSPredicate(format: "label CONTAINS[c] 'server is busy'")
    XCTAssertTrue(
      app.descendants(matching: .any).matching(reason).firstMatch.exists,
      "Nothing says why there is no list.")
    try await node.setForge("pulls", nil)
    let again = app.buttons.matching(
      NSPredicate(format: "label IN {'Try again', 'Retry', 'Refresh'}")
    ).firstMatch
    try require(again, "There is no way to try again.")
    again.tap()
    try require(row(51), "The list did not come after all.", within: 60)
  }

  func testShowsAStack() async throws {
    try await openList()
    try reach(row(56))
    screenshotInBothAppearances("stack in the list")
    try open(56)
    let lower = app.buttons["pullrequest.layer.55"]
    try require(lower, "The stack is missing.")
    screenshot("stack")
    lower.tap()
    try waitUntil(app.staticTexts["pullrequest.title"], "is not the other layer") {
      $0.exists && $0.label == "Read prices from the new table"
    }
    app.navigationBars.buttons.firstMatch.tap()
    try require(app.scrollViews["pullrequests.list"], "The layers piled up.")
  }

  func testFitsTheLargestText() async throws {
    try await openList()
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try require(app.tabBars.firstMatch, "The app did not start again.", within: 30)
    app.tabBars.buttons["Pull requests"].tap()
    // How far down one of them is depends on the size.
    try require(anyRow, "The list is missing.", within: 40)
    screenshotInBothAppearances("largest text list")
    app.scrollViews["pullrequests.list"].swipeUp()
    screenshot("largest text list below")
    app.scrollViews["pullrequests.list"].swipeDown(velocity: .fast)
    try open(51)
    screenshotInBothAppearances("largest text detail")
    let window = app.windows.firstMatch.frame
    for name in ["pullrequest.title", "pullrequest.next", "pullrequest.checks"] {
      let part = element(name)
      try reach(part)
      XCTAssertGreaterThanOrEqual(part.frame.minX, window.minX, "\(name) is cut.")
      XCTAssertLessThanOrEqual(part.frame.maxX, window.maxX, "\(name) is cut.")
      screenshot("largest text \(name.dropFirst(12))")
    }
    XCTAssertTrue(app.buttons["pullrequest.approve"].isHittable)
    let prompt = app.buttons["pullrequest.comment"]
    try reach(prompt)
    screenshot("largest text tabs")
    prompt.tap()
    try require(element("pullrequest.sheet.text"), "The form did not open.")
    screenshot("largest text comment")
    app.navigationBars.buttons["Cancel"].tap()
    try waitUntil(element("pullrequest.sheet.text"), "did not close") { !$0.exists }

    app.buttons["pullrequest.review"].tap()
    try require(element("pullrequest.sheet.text"), "The review did not open.")
    screenshotInBothAppearances("largest text review")
    app.navigationBars.buttons["Cancel"].tap()
    try waitUntil(element("pullrequest.sheet.text"), "did not close") { !$0.exists }
    app.navigationBars.buttons.firstMatch.tap()

    // The longest names there are.
    try open(57)
    let branches = element("pullrequest.branches")
    try reach(branches)
    screenshot("largest text branches")
    let edit = app.buttons["pullrequest.edit"]
    try reach(edit)
    edit.tap()
    try require(element("pullrequest.sheet.title"), "The form did not open.")
    screenshot("largest text edit")
    app.navigationBars.buttons["Cancel"].tap()
    app.navigationBars.buttons.firstMatch.tap()
    try open(54)
    let merge = app.buttons["pullrequest.merge"]
    if merge.waitForExistence(timeout: 20) {
      merge.tap()
      try require(app.buttons["pullrequest.sheet.confirm"], "Merging did not ask first.")
      screenshotInBothAppearances("largest text merge")
      app.navigationBars.buttons["Cancel"].tap()
    }
    app.navigationBars.buttons.firstMatch.tap()
    app.buttons["pullrequests.filters"].tap()
    try require(app.switches["pullrequests.filter.failing"], "The filters did not open.")
    screenshot("largest text filters")
  }
}
