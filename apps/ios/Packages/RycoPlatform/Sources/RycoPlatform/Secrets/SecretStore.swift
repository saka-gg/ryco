import Foundation

/// `SecretKVService`: the Hub session token, per-machine bearer tokens (keyed
/// by environment id) and other secrets, in the items the Expo app's
/// `secretKv.ts` writes.
public struct SecretStore: Sendable {
  private let items: ExpoKeychainItems
  private let worker = SerialWorker(label: "dev.ryco.platform.secrets")

  public init() {
    self.init(keychain: SystemKeychain())
  }

  init(keychain: any KeychainBackend) {
    items = ExpoKeychainItems(keychain: keychain)
  }

  /// Throws when the keychain cannot be read, for example while the phone is
  /// locked. That is not the same as `nil`, an absent secret.
  public func get(_ key: String) async throws -> String? {
    let key = Self.storedKey(key)
    return try await worker.run { [items] in try items.get(key) }
  }

  /// False when the secret could not be saved.
  public func set(_ key: String, _ value: String) async -> Bool {
    let key = Self.storedKey(key)
    do {
      try await worker.run { [items] in try items.set(key, value) }
      return true
    } catch {
      return false
    }
  }

  public func remove(_ key: String) async throws {
    let key = Self.storedKey(key)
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
