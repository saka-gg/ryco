import Foundation
import Security

/// The Secure Enclave P-256 key that signs DPoP proofs and is the relay
/// encryption's client identity. Ported from
/// `apps/mobile/modules/ryco-device-key/ios/RycoDeviceKeyModule.swift`, on the
/// same key.
///
/// The private key is made inside the Secure Enclave and cannot be exported.
/// Without one this fails: a software key would reduce DPoP to plain bearer
/// assurance, so there is no fallback. The simulator on a Mac with one has it.
public struct DeviceKey: Sendable {
  public struct Info: Equatable, Sendable {
    /// X9.63 uncompressed point, `0x04 ‖ X(32) ‖ Y(32)`.
    public let publicKey: Data
    /// The runtime's name for where the key lives; always `secure-enclave`.
    public let backing = "secure-enclave"
  }

  private let vault: any DeviceKeyVault
  private let worker = SerialWorker(label: "dev.ryco.platform.device-key")

  public init() {
    self.init(vault: SecureEnclaveVault())
  }

  init(vault: any DeviceKeyVault) {
    self.vault = vault
  }

  /// The existing key, or a new one.
  ///
  /// A key found under the tag is measured first. A software key is replaced. A
  /// key that cannot be measured is refused and kept: deleting it could orphan
  /// a good key on every launch.
  public func ensureKey() async throws -> Info {
    try await worker.run { [vault] in
      var key = try vault.load()
      if let existing = key {
        switch vault.residency(of: existing) {
        case .secureEnclave: break
        case .software:
          vault.delete()
          key = nil
        case .unknown: throw DeviceKeyError.residencyUnverifiable
        }
      }
      let resolved = try key ?? vault.create()
      guard vault.residency(of: resolved) == .secureEnclave else {
        throw DeviceKeyError.enclaveUnavailable
      }
      return Info(publicKey: try Self.publicKey(of: resolved))
    }
  }

  /// ECDSA over SHA-256 of `payload`, as ASN.1 DER. The runtime converts it to
  /// the raw `r ‖ s` that ES256 needs.
  public func sign(_ payload: Data) async throws -> Data {
    try await worker.run { [vault] in
      guard let key = try vault.load() else { throw DeviceKeyError.keyMissing }
      let algorithm = SecKeyAlgorithm.ecdsaSignatureMessageX962SHA256
      guard SecKeyIsAlgorithmSupported(key, .sign, algorithm) else {
        throw DeviceKeyError.algorithmUnsupported
      }
      guard let signature = SecKeyCreateSignature(key, algorithm, payload as CFData, nil) else {
        throw DeviceKeyError.signing
      }
      return signature as Data
    }
  }

  public func deleteKey() async throws {
    try await worker.run { [vault] in vault.delete() }
  }

  private static func publicKey(of key: SecKey) throws -> Data {
    guard let publicKey = SecKeyCopyPublicKey(key),
      let representation = SecKeyCopyExternalRepresentation(publicKey, nil)
    else { throw DeviceKeyError.publicKeyUnavailable }
    return representation as Data
  }
}

/// Fixed messages: no key material, payload or platform detail.
public enum DeviceKeyError: Error, Equatable, LocalizedError {
  case enclaveUnavailable
  case accessControl
  case keychain(OSStatus)
  case keyMissing
  case publicKeyUnavailable
  case algorithmUnsupported
  case signing
  case residencyUnverifiable

  public var errorDescription: String? {
    switch self {
    case .enclaveUnavailable: "Secure Enclave is unavailable on this device."
    case .accessControl: "Secure Enclave access control could not be created."
    case .keychain: "The device key could not be read from the keychain."
    case .keyMissing: "No device key exists."
    case .publicKeyUnavailable: "The device public key could not be read."
    case .algorithmUnsupported: "The device key does not support ES256 signing."
    case .signing: "The device key could not sign the request."
    case .residencyUnverifiable: "The device key's hardware backing could not be verified."
    }
  }
}

enum DeviceKeyResidency {
  case secureEnclave
  /// Positively measured outside the Secure Enclave.
  case software
  /// The attribute could not be read.
  case unknown
}

/// Where the key is kept; tests put another one here.
protocol DeviceKeyVault: Sendable {
  func load() throws -> SecKey?
  func create() throws -> SecKey
  func delete()
  func residency(of key: SecKey) -> DeviceKeyResidency
}

struct SecureEnclaveVault: DeviceKeyVault {
  /// Never change this: it would orphan every signed-in phone's key.
  static let applicationTag = Data("dev.ryco.hostedhub.dpop.p256".utf8)

  static var query: [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrApplicationTag as String: applicationTag,
    ]
    #if os(macOS)
      query[kSecUseDataProtectionKeychain as String] = true
    #endif
    return query
  }

  /// No biometry or user presence: a proof is signed for every request.
  /// This-device-only keeps the key out of backups and off other devices.
  static func creationAttributes() throws -> [String: Any] {
    guard
      let access = SecAccessControlCreateWithFlags(
        kCFAllocatorDefault, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil)
    else { throw DeviceKeyError.accessControl }
    return [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: applicationTag,
        kSecAttrAccessControl as String: access,
      ] as [String: Any],
    ]
  }

  func load() throws -> SecKey? {
    var query = Self.query
    query[kSecReturnRef as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
      throw DeviceKeyError.keychain(status)
    }
    return (item as! SecKey)
  }

  func create() throws -> SecKey {
    guard let key = SecKeyCreateRandomKey(try Self.creationAttributes() as CFDictionary, nil) else {
      throw DeviceKeyError.enclaveUnavailable
    }
    return key
  }

  func delete() {
    SecItemDelete(Self.query as CFDictionary)
  }

  /// The query matches the tag alone, so only this tells an enclave key from a
  /// software key saved under the same tag.
  func residency(of key: SecKey) -> DeviceKeyResidency {
    guard let attributes = SecKeyCopyAttributes(key) as? [String: Any] else { return .unknown }
    guard let token = attributes[kSecAttrTokenID as String] else { return .software }
    guard let token = token as? String else { return .unknown }
    return token == kSecAttrTokenIDSecureEnclave as String ? .secureEnclave : .software
  }
}
