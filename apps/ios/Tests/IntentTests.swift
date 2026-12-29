import RycoHandOver
import Testing

@testable import Ryco

/// The host app has no machine here, so its gate keeps what Shortcuts hands over.
@MainActor @Suite struct IntentTests {
  @Test func aPromptWaitsAsAShareAndIsInNoLink() async throws {
    let inbox = try #require(ShareInbox.fromMainBundle())
    let before = Set(inbox.waiting())
    let intent = StartChatIntent()
    intent.prompt = "  Tidy up the readme\n"
    _ = try await intent.perform()

    let left = inbox.waiting().filter { !before.contains($0) }
    defer { left.forEach(inbox.remove) }
    #expect(left.count == 1)
    #expect(left.first.flatMap(inbox.read) == SharedContent(texts: ["Tidy up the readme"]))
    #expect(!ShareInbox.path(of: left.first ?? "").contains("readme"))
  }
}
