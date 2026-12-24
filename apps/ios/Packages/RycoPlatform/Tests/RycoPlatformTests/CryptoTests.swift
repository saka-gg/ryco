import CryptoKit
import Foundation
import Testing

@testable import RycoPlatform

@Suite struct RelayCryptoTests {
  @Test func x25519RFC7748() throws {
    let alice = Data(hex: "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
    let bob = Data(hex: "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
    let alicePublic = try RelayCrypto.x25519PublicKey(secretKey: alice)
    let bobPublic = try RelayCrypto.x25519PublicKey(secretKey: bob)
    #expect(alicePublic.hex == "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
    #expect(bobPublic.hex == "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
    let shared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
    #expect(
      try RelayCrypto.x25519SharedSecret(secretKey: alice, publicKey: bobPublic).hex == shared)
    #expect(
      try RelayCrypto.x25519SharedSecret(secretKey: bob, publicKey: alicePublic).hex == shared)
  }

  @Test func lowOrderPointsAbort() throws {
    let cases = try RepositoryFixtures.e2ee("f17-key-material-validation")
      .filter { ($0["name"] as! String).hasPrefix("x25519-all-zero") }
    #expect(cases.count == 2)
    for item in cases {
      let inputs = item.object("inputs")
      #expect(throws: RelayCrypto.Failure.invalidSharedSecret) {
        try RelayCrypto.x25519SharedSecret(
          secretKey: inputs.bytes("testOnlyClientEphemeralSecretKey"),
          publicKey: inputs.bytes("lowOrderPublicKey"))
      }
    }
  }

  @Test func chaChaPolyRFC8439() throws {
    let key = Data(0x80...0x9f)
    let nonce = Data(hex: "070000004041424344454647")
    let aad = Data(hex: "50515253c0c1c2c3c4c5c6c7")
    let plaintext = Data(
      "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
        .utf8)
    let sealed = try RelayCrypto.seal(key: key, nonce: nonce, plaintext: plaintext, aad: aad)
    #expect(sealed.startIndex == 0)
    #expect(sealed.prefix(16).hex == "d31a8d34648e60db7b86afbc53ef7ec2")
    #expect(sealed.suffix(16).hex == "1ae10b594f09e26a7e902ecbd0600691")
    #expect(try RelayCrypto.open(key: key, nonce: nonce, ciphertext: sealed, aad: aad) == plaintext)
    for index in [0, sealed.count - 1] {
      var tampered = sealed
      tampered[index] ^= 1
      #expect(throws: RelayCrypto.Failure.authentication) {
        try RelayCrypto.open(key: key, nonce: nonce, ciphertext: tampered, aad: aad)
      }
    }
    #expect(throws: RelayCrypto.Failure.authentication) {
      try RelayCrypto.open(key: key, nonce: nonce, ciphertext: Data(count: 15), aad: aad)
    }
    #expect(throws: RelayCrypto.Failure.invalidLength) {
      try RelayCrypto.seal(key: key, nonce: Data(count: 24), plaintext: plaintext, aad: aad)
    }
  }

  /// Fixture family 8: each envelope is a 15-byte header, whose last 12 bytes
  /// are the nonce, then the ciphertext.
  @Test func recordFixtures() throws {
    var opened = 0
    for item in try RepositoryFixtures.e2ee("f08-record-protection") {
      guard let records = (item["expected"] as? [String: Any])?["records"] as? [[String: Any]]
      else { continue }
      let key = item.object("inputs").bytes("aeadKey")
      for record in records {
        let envelope = record.bytes("envelope")
        let nonce = Data(envelope[3..<15])
        let aad = record.bytes("aad")
        let plaintext = try RelayCrypto.open(
          key: key, nonce: nonce, ciphertext: envelope.dropFirst(15), aad: aad)
        #expect(plaintext.dropFirst() == record.bytes("innerBody"))
        #expect(
          try RelayCrypto.seal(key: key, nonce: nonce, plaintext: plaintext, aad: aad)
            == envelope.dropFirst(15))
        opened += 1
      }
    }
    #expect(opened == 4)
  }

  @Test func hashAndHMACVectors() {
    #expect(
      RelayCrypto.sha256(Data("abc".utf8)).hex
        == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    #expect(
      RelayCrypto.sha256(Data()).hex
        == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    // RFC 4231, cases 1 and 2.
    #expect(
      RelayCrypto.hmacSHA256(key: Data(repeating: 0x0b, count: 20), message: Data("Hi There".utf8))
        .hex == "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7")
    #expect(
      RelayCrypto.hmacSHA256(
        key: Data("Jefe".utf8), message: Data("what do ya want for nothing?".utf8)
      ).hex == "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")
  }

  @Test func hkdfRFC5869() throws {
    let ikm = Data(repeating: 0x0b, count: 22)
    let first = RelayCrypto.hkdfExtract(salt: Data(0x00...0x0c), inputKeyMaterial: ikm)
    #expect(first.hex == "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5")
    #expect(
      try RelayCrypto.hkdfExpand(
        pseudoRandomKey: first, info: Data(0xf0...0xf9), outputByteCount: 42
      ).hex
        == "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")
    // Case 3: no salt and no info.
    #expect(
      try RelayCrypto.hkdf(inputKeyMaterial: ikm, salt: Data(), info: Data(), outputByteCount: 42)
        .hex
        == "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8")
    #expect(throws: RelayCrypto.Failure.invalidLength) {
      try RelayCrypto.hkdfExpand(
        pseudoRandomKey: first, info: Data(), outputByteCount: 255 * 32 + 1)
    }
  }

  @Test func randomBytesAreBounded() throws {
    #expect(try RelayCrypto.randomBytes(0).isEmpty)
    #expect(try RelayCrypto.randomBytes(1024).count == 1024)
    #expect(try RelayCrypto.randomBytes(32) != RelayCrypto.randomBytes(32))
    #expect(throws: RelayCrypto.Failure.invalidLength) { try RelayCrypto.randomBytes(1025) }
    #expect(throws: RelayCrypto.Failure.invalidLength) { try RelayCrypto.randomBytes(-1) }
  }

  /// Fixture family 15: the published Noise vectors, reproduced on these
  /// primitives alone, through the handshake and the messages after it.
  @Test func noiseVectors() throws {
    let cases = try RepositoryFixtures.e2ee("f15-noise-core-vectors")
    #expect(cases.count == 4)
    for item in cases {
      let inputs = item.object("inputs")
      let expected = item.object("expected")
      let pattern = inputs["pattern"] as! String
      let responderStatic = inputs.bytes("testOnlyResponderStaticSecretKey")
      let initiatorEphemeral = inputs.bytes("testOnlyInitiatorEphemeralSecretKey")
      let responderEphemeral = inputs.bytes("testOnlyResponderEphemeralSecretKey")
      let rs = try RelayCrypto.x25519PublicKey(secretKey: responderStatic)
      let ei = try RelayCrypto.x25519PublicKey(secretKey: initiatorEphemeral)
      let er = try RelayCrypto.x25519PublicKey(secretKey: responderEphemeral)
      let payloads = inputs.byteList("handshakePayloads")

      var noise = MiniNoise(name: inputs["protocolName"] as! String)
      noise.mixHash(inputs.bytes("initiatorPrologue"))
      var first = ei
      var second = er
      if pattern == "IK" {
        let initiatorStatic = inputs.bytes("testOnlyInitiatorStaticSecretKey")
        let si = try RelayCrypto.x25519PublicKey(secretKey: initiatorStatic)
        noise.mixHash(rs)
        noise.mixHash(ei)
        try noise.mixKey(initiatorEphemeral, rs)
        first += try noise.encryptAndHash(si)
        try noise.mixKey(initiatorStatic, rs)
        first += try noise.encryptAndHash(payloads[0])
        noise.mixHash(er)
        try noise.mixKey(responderEphemeral, ei)
        try noise.mixKey(responderEphemeral, si)
      } else {
        noise.mixHash(ei)
        first += try noise.encryptAndHash(payloads[0])
        noise.mixHash(er)
        try noise.mixKey(responderEphemeral, ei)
        second += try noise.encryptAndHash(rs)
        try noise.mixKey(responderStatic, ei)
      }
      second += try noise.encryptAndHash(payloads[1])
      #expect([first, second] == expected.byteList("handshakeMessages"))

      let okm = try RelayCrypto.hkdf(
        inputKeyMaterial: Data(), salt: noise.chainingKey, info: Data(), outputByteCount: 64)
      let keys = [Data(okm.prefix(32)), Data(okm.suffix(32))]
      let transport = try inputs.byteList("transportPayloads").enumerated().map { index, payload in
        try RelayCrypto.seal(
          key: keys[index % 2], nonce: MiniNoise.nonce(UInt64(index / 2)), plaintext: payload,
          aad: Data())
      }
      #expect(transport == expected.byteList("transportMessages"))
    }
  }
}

/// Noise's symmetric state, just enough for the vectors.
private struct MiniNoise {
  private(set) var chainingKey: Data
  private var hash: Data
  private var key: Data?
  private var counter: UInt64 = 0

  init(name: String) {
    let name = Data(name.utf8)
    hash = name.count <= 32 ? name + Data(count: 32 - name.count) : RelayCrypto.sha256(name)
    chainingKey = hash
  }

  mutating func mixHash(_ data: Data) { hash = RelayCrypto.sha256(hash + data) }

  mutating func mixKey(_ secretKey: Data, _ publicKey: Data) throws {
    let shared = try RelayCrypto.x25519SharedSecret(secretKey: secretKey, publicKey: publicKey)
    let okm = try RelayCrypto.hkdf(
      inputKeyMaterial: shared, salt: chainingKey, info: Data(), outputByteCount: 64)
    chainingKey = Data(okm.prefix(32))
    key = Data(okm.suffix(32))
    counter = 0
  }

  mutating func encryptAndHash(_ plaintext: Data) throws -> Data {
    var output = plaintext
    if let key {
      output = try RelayCrypto.seal(
        key: key, nonce: Self.nonce(counter), plaintext: plaintext, aad: hash)
      counter += 1
    }
    mixHash(output)
    return output
  }

  static func nonce(_ counter: UInt64) -> Data {
    Data(count: 4) + withUnsafeBytes(of: counter.littleEndian) { Data($0) }
  }
}

/// Why `RelayCrypto` has no Ed25519: the protocol's strict rules refuse
/// signatures under small-order public keys, which anyone can make for any
/// message without a private key, and CryptoKit accepts them. If this suite ever
/// fails on "accepts", CryptoKit has changed and the question is open again.
@Suite struct Ed25519StrictnessTests {
  private func cryptoKitAccepts(_ publicKey: String, _ message: String, _ signature: String)
    -> Bool
  {
    guard let key = try? Curve25519.Signing.PublicKey(rawRepresentation: Data(hex: publicKey))
    else { return false }
    return key.isValidSignature(Data(hex: signature), for: Data(hex: message))
  }

  private let control = "54b3607ae2ed2c13c9a37c9d439b14619c82c08c8997f09d8349d0816935042d"

  @Test func acceptsSmallOrderPublicKeys() {
    let forged =
      "7767a3242dc9b58bbc68488c1265cc6cc5f26c6f3c88a5d55e901b0734dca572"
      + "d20a1feb8ca954ab000000000000000000000000000000000000000000000000"
    #expect(
      cryptoKitAccepts(
        "0100000000000000000000000000000000000000000000000000000000000000", "7279636f", forged))
    #expect(
      cryptoKitAccepts(
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "7279636f0f", forged))
  }

  @Test func refusesTheOtherMalleableForms() {
    let r = "9107fd167b8823ef216e24d4d81aea6984e9225a2c2a748101272cda352dd56f"
    #expect(
      cryptoKitAccepts(
        control, "7279636f", r + "da5d36e28298213fdd543c398f06fbb365707e5960fe9288f8d5532b38b50800"
      ))
    // S + L.
    #expect(
      !cryptoKitAccepts(
        control, "7279636f", r + "c7312c3f9dfb3397b3f133dc6d00dac865707e5960fe9288f8d5532b38b50810"
      ))
    // A non-canonical R.
    #expect(
      !cryptoKitAccepts(
        control, "7279636f",
        "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"
          + "356f03befc2c0b7e1784dcfbf3a841a2dbd2abfc98706b03a37a9d6fd1c11409"))
  }
}
