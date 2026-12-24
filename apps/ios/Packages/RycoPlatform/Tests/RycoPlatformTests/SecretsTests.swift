import CryptoKit
import Foundation
import Security
import Testing

@testable import RycoPlatform
@testable import RycoPush

/// These check the exact `SecItem` queries against the layout expo-secure-store
/// 57.0.3 uses. A real iOS keychain is not reached: it refuses an unsigned test
/// process, so reading an Expo app's items still has to be tried on a phone.
@Suite struct SecretStoreTests {
  /// An item as `SecureStoreModule.swift` adds it.
  private func expoItem(
    _ key: String, _ value: String, service: String = "app:no-auth",
    accessible: CFString = kSecAttrAccessibleWhenUnlocked
  ) -> [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword, kSecAttrService: service,
      kSecAttrGeneric: Data(key.utf8), kSecAttrAccount: Data(key.utf8),
      kSecValueData: Data(value.utf8), kSecAttrAccessible: accessible,
    ]
  }

  @Test func readsTheTokenTheExpoAppSaved() async throws {
    let keychain = FakeKeychain()
    keychain.put(expoItem("ryco.hostedHub.sessionToken", "token"))
    let secrets = SecretStore(keychain: keychain)
    #expect(try await secrets.get("ryco.hostedHub.sessionToken") == "token")
    #expect(try await secrets.get("other") == nil)
  }

  @Test func writesTheSameItemExpoWouldButForThisDeviceOnly() async throws {
    let keychain = FakeKeychain()
    #expect(await SecretStore(keychain: keychain).set("env-1", "secret"))
    let expected = Dictionary(
      uniqueKeysWithValues: expoItem(
        "env-1", "secret", accessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      ).map { ($0 as String, $1) })
    #expect(keychain.items.count == 1)
    #expect((keychain.items[0].attributes as NSDictionary).isEqual(to: expected))
  }

  private let thisDeviceOnly = kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String

  @Test func overwritingKeepsTheItemOnThisDevice() async throws {
    let keychain = FakeKeychain()
    keychain.put(expoItem("key", "old"))
    #expect(await SecretStore(keychain: keychain).set("key", "new"))
    #expect(keychain.items.count == 1)
    #expect(keychain.items[0].data(kSecValueData) == Data("new".utf8))
    #expect(keychain.items[0].string(kSecAttrAccessible) == thisDeviceOnly)
  }

  @Test(arguments: ["app:no-auth", "app"]) func readingKeepsTheItemOnThisDevice(service: String)
    async throws
  {
    let keychain = FakeKeychain()
    keychain.put(expoItem("key", "value", service: service))
    let secrets = SecretStore(keychain: keychain)
    #expect(try await secrets.get("key") == "value")
    #expect(keychain.items[0].string(kSecAttrAccessible) == thisDeviceOnly)
    #expect(try await secrets.get("key") == "value")
    if service == "app:no-auth" { #expect(keychain.calls.count { $0.name == "update" } == 1) }
  }

  @Test func aNewInstallationStartsWithoutTheSecretsOfTheOneBefore() async throws {
    let folder = try TemporaryFolder()
    let keychain = FakeKeychain()
    for key in ["ryco.hostedHub.sessionToken", "a.key.nobody.knows"] {
      keychain.put(expoItem(key, "old"))
    }
    keychain.put(expoItem("other", "kept", service: "someone.else"))
    let store = AppDatabases(documentsDirectory: folder.url).keyValueStore()
    // Whatever writes first must not make the installation look like an old one.
    try await store.setItem("preferences", "{}")
    #expect(
      try await SecretStore(keychain: keychain, keyValueStore: store)
        .get("ryco.hostedHub.sessionToken") == nil)
    #expect(keychain.items.count == 1)
    #expect(keychain.calls.first?.name == "delete")

    // The next start finds what this installation saved.
    #expect(await SecretStore(keychain: keychain, keyValueStore: store).set("key", "new"))
    #expect(try await SecretStore(keychain: keychain, keyValueStore: store).get("key") == "new")
  }

  @Test func aPurgeTheKeychainRefusedHandsOutNothingAndRunsAgain() async throws {
    let folder = try TemporaryFolder()
    let keychain = FakeKeychain()
    keychain.put(expoItem("key", "old"))
    let store = AppDatabases(documentsDirectory: folder.url).keyValueStore()
    let secrets = SecretStore(keychain: keychain, keyValueStore: store)
    keychain.failure = errSecInteractionNotAllowed
    await #expect(throws: KeychainError.self) { try await secrets.get("key") }
    keychain.failure = nil
    #expect(try await secrets.get("key") == nil)
    #expect(keychain.items.isEmpty)
  }

  @Test func anUpdateFromTheExpoAppKeepsItsSecrets() async throws {
    let folder = try TemporaryFolder()
    let directory = folder.url.appending(path: "SQLite")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let fixtures = try #require(Bundle.module.url(forResource: "Fixtures", withExtension: nil))
    try FileManager.default.copyItem(
      at: fixtures.appending(path: "expo-kv.sqlite"),
      to: directory.appending(path: "ExpoSQLiteStorage"))
    let keychain = FakeKeychain()
    keychain.put(expoItem("ryco.hostedHub.sessionToken", "token"))
    let secrets = SecretStore(
      keychain: keychain,
      keyValueStore: AppDatabases(documentsDirectory: folder.url).keyValueStore())
    #expect(try await secrets.get("ryco.hostedHub.sessionToken") == "token")
  }

  @Test(arguments: ["app", "app:auth"]) func olderAliasesAreReadAndDeleted(service: String)
    async throws
  {
    let keychain = FakeKeychain()
    keychain.put(expoItem("key", "old", service: service))
    let secrets = SecretStore(keychain: keychain)
    #expect(try await secrets.get("key") == "old")
    #expect(await secrets.set("key", "new"))
    #expect(keychain.items.map { $0.string(kSecAttrService) } == ["app:no-auth"])
    try await secrets.remove("key")
    #expect(try await secrets.get("key") == nil)
    #expect(keychain.items.isEmpty)
  }

  @Test func aLockedKeychainIsNotAnAbsentSecret() async throws {
    let keychain = FakeKeychain()
    keychain.failure = errSecInteractionNotAllowed
    let secrets = SecretStore(keychain: keychain)
    await #expect(throws: KeychainError.status(errSecInteractionNotAllowed)) {
      try await secrets.get("key")
    }
    await #expect(throws: KeychainError.self) { try await secrets.remove("key") }
    #expect(await secrets.set("key", "value") == false)
    await #expect(throws: KeychainError.invalidKey) { try await secrets.get("") }
  }

  @Test func keysAreSanitizedLikeSanitizeSecretKey() {
    #expect(SecretStore.storedKey("ryco.hostedHub.sessionToken") == "ryco.hostedHub.sessionToken")
    #expect(SecretStore.storedKey("a_b:c-d") == "a_005fb_003ac-d")
    #expect(SecretStore.storedKey("ü👋") == "_00fc_d83d_dc4b")
  }
}

@Suite struct SessionCredentialsTests {
  @Test func hydratesOnceFromTheKeychain() async throws {
    let keychain = FakeKeychain()
    let secrets = SecretStore(keychain: keychain)
    _ = await secrets.set(SessionCredentials.tokenKey, "saved")
    let session = SessionCredentials(secrets: secrets)
    #expect(session.readBearerToken() == nil)
    keychain.failure = errSecInteractionNotAllowed
    await #expect(throws: SessionCredentials.Failure.storeUnavailable) {
      try await session.hydrate()
    }
    keychain.failure = nil
    try await session.hydrate()
    #expect(session.readBearerToken() == "saved")
  }

  @Test func aNewerTokenBeatsTheHydratedOne() async throws {
    let secrets = SecretStore(keychain: FakeKeychain())
    _ = await secrets.set(SessionCredentials.tokenKey, "saved")
    let session = SessionCredentials(secrets: secrets)
    async let hydration: Void = session.hydrate()
    session.writeBearerToken("new")
    try await hydration
    #expect(session.readBearerToken() == "new")
  }

  @Test func hydratingRightAfterAWriteKeepsTheNewToken() async throws {
    for _ in 0..<200 {
      let secrets = SecretStore(keychain: FakeKeychain())
      _ = await secrets.set(SessionCredentials.tokenKey, "saved")
      let session = SessionCredentials(secrets: secrets)
      session.writeBearerToken("new")
      try await session.hydrate()
      #expect(session.readBearerToken() == "new")
    }
  }

  @Test func writesLandInCallOrder() async throws {
    let secrets = SecretStore(keychain: FakeKeychain())
    let session = SessionCredentials(secrets: secrets)
    for index in 0..<50 { session.writeBearerToken("token-\(index)") }
    try await session.clearBearerToken()
    #expect(session.readBearerToken() == nil)
    #expect(try await secrets.get(SessionCredentials.tokenKey) == nil)
  }

  @Test func aSignOutTheKeychainRefusedIsReported() async throws {
    let keychain = FakeKeychain()
    let session = SessionCredentials(secrets: SecretStore(keychain: keychain))
    keychain.failure = errSecInteractionNotAllowed
    await #expect(throws: SessionCredentials.Failure.notCleared) {
      try await session.clearBearerToken()
    }
    #expect(session.readBearerToken() == nil)
  }

  @Test func aCommitCountsOnlyOnceSaved() async throws {
    let keychain = FakeKeychain()
    let session = SessionCredentials(secrets: SecretStore(keychain: keychain))
    keychain.failure = errSecInteractionNotAllowed
    #expect(await session.commitBearerToken("a") == false)
    #expect(session.readBearerToken() == nil)
    keychain.failure = nil
    #expect(await session.commitBearerToken("b"))
    #expect(session.readBearerToken() == "b")
  }
}

@Suite struct E2eeSecureStoreTests {
  private let folder: TemporaryFolder
  private let keyValueStore: KeyValueStore
  private let keychain = FakeKeychain()

  init() throws {
    folder = try TemporaryFolder()
    keyValueStore = AppDatabases(documentsDirectory: folder.url).keyValueStore()
  }

  private func putExpoSecret() {
    let key = Data("ryco.e2ee.agreementKey.v1".utf8)
    keychain.put([
      kSecClass: kSecClassGenericPassword, kSecAttrService: "ryco.e2ee.v1:no-auth",
      kSecAttrGeneric: key, kSecAttrAccount: key, kSecValueData: Data("secret".utf8),
      kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ])
  }

  @Test func keepsWhatThisInstallationWrote() async throws {
    putExpoSecret()
    try await keyValueStore.setItem("ryco.e2ee.install.v1", "1")
    let store = E2eeSecureStore(keyValueStore: keyValueStore, keychain: keychain)
    #expect(try await store.get(.agreementSecret) == "secret")
    try await store.set(.trustDocument, "{}")
    let written = try #require(
      keychain.items.first { $0.data(kSecAttrAccount) == Data("ryco.e2ee.trustDocument.v1".utf8) })
    #expect(written.string(kSecAttrService) == "ryco.e2ee.v1:no-auth")
    #expect(
      written.string(kSecAttrAccessible)
        == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
  }

  @Test func destroysAnEarlierInstallationsKeysUnread() async throws {
    putExpoSecret()
    let store = E2eeSecureStore(keyValueStore: keyValueStore, keychain: keychain)
    #expect(try await store.get(.agreementSecret) == nil)
    #expect(keychain.items.isEmpty)
    #expect(keychain.calls.first?.name == "delete")
    #expect(try await keyValueStore.getItem("ryco.e2ee.install.v1") == "1")
  }

  @Test func aFailedPurgeStaysUnmarkedAndRunsAgain() async throws {
    putExpoSecret()
    keychain.failure = errSecInteractionNotAllowed
    let store = E2eeSecureStore(keyValueStore: keyValueStore, keychain: keychain)
    await #expect(throws: E2eeSecureStore.Failure.self) { try await store.get(.agreementSecret) }
    #expect(try await keyValueStore.getItem("ryco.e2ee.install.v1") == nil)
    keychain.failure = nil
    #expect(try await store.get(.agreementSecret) == nil)
    #expect(keychain.items.isEmpty)
  }

  @Test func destroyRemovesEveryName() async throws {
    let store = E2eeSecureStore(keyValueStore: keyValueStore, keychain: keychain)
    for key in E2eeSecureStore.Key.allCases { try await store.set(key, "x") }
    #expect(keychain.items.count == 5)
    try await store.destroy()
    #expect(keychain.items.isEmpty)
  }
}

@Suite struct PushKeyStoreTests {
  private let group = "TEAM.example.app.push"

  @Test func readsTheItemTheExpoModuleWrote() throws {
    let keychain = FakeKeychain()
    let secret = Data(repeating: 7, count: 32)
    // The module's `Codable` record, spelled out.
    let json =
      #"{"privateKey":"\#(secret.base64EncodedString())","enrollmentId":"e1","sound":true}"#
    keychain.put([
      kSecClass: kSecClassGenericPassword, kSecAttrService: "dev.ryco.push",
      kSecAttrAccount: "push-key-v1", kSecAttrAccessGroup: group, kSecValueData: Data(json.utf8),
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ])
    let record = try #require(try PushKeyStore(accessGroup: group, keychain: keychain).read())
    #expect(record == PushKeyRecord(privateKey: secret, enrollmentId: "e1", sound: true))
    #expect(try record.publicKey().count == 43)
    let other = PushKeyStore(accessGroup: "TEAM.other", keychain: keychain)
    #expect(try other.read() == nil)
  }

  @Test func ensureKeepsAKeyAndReplacesACorruptOne() throws {
    let keychain = FakeKeychain()
    let store = PushKeyStore(accessGroup: group, keychain: keychain)
    let first = try store.ensure()
    #expect(try store.ensure() == first)
    let item = keychain.items[0]
    #expect(item.string(kSecAttrService) == "dev.ryco.push")
    #expect(item.string(kSecAttrAccount) == "push-key-v1")
    #expect(item.string(kSecAttrAccessGroup) == group)
    #expect(
      item.string(kSecAttrAccessible)
        == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    _ = keychain.update([:], [kSecValueData as String: Data("junk".utf8)])
    #expect(throws: PushKeyStoreError.corrupt) { try store.read() }
    #expect(try store.ensure() != first)
    #expect(keychain.items.count == 1)
    keychain.failure = errSecInteractionNotAllowed
    #expect(throws: PushKeyStoreError.keychain(errSecInteractionNotAllowed)) {
      try store.ensure()
    }
  }

  @Test func badgeCountsAreTheirOwnItem() throws {
    let keychain = FakeKeychain()
    let store = PushBadgeStore(accessGroup: group, keychain: keychain)
    #expect(store.read() == [:])
    try store.write(["env-1": 3])
    #expect(store.read() == ["env-1": 3])
    #expect(keychain.items[0].string(kSecAttrAccount) == "badge-counts-v1")
    try store.write([:])
    #expect(keychain.items.isEmpty)
  }

  @Test func theGroupComesFromInfoPlist() {
    #expect(pushAccessGroup(in: ["RycoPushKeychainGroup": group]) == group)
    #expect(pushAccessGroup(in: ["RycoPushKeychainGroup": "$(AppIdentifierPrefix)x"]) == nil)
    #expect(pushAccessGroup(in: ["RycoPushKeychainGroup": ""]) == nil)
    #expect(pushAccessGroup(in: nil) == nil)
  }
}
