import Foundation
import Security

/// The four `SecItem` calls, so tests can check the exact queries without a
/// signed app: the data protection keychain refuses unsigned test processes.
protocol KeychainBackend: Sendable {
  func add(_ attributes: [String: Any]) -> OSStatus
  func read(_ query: [String: Any]) -> (status: OSStatus, data: Data?)
  func update(_ query: [String: Any], _ attributes: [String: Any]) -> OSStatus
  func delete(_ query: [String: Any]) -> OSStatus
}

struct SystemKeychain: KeychainBackend {
  func add(_ attributes: [String: Any]) -> OSStatus {
    SecItemAdd(Self.scoped(attributes), nil)
  }

  func read(_ query: [String: Any]) -> (status: OSStatus, data: Data?) {
    var item: CFTypeRef?
    let status = SecItemCopyMatching(Self.scoped(query), &item)
    return (status, item as? Data)
  }

  func update(_ query: [String: Any], _ attributes: [String: Any]) -> OSStatus {
    SecItemUpdate(Self.scoped(query), attributes as CFDictionary)
  }

  func delete(_ query: [String: Any]) -> OSStatus {
    SecItemDelete(Self.scoped(query))
  }

  /// iOS has only the data protection keychain and ignores the key. On a Mac it
  /// keeps this code out of the person's login keychain.
  private static func scoped(_ query: [String: Any]) -> CFDictionary {
    #if os(macOS)
      var query = query
      query[kSecUseDataProtectionKeychain as String] = true
    #endif
    return query as CFDictionary
  }
}

public enum KeychainError: Error, Equatable {
  /// Empty, or with characters expo-secure-store refuses.
  case invalidKey
  case status(OSStatus)
}
