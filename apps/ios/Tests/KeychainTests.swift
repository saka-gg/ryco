import Foundation
import RycoPlatform
import Security
import Testing

/// The phone's own keychain, which package tests on a Mac cannot reach.
@Suite struct KeychainTests {
  @Test func anItemOfTheExpoAppIsReadAndKeptOnThisDevice() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let store = AppDatabases(documentsDirectory: folder).keyValueStore()
    // Not a new installation: the app's other secrets are none of this test's business.
    try await store.setItem("ryco.secrets.install.v1", "1")
    let name = "test.\(UUID().uuidString)"
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword, kSecAttrService: "app:no-auth",
      kSecAttrAccount: Data(name.utf8), kSecAttrGeneric: Data(name.utf8),
    ]
    let item: [CFString: Any] = [
      kSecValueData: Data("token".utf8), kSecAttrAccessible: kSecAttrAccessibleWhenUnlocked,
    ]
    #expect(SecItemAdd(query.merging(item) { $1 } as CFDictionary, nil) == errSecSuccess)
    defer { SecItemDelete(query as CFDictionary) }

    let secrets = SecretStore(keyValueStore: store, deviceKey: DeviceKey())
    #expect(try await secrets.get(name) == "token")
    var found: CFTypeRef?
    let attributes = query.merging([kSecReturnAttributes: true]) { $1 }
    #expect(SecItemCopyMatching(attributes as CFDictionary, &found) == errSecSuccess)
    let accessible = (found as? [CFString: Any])?[kSecAttrAccessible] as? String
    #expect(accessible == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
    #expect(try await secrets.get(name) == "token")
    #expect(await secrets.set(name, "new"))
    #expect(try await secrets.get(name) == "new")
    try await secrets.remove(name)
    #expect(try await secrets.get(name) == nil)
  }
}
