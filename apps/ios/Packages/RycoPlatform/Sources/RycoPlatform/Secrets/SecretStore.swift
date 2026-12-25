import Foundation
import RycoPush

/// `SecretKVService`: the Hub session token, per-machine bearer tokens (keyed
/// by environment id) and other secrets, in the items the Expo app's
/// `secretKv.ts` writes.
///
/// The keychain outlives the app. Before the first access of a process this checks
/// that the key-value store is not a new installation's, and otherwise deletes every
/// secret and the device's signing key first: whoever installs the app again starts
/// signed out. An app update, also one from the Expo app, keeps its store and so its
/// secrets.
///
/// Not covered: `PushKeyStore`, whose old key the core has to retire at the machines.
public struct SecretStore: Sendable {
  private let items: ExpoKeychainItems
  private let worker: SerialWorker
  private let custody: InstallCustody?

  /// `keyValueStore` must be the app's own store.
  public init(keyValueStore: KeyValueStore, deviceKey: DeviceKey) {
    self.init(keychain: SystemKeychain(), keyValueStore: keyValueStore, deviceKey: deviceKey)
  }

  /// Without a store the check is left out.
  init(
    keychain: any KeychainBackend, keyValueStore: KeyValueStore? = nil, deviceKey: DeviceKey? = nil
  ) {
    let items = ExpoKeychainItems(keychain: keychain)
    let worker = SerialWorker(label: "dev.ryco.platform.secrets")
    self.items = items
    self.worker = worker
    custody = keyValueStore.map { store in
      InstallCustody(
        store: store, markerKey: KeyValueStore.installationKey, markerValue: "1",
        isForeign: { $0 == KeyValueStore.newInstallation }
      ) {
        try await worker.run { try items.deleteAll() }
        try await deviceKey?.deleteKey()
      }
    }
  }

  /// Returns once nothing of an earlier installation is left. Each call here waits for it itself.
  public func settleInstallation() async throws { try await custody?.ensure() }

  /// Throws when the keychain cannot be read, for example while the phone is
  /// locked. That is not the same as `nil`, an absent secret.
  public func get(_ key: String) async throws -> String? {
    let key = Self.storedKey(key)
    try await settleInstallation()
    return try await worker.run { [items] in try items.get(key) }
  }

  /// False when the secret could not be saved.
  public func set(_ key: String, _ value: String) async -> Bool {
    let key = Self.storedKey(key)
    do {
      try await settleInstallation()
      try await worker.run { [items] in try items.set(key, value) }
      return true
    } catch {
      return false
    }
  }

  public func remove(_ key: String) async throws {
    let key = Self.storedKey(key)
    try await settleInstallation()
    try await worker.run { [items] in try items.delete(key) }
  }

  /// `sanitizeSecretKey`: every UTF-16 unit outside `[A-Za-z0-9.-]` becomes `_`
  /// and four hex digits, `_` itself included, so no two keys collide.
  static func storedKey(_ key: String) -> String {
    var stored = ""
    for unit in key.utf16 {
      switch unit {
      case 0x30...0x39, 0x41...0x5a, 0x61...0x7a, 0x2d, 0x2e:
        stored.unicodeScalars.append(Unicode.Scalar(UInt8(unit)))
      default:
        let hex = String(unit, radix: 16)
        stored += "_" + String(repeating: "0", count: 4 - hex.count) + hex
      }
    }
    return stored
  }
}
