import Foundation
import RycoPush
import Security

/// Generic-password items laid out exactly as expo-secure-store 57.0.3 lays
/// them out (`ios/SecureStoreModule.swift`), so this app and the Expo app read
/// and write the same items:
///
/// - `kSecAttrService` is the `keychainService` option, `"app"` without one,
///   followed by `":no-auth"` (or `":auth"` for biometry-gated items, which
///   Ryco never writes; very old library versions used no suffix);
/// - `kSecAttrAccount` and `kSecAttrGeneric` are the key's UTF-8 bytes as
///   `Data`, not a string, which the keychain treats as a different value;
/// - no access group is named, so items live in the first group of the app's
///   `keychain-access-groups` entitlement. The Swift app must keep
///   `$(AppIdentifierPrefix)<bundle id>` first there;
///
/// One thing differs. expo-secure-store saves without `ThisDeviceOnly` unless it is
/// asked to, so its items enter encrypted backups. This writes every item as this
/// device's alone, and an item the Expo app wrote becomes that when it is read.
struct ExpoKeychainItems: Sendable {
  /// Nothing here is read while the phone is locked: what a push needs then is in `PushKeyStore`.
  static var accessibility: CFString { kSecAttrAccessibleWhenUnlockedThisDeviceOnly }

  private enum Alias: String, CaseIterable {
    case noAuth = ":no-auth"
    case auth = ":auth"
    case legacy = ""
  }

  let service: String
  let keychain: any KeychainBackend

  init(
    service: String = "app",
    keychain: any KeychainBackend = SystemKeychain()
  ) {
    self.service = service
    self.keychain = keychain
  }

  func get(_ key: String) throws -> String? {
    try Self.validate(key)
    var own = query(key, .noAuth)
    own[kSecAttrAccessible as String] = Self.accessibility
    if let data = try read(own) { return String(data: data, encoding: .utf8) }
    for alias in Alias.allCases {
      guard let data = try read(query(key, alias)) else { continue }
      // Refused, it stays readable as it is, and the next read tries again.
      _ = keychain.update(
        query(key, alias), [kSecAttrAccessible as String: Self.accessibility])
      return String(data: data, encoding: .utf8)
    }
    return nil
  }

  private func read(_ query: [String: Any]) throws -> Data? {
    var query = query
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecReturnData as String] = true
    let (status, data) = keychain.read(query)
    switch status {
    case errSecSuccess: return data
    case errSecItemNotFound: return nil
    default: throw KeychainError.status(status)
    }
  }

  func set(_ key: String, _ value: String) throws {
    try Self.validate(key)
    let data = Data(value.utf8)
    var item = query(key, .noAuth)
    let values: [String: Any] = [
      kSecValueData as String: data, kSecAttrAccessible as String: Self.accessibility,
    ]
    item.merge(values) { _, new in new }
    var status = keychain.add(item)
    if status == errSecSuccess {
      // An older alias would otherwise come back once this item is deleted.
      _ = keychain.delete(query(key, .legacy))
      _ = keychain.delete(query(key, .auth))
      return
    }
    if status == errSecDuplicateItem {
      status = keychain.update(query(key, .noAuth), values)
    }
    guard status == errSecSuccess else { throw KeychainError.status(status) }
  }

  /// Unlike expo-secure-store, which ignores the result, this reports a delete
  /// the keychain refused: sign-out and the E2EE purge must not pass for done.
  func delete(_ key: String) throws {
    try Self.validate(key)
    var failure: OSStatus?
    for alias in Alias.allCases {
      let status = keychain.delete(query(key, alias))
      if status != errSecSuccess && status != errSecItemNotFound { failure = failure ?? status }
    }
    if let failure { throw KeychainError.status(failure) }
  }

  /// Deletes every item of the service, whatever its key, without reading any.
  func deleteAll() throws {
    for alias in Alias.allCases {
      let status = keychain.delete([
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service + alias.rawValue,
      ])
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw KeychainError.status(status)
      }
    }
  }

  private func query(_ key: String, _ alias: Alias) -> [String: Any] {
    let encodedKey = Data(key.utf8)
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service + alias.rawValue,
      kSecAttrGeneric as String: encodedKey,
      kSecAttrAccount as String: encodedKey,
    ]
  }

  /// The library's JavaScript check, `/^[\w.-]+$/`.
  private static func validate(_ key: String) throws {
    let valid = key.utf8.allSatisfy { byte in
      switch byte {
      case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
        UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "_"), UInt8(ascii: "."),
        UInt8(ascii: "-"):
        true
      default: false
      }
    }
    guard valid, !key.isEmpty else { throw KeychainError.invalidKey }
  }
}
