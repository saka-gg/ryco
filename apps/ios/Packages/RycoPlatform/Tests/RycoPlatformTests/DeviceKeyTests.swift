import CryptoKit
import Foundation
import Security
import Testing

@testable import RycoPlatform

/// Hands out software keys and says whatever the test wants about where they live.
private final class FakeVault: DeviceKeyVault, @unchecked Sendable {
  var stored: SecKey?
  var residencies: [DeviceKeyResidency]
  var loadFailure: DeviceKeyError?
  private(set) var created = 0
  private(set) var deleted = 0

  init(stored: SecKey? = nil, residencies: [DeviceKeyResidency]) {
    self.stored = stored
    self.residencies = residencies
  }

  static func softwareKey() throws -> SecKey {
    try #require(
      SecKeyCreateRandomKey(
        [
          kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
          kSecAttrKeySizeInBits as String: 256,
        ] as CFDictionary, nil))
  }

  func load() throws -> SecKey? {
    if let loadFailure { throw loadFailure }
    return stored
  }

  func create() throws -> SecKey {
    created += 1
    let key = try Self.softwareKey()
    stored = key
    return key
  }

  func delete() {
    deleted += 1
    stored = nil
  }

  func residency(of key: SecKey) -> DeviceKeyResidency { residencies.removeFirst() }
}

/// The saved Secure Enclave key itself needs a signed app on a phone; see
/// `SecretStoreTests`.
@Suite struct DeviceKeyTests {
  @Test func makesOneKeyAndKeepsIt() async throws {
    let vault = FakeVault(residencies: [.secureEnclave, .secureEnclave, .secureEnclave])
    let key = DeviceKey(vault: vault)
    let first = try await key.ensureKey()
    #expect(first.publicKey.count == 65)
    #expect(first.publicKey.first == 4)
    #expect(first.backing == "secure-enclave")
    #expect(try await key.ensureKey() == first)
    #expect(vault.created == 1)

    let payload = Data("proof".utf8)
    let signature = try P256.Signing.ECDSASignature(
      derRepresentation: await key.sign(payload))
    let publicKey = try P256.Signing.PublicKey(x963Representation: first.publicKey)
    #expect(publicKey.isValidSignature(signature, for: payload))

    try await key.deleteKey()
    await #expect(throws: DeviceKeyError.keyMissing) { try await key.sign(payload) }
  }

  @Test func replacesASoftwareKey() async throws {
    let vault = FakeVault(
      stored: try FakeVault.softwareKey(), residencies: [.software, .secureEnclave])
    _ = try await DeviceKey(vault: vault).ensureKey()
    #expect(vault.deleted == 1)
    #expect(vault.created == 1)
  }

  @Test func refusesAndKeepsAKeyItCannotMeasure() async throws {
    let vault = FakeVault(stored: try FakeVault.softwareKey(), residencies: [.unknown])
    await #expect(throws: DeviceKeyError.residencyUnverifiable) {
      try await DeviceKey(vault: vault).ensureKey()
    }
    #expect(vault.deleted == 0)
    #expect(vault.created == 0)
  }

  @Test(arguments: [DeviceKeyResidency.software, .unknown])
  func neverReturnsANewKeyOutsideTheEnclave(residency: DeviceKeyResidency) async throws {
    let key = DeviceKey(vault: FakeVault(residencies: [residency]))
    await #expect(throws: DeviceKeyError.enclaveUnavailable) { try await key.ensureKey() }
  }

  @Test func aLockedKeychainMakesNoNewKey() async throws {
    let vault = FakeVault(residencies: [])
    vault.loadFailure = .keychain(errSecInteractionNotAllowed)
    await #expect(throws: DeviceKeyError.keychain(errSecInteractionNotAllowed)) {
      try await DeviceKey(vault: vault).ensureKey()
    }
    #expect(vault.created == 0)
  }

  @Test func usesTheExpoModulesTagAndAttributes() throws {
    let tag = Data("dev.ryco.hostedhub.dpop.p256".utf8)
    #expect(SecureEnclaveVault.query[kSecAttrApplicationTag as String] as? Data == tag)
    let attributes = try SecureEnclaveVault.creationAttributes()
    #expect(
      attributes[kSecAttrTokenID as String] as? String == kSecAttrTokenIDSecureEnclave as String)
    #expect(attributes[kSecAttrKeySizeInBits as String] as? Int == 256)
    let privateKey = try #require(attributes[kSecPrivateKeyAttrs as String] as? [String: Any])
    #expect(privateKey[kSecAttrIsPermanent as String] as? Bool == true)
    #expect(privateKey[kSecAttrApplicationTag as String] as? Data == tag)
    // Security describes the protection class ("aku") and the usage in the control's text.
    let access = String(describing: privateKey[kSecAttrAccessControl as String]!)
    #expect(access.contains(kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String))
  }

  @Test func measuresResidencyFromTheRealAttributes() throws {
    let vault = SecureEnclaveVault()
    #expect(vault.residency(of: try FakeVault.softwareKey()) == .software)
  }

  @Test(.enabled(if: SecureEnclave.isAvailable)) func measuresARealEnclaveKey() throws {
    // Not saved, so it needs no entitlement.
    let key = SecKeyCreateRandomKey(
      [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: false],
      ] as CFDictionary, nil)
    #expect(SecureEnclaveVault().residency(of: try #require(key)) == .secureEnclave)
  }

  @Test func labels() {
    #expect(DeviceLabel.bounded("  Ada's iPhone\n") == "Ada's iPhone")
    #expect(DeviceLabel.bounded("  ") == "Ryco mobile")
    #expect(DeviceLabel.bounded(String(repeating: "👋", count: 70)).unicodeScalars.count == 64)
  }
}
