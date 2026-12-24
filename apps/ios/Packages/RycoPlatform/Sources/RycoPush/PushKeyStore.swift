import CryptoKit
import Foundation
import Security

/// The installation's push key (`docs/push-alerts.md`): one X25519 key in a
/// keychain group the app shares with its notification service extension.
/// Copied from `apps/mobile/modules/ryco-push/ios/PushKeyStore.swift`.
///
/// Readable after the first unlock, because the extension runs while the phone
/// is locked, and never leaves this device.
public struct PushKeyRecord: Codable, Equatable, Sendable {
  /// The raw 32-byte X25519 private key.
  public let privateKey: Data
  /// The device's Hub enrollment, which every sealed alert is bound to.
  public var enrollmentId: String?
  /// Whether alerts play a sound; the node's payload does not say.
  public var sound: Bool

  /// The raw public half, base64url without padding.
  public func publicKey() throws -> String {
    guard let key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: privateKey) else {
      throw PushKeyStoreError.corrupt
    }
    return key.publicKey.rawRepresentation.base64URLEncodedString()
  }
}

public enum PushKeyStoreError: Error, Equatable {
  case keychain(OSStatus)
  case corrupt
}

/// One item in the push keychain group.
private struct SharedPushItem: Sendable {
  let account: String
  let accessGroup: String
  let keychain: any KeychainBackend

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "dev.ryco.push",
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: accessGroup,
      kSecUseDataProtectionKeychain as String: true,
    ]
  }

  func read() throws -> Data? {
    var query = query
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    let (status, data) = keychain.read(query)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw PushKeyStoreError.keychain(status) }
    guard let data else { throw PushKeyStoreError.corrupt }
    return data
  }

  func write(_ data: Data) throws {
    let values: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = keychain.update(query, values)
    if status == errSecItemNotFound {
      status = keychain.add(query.merging(values) { _, new in new })
    }
    guard status == errSecSuccess else { throw PushKeyStoreError.keychain(status) }
  }

  func delete() throws {
    let status = keychain.delete(query)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw PushKeyStoreError.keychain(status)
    }
  }
}

public struct PushKeyStore: Sendable {
  /// The app's and the extension's Info.plist name the shared group here, as
  /// `$(AppIdentifierPrefix)<bundle id>.push`.
  public static let accessGroupInfoKey = "RycoPushKeychainGroup"

  private let item: SharedPushItem

  public init(accessGroup: String) {
    self.init(accessGroup: accessGroup, keychain: SystemKeychain())
  }

  package init(accessGroup: String, keychain: any KeychainBackend) {
    item = SharedPushItem(account: "push-key-v1", accessGroup: accessGroup, keychain: keychain)
  }

  /// Nil when the build has no shared group (a Personal Team build).
  public static func fromMainBundle() -> PushKeyStore? {
    pushAccessGroup(in: Bundle.main.infoDictionary).map { PushKeyStore(accessGroup: $0) }
  }

  public func read() throws -> PushKeyRecord? {
    guard let data = try item.read() else { return nil }
    guard let record = try? JSONDecoder().decode(PushKeyRecord.self, from: data),
      record.privateKey.count == 32
    else { throw PushKeyStoreError.corrupt }
    return record
  }

  public func write(_ record: PushKeyRecord) throws {
    try item.write(JSONEncoder().encode(record))
  }

  /// The existing key, or a new one. A corrupt item is replaced: it could never
  /// open an alert, and the app registers the new key with every node.
  ///
  /// The caller must first run the installation check of `pushKeyCustody.ts`
  /// (marker `ryco.push.install.v1`), or a reinstalled app adopts the old key.
  /// It stays in TypeScript, which also retires the old key at the nodes.
  public func ensure() throws -> PushKeyRecord {
    do {
      if let existing = try read() { return existing }
    } catch PushKeyStoreError.corrupt {
      try delete()
    }
    let record = PushKeyRecord(
      privateKey: Curve25519.KeyAgreement.PrivateKey().rawRepresentation,
      enrollmentId: nil,
      sound: false
    )
    try write(record)
    return record
  }

  public func delete() throws {
    try item.delete()
  }
}

/// Each machine's last known "needs you" count, for the app icon badge: its own
/// item beside the push key, so a badge write never brings back a deleted key.
public struct PushBadgeStore: Sendable {
  private let item: SharedPushItem

  public init(accessGroup: String) {
    self.init(accessGroup: accessGroup, keychain: SystemKeychain())
  }

  package init(accessGroup: String, keychain: any KeychainBackend) {
    item = SharedPushItem(account: "badge-counts-v1", accessGroup: accessGroup, keychain: keychain)
  }

  public static func fromMainBundle() -> PushBadgeStore? {
    pushAccessGroup(in: Bundle.main.infoDictionary).map { PushBadgeStore(accessGroup: $0) }
  }

  /// The counts by environment id; empty when there are none or they cannot be read.
  public func read() -> [String: Int64] {
    guard let data = try? item.read() else { return [:] }
    return (try? JSONDecoder().decode([String: Int64].self, from: data)) ?? [:]
  }

  public func write(_ counts: [String: Int64]) throws {
    if counts.isEmpty { return try delete() }
    try item.write(JSONEncoder().encode(counts))
  }

  /// Writes the counts the app sees live over those alerts brought, forgets the machines that are
  /// not listed any more, and answers with the sum, which the badge shows.
  public func update(live: [String: Int], listed: [String]) throws -> Int {
    let listed = Set(listed)
    var counts = read().filter { listed.contains($0.key) }
    for (environmentId, count) in live { counts[environmentId] = Int64(max(0, count)) }
    try write(counts)
    return Int(counts.values.reduce(0, +))
  }

  public func delete() throws {
    try item.delete()
  }
}

/// The shared group, or nil when missing or left as an unexpanded build variable.
package func pushAccessGroup(in info: [String: Any]?) -> String? {
  guard let group = info?[PushKeyStore.accessGroupInfoKey] as? String, !group.isEmpty,
    !group.contains("$(")
  else { return nil }
  return group
}
