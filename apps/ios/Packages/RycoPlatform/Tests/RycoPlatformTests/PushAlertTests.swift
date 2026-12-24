import CryptoKit
import Foundation
import Testing
import UserNotifications

@testable import RycoPush

private func repositoryFile(_ path: String, file: String = #filePath) throws -> Data {
  var root = URL(fileURLWithPath: file)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  return try Data(contentsOf: root.appending(path: path))
}

/// A sealed alert of `packages/shared/src/pushSeal.vectors.json`.
private struct Vector: Decodable, CustomTestStringConvertible, Sendable {
  let name: String
  let recipientSecretKey: String
  let environmentId: String
  let sequence: Int64
  let enrollmentId: String
  let plaintext: String
  let sealed: String

  var testDescription: String { name }
  var privateKey: Curve25519.KeyAgreement.PrivateKey {
    get throws { try .init(rawRepresentation: Data(hex: recipientSecretKey)) }
  }
  var binding: Data {
    PushSealOpener.associatedData(
      environmentId: environmentId, sequence: sequence, enrollmentId: enrollmentId)
  }
  var blob: Data { Data(base64URLEncoded: sealed)! }
  var payload: [String: Any] {
    try! JSONSerialization.jsonObject(with: Data(plaintext.utf8)) as! [String: Any]
  }
  var sealedAt: Date {
    Date(timeIntervalSince1970: (payload["at"] as! NSNumber).doubleValue / 1000)
  }

  static let all: [Vector] = {
    struct Document: Decodable { let vectors: [Vector] }
    return try! JSONDecoder().decode(
      Document.self, from: repositoryFile("packages/shared/src/pushSeal.vectors.json")
    ).vectors
  }()
}

/// Seals as `packages/shared/src/pushSeal.ts` does, for payloads the vectors do not have.
private func seal(
  _ payload: [String: Any], to key: Curve25519.KeyAgreement.PublicKey, binding: Data
) throws -> String {
  let ephemeral = Curve25519.KeyAgreement.PrivateKey()
  let sender = ephemeral.publicKey.rawRepresentation
  let material = try ephemeral.sharedSecretFromKeyAgreement(with: key).hkdfDerivedSymmetricKey(
    using: SHA256.self, salt: sender + key.rawRepresentation,
    sharedInfo: Data("ryco push seal v1".utf8), outputByteCount: 44
  ).withUnsafeBytes { Data($0) }
  let box = try ChaChaPoly.seal(
    JSONSerialization.data(withJSONObject: payload),
    using: SymmetricKey(data: material.prefix(32)),
    nonce: ChaChaPoly.Nonce(data: material.suffix(12)), authenticating: binding)
  return (Data([1]) + sender + box.ciphertext + box.tag).base64URLEncodedString()
}

@Suite struct PushSealTests {
  @Test(arguments: Vector.all) fileprivate func opensWhatAMachineSealed(_ vector: Vector) throws {
    let key = try vector.privateKey
    func open(_ blob: Data, _ binding: Data? = nil) -> Data? {
      PushSealOpener.open(
        sealed: blob, privateKey: key, associatedData: binding ?? vector.binding)
    }
    let opened = try #require(open(vector.blob))
    #expect(String(decoding: opened, as: UTF8.self) == vector.plaintext)

    for index in [0, 5, 40, vector.blob.count - 1] {
      var tampered = vector.blob
      tampered[index] ^= 0x80
      // The curve ignores the top bit of the last key byte only; byte 5 is not that one.
      #expect(open(tampered) == nil, "byte \(index)")
    }
    #expect(open(vector.blob.prefix(48)) == nil)
    #expect(open(Data([1]) + Data(count: 32) + vector.blob.dropFirst(33)) == nil)
    #expect(open(vector.blob, vector.binding + Data("x".utf8)) == nil)
    #expect(
      PushSealOpener.open(
        sealed: vector.blob, privateKey: .init(), associatedData: vector.binding) == nil)
  }
}

@Suite struct ApprovalAlertTextTests {
  fileprivate struct Case: Decodable, CustomTestStringConvertible, Sendable {
    struct Approval: Decodable { let kind: String; let detail: String?; let reason: String? }
    let name: String
    let approval: Approval
    let text: String?
    var testDescription: String { name }

    static let all = try! JSONDecoder().decode(
      [Case].self,
      from: repositoryFile(
        "packages/mobile-core/src/features/notifications/model/approvalAlert.vectors.json"))
  }

  /// The core approves only what it would have written itself.
  @Test(arguments: Case.all) fileprivate func saysWhatTheCoreExpects(_ item: Case) {
    let text = ApprovalAlertText.whole(
      kind: item.approval.kind, detail: item.approval.detail, reason: item.approval.reason)
    // Swift's == takes two spellings of one letter for the same.
    #expect(text.map { Array($0.utf8) } == item.text.map { Array($0.utf8) })
  }
}

@Suite final class AlertContentTests {
  private let folder = try! TemporaryFolder()
  private let keychain = FakeKeychain()
  private let key: PushKeyStore
  private let badge: PushBadgeStore
  private let excerpts: AlertExcerptStore
  private let now = Date(timeIntervalSince1970: 1_793_234_000)

  init() {
    key = PushKeyStore(accessGroup: "group", keychain: keychain)
    badge = PushBadgeStore(accessGroup: "group", keychain: keychain)
    excerpts = AlertExcerptStore(directory: folder.url.appending(path: "excerpts"))
  }

  private var alerts: AlertContent { AlertContent(key: key, badge: badge, excerpts: excerpts) }

  /// An alert from a machine, with whatever a Hub could put beside it.
  private func content(
    kind: String = "approval", at: Date? = nil, _ fields: [String: Any] = [:]
  ) throws -> UNMutableNotificationContent {
    var record = try key.ensure()
    record.enrollmentId = "enr_1"
    record.sound = true
    try key.write(record)
    var payload: [String: Any] = [
      "v": 1, "k": kind, "t": "Fix the build", "e": "env_1", "th": "thread/1", "q": 7,
      "at": Int64((at ?? now).timeIntervalSince1970 * 1000),
    ]
    payload.merge(fields) { $1 }
    let sealed = try seal(
      payload,
      to: Curve25519.KeyAgreement.PrivateKey(rawRepresentation: record.privateKey).publicKey,
      binding: PushSealOpener.associatedData(
        environmentId: "env_1", sequence: 7, enrollmentId: "enr_1"))
    let content = UNMutableNotificationContent()
    content.title = "Ryco"
    content.body = "A thread needs you."
    content.categoryIdentifier = "ryco.approval"
    content.userInfo = [
      "ryco": ["v": 1, "e": "env_1", "q": 7, "n": "enr_1", "s": sealed],
      "environmentId": "env_hub", "threadId": "thread_hub", "kind": "approval",
    ]
    return content
  }

  private func opened(
    _ content: UNNotificationContent, previewsAlways: Bool = true
  ) throws -> UNMutableNotificationContent {
    try #require(alerts.opened(content, previewsAlways: previewsAlways, now: now))
  }

  private func approval(_ fields: [String: String], id: String? = "r1") -> [String: Any] {
    var alert: [String: Any] = ["x": ["a": ["k": "command"].merging(fields) { $1 }]]
    alert["rq"] = id
    return alert
  }

  @Test func anApprovalShownInFullCanBeApproved() throws {
    let shown = try opened(
      content(approval(["d": "git push", "r": "Needs the network"]).merging(["tu": "turn1"]) { $1 }))
    #expect(shown.title == "Needs approval")
    #expect(shown.subtitle == "Fix the build")
    #expect(shown.body == "Run command: git push\nReason: Needs the network")
    #expect(shown.categoryIdentifier == "ryco.approval")
    #expect(shown.threadIdentifier == "env_1/thread/1")
    #expect(
      AlertThread(userInfo: shown.userInfo)
        == AlertThread(
          environmentId: "env_1", threadId: "thread/1", kind: "approval", turnId: "turn1",
          requestId: "r1"))
    // Nothing the Hub wrote is left.
    #expect(shown.userInfo.count == 5)
  }

  @Test func anApprovalNotShownInFullCannot() throws {
    let full = approval(["d": "git push"])
    #expect(try opened(content(full)).categoryIdentifier == "ryco.approval")
    #expect(
      try opened(content(full), previewsAlways: false).categoryIdentifier == "ryco.approval.review")
    for fields in [
      approval(["d": "git pu…"]), approval([:]), approval(["d": "git push"], id: nil),
      approval(["d": String(repeating: "x", count: 190)]), ["rq": "r1"],
      approval(["d": "git push", "r": "Because…"]), approval(["d": "a\u{202E}b"]),
    ] {
      #expect(try opened(content(fields)).categoryIdentifier == "ryco.approval.review")
    }
  }

  @Test func theOtherKindsOfferAReply() throws {
    let question: [String: Any] = [
      "x": [
        "u": [
          "rq": "ask-1", "more": 1,
          "qs": [["id": "a", "q": "Which one?", "o": ["One", "Two"], "other": true]],
        ]
      ]
    ]
    let asked = try opened(content(kind: "input", question))
    #expect(asked.body == "Which one?")
    #expect(asked.categoryIdentifier == "ryco.answer")
    let finished = try opened(content(kind: "completed", question))
    #expect(finished.title == "Finished")
    #expect(finished.body == "Fix the build")
    #expect(finished.subtitle.isEmpty)
    #expect(finished.categoryIdentifier == "ryco.result")

    // The app reads the known keys only.
    let saved = try #require(excerpts.read(environmentId: "env_1", threadId: "thread/1"))
    let record = try JSONSerialization.jsonObject(with: Data(saved.utf8)) as! NSDictionary
    #expect(
      record == [
        "v": 1, "e": "env_1", "th": "thread/1", "k": "input",
        "at": Int64(now.timeIntervalSince1970 * 1000),
        "x": ["u": ["rq": "ask-1", "qs": [["id": "a", "q": "Which one?", "o": ["One", "Two"]]]]],
      ] as NSDictionary)
    excerpts.remove(environmentId: "env_1", threadId: "thread/1")
    #expect(excerpts.read(environmentId: "env_1", threadId: "thread/1") == nil)
  }

  @Test func aMalformedExcerptIsLeftOut() throws {
    for excerpt in [
      ["u": ["rq": "", "qs": [["id": "a", "q": "b"]]]], ["u": ["rq": "a", "qs": [] as [Any]]],
      ["u": ["rq": "a", "qs": [["id": "a", "q": "b", "m": 2]]]], ["l": ["t": "  "]],
      ["u": ["rq": "a", "qs": [["id": "a", "q": "b", "o": [1]]]]],
      ["l": ["t": String(repeating: "x", count: 81)]],
    ] as [[String: Any]] {
      let shown = try opened(content(kind: "input", ["x": excerpt]))
      #expect(shown.body == "Fix the build")
    }
    #expect(
      try opened(content(kind: "input", ["x": ["l": ["t": "Login required in browser"]]])).body
        == "Login required in browser")
  }

  @Test func theBadgeCountsEveryMachine() throws {
    try badge.write(["env_1": 1, "env_2": 2])
    #expect(try opened(content(["b": 4])).badge == 6)
    #expect(badge.read() == ["env_1": 4, "env_2": 2])
    #expect(try opened(content()).badge == nil)
    // What the app sees live counts more, and a machine that is gone counts no longer.
    #expect(try badge.update(live: ["env_3": 1, "env_4": -2], listed: ["env_1", "env_3"]) == 5)
    #expect(badge.read() == ["env_1": 4, "env_3": 1, "env_4": 0])
  }

  @Test func theSoundIsThePersonsChoice() throws {
    let quiet = try content()
    #expect(try opened(quiet).sound != nil)
    var record = try #require(try key.read())
    record.sound = false
    try key.write(record)
    #expect(try opened(quiet).sound == nil)
  }

  @Test func whatDoesNotOpenShowsNothingOfTheHubs() throws {
    let good = try content()
    var ryco = good.userInfo["ryco"] as! [String: Any]
    func with(_ key: String, _ value: Any) -> UNMutableNotificationContent {
      var changed = ryco
      changed[key] = value
      let content = good.mutableCopy() as! UNMutableNotificationContent
      content.userInfo = ["ryco": changed]
      return content
    }
    for content in [
      with("n", "enr_2"), with("n", 3), with("q", 8), with("q", "7"), with("e", "env_2"),
      with("v", 2), with("s", "AAAA"), try content(at: now.addingTimeInterval(-7_300)),
      try content(kind: "launched"),
    ] {
      #expect(alerts.opened(content, previewsAlways: true, now: now) == nil)
    }
    ryco["n"] = nil
    #expect(alerts.opened(with("n", "enr_1"), previewsAlways: true, now: now) != nil)
    try key.delete()
    #expect(alerts.opened(good, previewsAlways: true, now: now) == nil)

    let generic = AlertContent.generic(good)
    #expect(generic.title == "Ryco" && generic.body == "A thread needs you.")
    #expect(generic.userInfo.isEmpty && generic.categoryIdentifier.isEmpty)
    #expect(AlertThread(userInfo: generic.userInfo) == nil)
  }

  @Test func theWordsAreTheAppsOwn() throws {
    let source = String(
      decoding: try repositoryFile(
        "packages/client-runtime/src/state/settings/threadNotificationPreferences.ts"),
      as: UTF8.self)
    for (kind, title) in PushAlertOpener.kindTitles {
      #expect(
        source.contains("\(kind): { title: \"\(title)\"")
          || source.contains("\"\(kind)\": { title: \"\(title)\""))
    }
  }
}

@Suite struct PushEnvironmentTests {
  private func profile(_ entitlements: [String: String]) throws -> Data {
    let list = try PropertyListSerialization.data(
      fromPropertyList: ["Entitlements": entitlements], format: .xml, options: 0)
    return Data([0x30, 0x82, 0xFF]) + list + Data([0x00, 0xA0])
  }

  @Test func followsTheProfileTheBuildIsSignedWith() throws {
    #expect(
      PushEnvironment.of(provisioningProfile: try profile(["aps-environment": "development"]))
        == .sandbox)
    #expect(
      PushEnvironment.of(provisioningProfile: try profile(["aps-environment": "production"]))
        == .production)
    #expect(PushEnvironment.of(provisioningProfile: try profile([:])) == nil)
    #expect(PushEnvironment.of(provisioningProfile: Data("no profile".utf8)) == nil)
    #expect(PushEnvironment.of(provisioningProfile: .some(nil)) == nil)
    // The App Store takes the profile out.
    #expect(PushEnvironment.of(provisioningProfile: nil) == .production)
  }
}
