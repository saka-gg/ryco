import CryptoKit
import Foundation
import Security

/// Byte-in, byte-out primitives for the relay encryption
/// (docs/relay-e2ee-protocol.md §14.3, §14.7). The protocol stays in TypeScript.
///
/// There is no Ed25519 verification here on purpose. The protocol requires
/// strict verification (`zip215: false`), and CryptoKit accepts signatures under
/// small-order public keys, which strict verification refuses. The TypeScript
/// implementation keeps that job; `Ed25519StrictnessTests` holds the evidence.
public enum RelayCrypto {
  public enum Failure: Error, Equatable {
    case invalidLength
    /// The shared secret would be all zeros (§8.1): abort the handshake.
    case invalidSharedSecret
    /// The tag did not match; no plaintext is returned.
    case authentication
    case randomSource
  }

  static let keyBytes = 32
  static let nonceBytes = 12
  static let tagBytes = 16

  // MARK: X25519 (RFC 7748)

  public static func x25519PublicKey(secretKey: Data) throws -> Data {
    try x25519Key(secretKey).publicKey.rawRepresentation
  }

  public static func x25519SharedSecret(secretKey: Data, publicKey: Data) throws -> Data {
    let key = try x25519Key(secretKey)
    guard publicKey.count == keyBytes,
      let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey)
    else { throw Failure.invalidLength }
    guard let shared = try? key.sharedSecretFromKeyAgreement(with: peer) else {
      throw Failure.invalidSharedSecret
    }
    let bytes = shared.withUnsafeBytes { Data($0) }
    guard bytes.contains(where: { $0 != 0 }) else { throw Failure.invalidSharedSecret }
    return bytes
  }

  // MARK: ChaCha20-Poly1305 (RFC 8439)

  /// Ciphertext followed by the 16-byte tag.
  public static func seal(key: Data, nonce: Data, plaintext: Data, aad: Data) throws -> Data {
    let box = try ChaChaPoly.seal(
      plaintext, using: aeadKey(key), nonce: aeadNonce(nonce), authenticating: aad)
    // The box's own parts are slices; callers may index what they get from zero.
    var sealed = Data(capacity: plaintext.count + tagBytes)
    sealed.append(box.ciphertext)
    sealed.append(box.tag)
    return sealed
  }

  public static func open(key: Data, nonce: Data, ciphertext: Data, aad: Data) throws -> Data {
    guard ciphertext.count >= tagBytes else { throw Failure.authentication }
    let box = try ChaChaPoly.SealedBox(
      nonce: aeadNonce(nonce), ciphertext: ciphertext.dropLast(tagBytes),
      tag: ciphertext.suffix(tagBytes))
    let key = try aeadKey(key)
    guard let plaintext = try? ChaChaPoly.open(box, using: key, authenticating: aad) else {
      throw Failure.authentication
    }
    return plaintext
  }

  // MARK: SHA-256, HMAC (RFC 2104), HKDF (RFC 5869)

  public static func sha256(_ message: Data) -> Data {
    Data(SHA256.hash(data: message))
  }

  public static func hmacSHA256(key: Data, message: Data) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: message, using: SymmetricKey(data: key)))
  }

  /// HKDF-Extract is HMAC with the salt as its key; an empty salt means 32 zero bytes.
  public static func hkdfExtract(salt: Data, inputKeyMaterial: Data) -> Data {
    hmacSHA256(key: salt.isEmpty ? Data(count: keyBytes) : salt, message: inputKeyMaterial)
  }

  public static func hkdfExpand(
    pseudoRandomKey: Data, info: Data, outputByteCount: Int
  ) throws -> Data {
    guard pseudoRandomKey.count >= keyBytes, (1...255 * keyBytes).contains(outputByteCount) else {
      throw Failure.invalidLength
    }
    return HKDF<SHA256>.expand(
      pseudoRandomKey: SymmetricKey(data: pseudoRandomKey), info: info,
      outputByteCount: outputByteCount
    ).withUnsafeBytes { Data($0) }
  }

  public static func hkdf(
    inputKeyMaterial: Data, salt: Data, info: Data, outputByteCount: Int
  ) throws -> Data {
    try hkdfExpand(
      pseudoRandomKey: hkdfExtract(salt: salt, inputKeyMaterial: inputKeyMaterial), info: info,
      outputByteCount: outputByteCount)
  }

  // MARK: Random bytes

  /// At most 1024 bytes, the limit expo-crypto has.
  public static func randomBytes(_ count: Int) throws -> Data {
    guard (0...1024).contains(count) else { throw Failure.invalidLength }
    var bytes = [UInt8](repeating: 0, count: count)
    guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else {
      throw Failure.randomSource
    }
    return Data(bytes)
  }

  private static func x25519Key(_ secretKey: Data) throws -> Curve25519.KeyAgreement.PrivateKey {
    guard secretKey.count == keyBytes else { throw Failure.invalidLength }
    return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secretKey)
  }

  private static func aeadKey(_ key: Data) throws -> SymmetricKey {
    guard key.count == keyBytes else { throw Failure.invalidLength }
    return SymmetricKey(data: key)
  }

  private static func aeadNonce(_ nonce: Data) throws -> ChaChaPoly.Nonce {
    guard nonce.count == nonceBytes else { throw Failure.invalidLength }
    return try ChaChaPoly.Nonce(data: nonce)
  }
}
