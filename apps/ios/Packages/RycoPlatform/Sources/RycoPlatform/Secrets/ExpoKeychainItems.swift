import Foundation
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
/// - overwriting an item changes its value only and keeps the accessibility
///   class it was created with.
struct ExpoKeychainItems: Sendable {
  enum Accessibility: Sendable {
    /// expo-secure-store's default.
    case whenUnlocked
    case whenUnlockedThisDeviceOnly

    var attribute: CFString {
      switch self {
      case .whenUnlocked: kSecAttrAccessibleWhenUnlocked
      case .whenUnlockedThisDeviceOnly: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      }
    }
  }

  private enum Alias: String, CaseIterable {
    case noAuth = ":no-auth"
    case auth = ":auth"
    case legacy = ""
  }

  let service: String
  let accessibility: Accessibility
  let keychain: any KeychainBackend

  init(
    service: String = "app",
    accessibility: Accessibility = .whenUnlocked,
    keychain: any KeychainBackend = SystemKeychain()
  ) {
    self.service = service
    self.accessibility = accessibility
    self.keychain = keychain
  }

  func get(_ key: String) throws -> String? {
    try Self.validate(key)
    for alias in Alias.allCases {
      var query = query(key, alias)
      query[kSecMatchLimit as String] = kSecMatchLimitOne
      query[kSecReturnData as String] = true
      let (status, data) = keychain.read(query)
      switch status {
      case errSecSuccess:
        if let data { return String(data: data, encoding: .utf8) }
      case errSecItemNotFound:
        continue
      default:
        throw KeychainError.status(status)
      }
    }
    return nil
  }

  func set(_ key: String, _ value: String) throws {
    try Self.validate(key)
    let data = Data(value.utf8)
    var item = query(key, .noAuth)
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = accessibility.attribute
    var status = keychain.add(item)
    if status == errSecSuccess {
      // An older alias would otherwise come back once this item is deleted.
      _ = keychain.delete(query(key, .legacy))
      _ = keychain.delete(query(key, .auth))
      return
    }
    if status == errSecDuplicateItem {
      status = keychain.update(query(key, .noAuth), [kSecValueData as String: data])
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
