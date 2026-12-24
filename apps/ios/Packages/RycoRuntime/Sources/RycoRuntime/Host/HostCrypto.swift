import CryptoKit
import Foundation

/// CryptoKit behind the hook the relay's end-to-end encryption has for native
/// code (`installE2eeNativePrimitives`). Nil means the input was rejected.
enum HostCrypto {
  private static let tagLength = 16

  static func x25519PublicKey(secretKey: Data) -> Data? {
    try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secretKey)
      .publicKey.rawRepresentation
  }

  static func x25519SharedSecret(secretKey: Data, publicKey: Data) -> Data? {
    guard
      let secret = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secretKey),
      let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey),
      let shared = try? secret.sharedSecretFromKeyAgreement(with: peer)
    else { return nil }
    return shared.withUnsafeBytes { Data($0) }
  }

  static func ed25519Verify(signature: Data, message: Data, publicKey: Data) -> Bool {
    guard let key = try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey) else {
      return false
    }
    return key.isValidSignature(signature, for: message)
  }

  /// `signature` is raw `r || s`, `publicKey` X9.63 uncompressed.
  static func p256Verify(signature: Data, message: Data, publicKey: Data) -> Bool {
    guard
      let key = try? P256.Signing.PublicKey(x963Representation: publicKey),
      let signature = try? P256.Signing.ECDSASignature(rawRepresentation: signature)
    else { return false }
    return key.isValidSignature(signature, for: message)
  }

  /// The ciphertext with its 16-byte tag after it.
  static func chachaSeal(key: Data, nonce: Data, plaintext: Data, aad: Data) -> Data? {
    guard
      key.count == 32,
      let nonce = try? ChaChaPoly.Nonce(data: nonce),
      let box = try? ChaChaPoly.seal(
        plaintext, using: SymmetricKey(data: key), nonce: nonce, authenticating: aad)
    else { return nil }
    return box.ciphertext + box.tag
  }

  static func chachaOpen(key: Data, nonce: Data, ciphertext: Data, aad: Data) -> Data? {
    guard
      key.count == 32,
      ciphertext.count >= tagLength,
      let nonce = try? ChaChaPoly.Nonce(data: nonce),
      let box = try? ChaChaPoly.SealedBox(
        nonce: nonce, ciphertext: ciphertext.dropLast(tagLength), tag: ciphertext.suffix(tagLength))
    else { return nil }
    return try? ChaChaPoly.open(box, using: SymmetricKey(data: key), authenticating: aad)
  }
}
