import Foundation
import Testing
import UIKit

@testable import RycoRuntime
@testable import Ryco

@MainActor @Suite(.serialized) struct AppModelTests {
  private static let link = URL(string: "ryco-native://pair?pairingUrl=x")!

  private func setup(_ review: String) -> String {
    """
    topics["access.gate"] = { state: { status: "unlocked" }, lists: {} };
    answer["navigation.resolveLink"] = (_, give) => give({
      target: { kind: "pairing", link: "x" }, whileLocked: "open",
    });
    \(review)
    """
  }

  private let reviews = """
    answer["connection.reviewPairing"] = (_, give) => give({});
    """

  @Test func aLinkFromBeforeTheCoreRanIsOpenedOnceItDoes() async throws {
    let file = FileManager.default.temporaryDirectory.appending(path: "later-\(UUID()).js")
    let core = RycoCore(configuration: ScriptedCore.configuration(file), services: .inMemory())
    let model = AppModel(launch: LaunchOptions(), core: core)
    try await eventually("The core found a script.") {
      if case .failed = core.phase { true } else { false }
    }
    await model.open(Self.link)
    #expect(!model.router.isAddingMachine)

    try FileManager.default.copyItem(at: ScriptedCore.script(setup(reviews)), to: file)
    await core.restart()
    try await eventually("The core did not start.") { core.phase == .running }
    // What the root view does when it sees that, and the gate after it.
    await model.readLinks()
    try await eventually("The gate never came.") { model.gate.state != nil }
    model.gateDidChange()
    try await eventually("The link was lost.") { model.router.isAddingMachine }
  }

  @Test func aPairingLinkTheCoreCannotReviewSaysSo() async throws {
    let script = try ScriptedCore(
      setup(#"refuse["connection.reviewPairing"] = { code: "internal", message: "Out of order." };"#))
    let model = AppModel(launch: LaunchOptions(), core: script.core)
    try await eventually("The core did not start.") { script.core.phase == .running }
    CoreNotices.shared.dismiss()
    await model.open(Self.link)
    try await eventually("The failure went unnoticed.") {
      CoreNotices.shared.current?.title == "Could not open the pairing link"
    }
    #expect(!model.router.isAddingMachine)
    CoreNotices.shared.dismiss()
  }

  @Test func aCopiedPairingLinkExpires() async throws {
    let pasteboard = UIPasteboard.withUniqueName()
    defer { UIPasteboard.remove(withName: pasteboard.name) }
    copyText("ryco-pairing", to: pasteboard, for: 1)
    #expect(pasteboard.string == "ryco-pairing")
    try await eventually("It stayed.") { pasteboard.string == nil }
  }
}
