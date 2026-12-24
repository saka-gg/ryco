import AuthenticationServices
import Foundation
import Testing

@testable import RycoPlatform

@Suite struct PasskeyRequestTests {
  /// As `encodeAuthenticationRequest` writes it.
  private let authentication = #"""
    {"challenge":"AQID","rpId":"example.com","timeout":60000,"userVerification":"required",
     "allowCredentials":[{"type":"public-key","id":"BAUG","transports":["usb","internal"]}],
     "extensions":{"appid":"x"}}
    """#
  private let registration = #"""
    {"challenge":"AQID","rp":{"id":"example.com","name":"Ryco"},
     "user":{"id":"BwgJ","name":"ada","displayName":"Ada"},
     "pubKeyCredParams":[{"type":"public-key","alg":-7},{"type":"public-key","alg":-257}],
     "excludeCredentials":[{"type":"public-key","id":"BAUG"}],
     "authenticatorSelection":{"residentKey":"required","userVerification":"preferred"},
     "attestation":"none"}
    """#

  private func decode<Request: Decodable>(_ json: String) throws -> Request {
    try JSONDecoder().decode(Request.self, from: Data(json.utf8))
  }

  @Test func authenticationOffersPasskeyAndSecurityKey() throws {
    let request: PasskeyAuthenticationRequest = try decode(authentication)
    let requests = try request.systemRequests()
    #expect(requests.count == 2)
    let platform = try #require(
      requests[0] as? ASAuthorizationPlatformPublicKeyCredentialAssertionRequest)
    #expect(platform.challenge == Data([1, 2, 3]))
    #expect(platform.relyingPartyIdentifier == "example.com")
    #expect(platform.allowedCredentials.map(\.credentialID) == [Data([4, 5, 6])])
    #expect(platform.userVerificationPreference == .required)
    let key = try #require(
      requests[1] as? ASAuthorizationSecurityKeyPublicKeyCredentialAssertionRequest)
    #expect(key.allowedCredentials.map(\.credentialID) == [Data([4, 5, 6])])
    #expect(key.allowedCredentials[0].transports == [.usb])
  }

  @Test func registrationCarriesEveryOption() throws {
    let request: PasskeyRegistrationRequest = try decode(registration)
    let requests = try request.systemRequests()
    let platform = try #require(
      requests[0] as? ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest)
    #expect(platform.name == "ada")
    #expect(platform.userID == Data([7, 8, 9]))
    #expect(platform.excludedCredentials?.map(\.credentialID) == [Data([4, 5, 6])])
    let key = try #require(
      requests[1] as? ASAuthorizationSecurityKeyPublicKeyCredentialRegistrationRequest)
    #expect(key.displayName == "Ada")
    #expect(key.credentialParameters.map(\.algorithm.rawValue) == [-7, -257])
    #expect(key.residentKeyPreference == .required)
    #expect(key.attestationPreference == .none)
  }

  @Test func badOptionsNeverReachTheSheet() throws {
    var request = PasskeyAuthenticationRequest(challenge: "!!", rpId: "example.com")
    #expect(throws: PasskeyError.invalidChallenge) { try request.systemRequests() }
    request = PasskeyAuthenticationRequest(challenge: "AQID", rpId: "")
    #expect(throws: PasskeyError.badConfiguration) { try request.systemRequests() }
    var creation: PasskeyRegistrationRequest = try decode(registration)
    creation.user.id = ""
    #expect(throws: PasskeyError.invalidUserId) { try creation.systemRequests() }
  }

  @Test func responsesMatchTheRuntimesShape() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let assertion = try PasskeyAuthenticationResponse(
      credentialID: Data([4, 5, 6]), clientDataJSON: Data([1]), authenticatorData: Data([2]),
      signature: Data([0xff, 0xfe]), userID: Data())
    #expect(
      String(decoding: try encoder.encode(assertion), as: UTF8.self)
        == #"{"clientExtensionResults":{},"id":"BAUG","rawId":"BAUG","response":{"authenticatorData":"Ag","clientDataJSON":"AQ","signature":"__4"},"type":"public-key"}"#
    )
    let created = try PasskeyRegistrationResponse(
      credentialID: Data([4, 5, 6]), clientDataJSON: Data([1]), attestationObject: Data([2]),
      transports: ["usb"])
    #expect(created.response.transports == ["usb"])
    #expect(throws: PasskeyError.requestFailed) {
      try PasskeyRegistrationResponse(
        credentialID: Data([4]), clientDataJSON: Data([1]), attestationObject: nil)
    }
  }

  @Test func systemErrorsBecomeTheRuntimesCodes() {
    let codes: [Int: PasskeyError] = [
      1001: .userCancelled, 1004: .requestFailed, 1005: .noCredentials,
      1006: .credentialAlreadyExists, 4004: .badConfiguration, 31: .timedOut, 1000: .unknown,
    ]
    for (code, expected) in codes {
      let error = NSError(domain: ASAuthorizationError.errorDomain, code: code)
      #expect(PasskeyError(system: error) == expected)
    }
    #expect(PasskeyError.interrupted.rawValue == "Interrupted")
  }
}

@MainActor @Suite struct SystemBrowserSignInTests {
  private final class Session: BrowserSession {
    let url: URL
    let scheme: String
    let completion: BrowserCompletion
    var starts = true
    var cancelled = false

    init(_ url: URL, _ scheme: String, _ completion: @escaping BrowserCompletion) {
      self.url = url
      self.scheme = scheme
      self.completion = completion
    }

    func start() -> Bool { starts }

    /// The system calls back without a URL.
    func cancel() {
      cancelled = true
      completion(nil)
    }
  }

  @MainActor private final class Browser {
    var session: Session?
    var starts = true
    lazy var signIn = SystemBrowserSignIn { [unowned self] url, scheme, completion in
      let session = Session(url, scheme, completion)
      session.starts = self.starts
      self.session = session
      return session
    }

    func open() -> Task<SystemBrowserSignIn.Outcome, any Error> {
      let signIn = signIn
      return Task {
        try await signIn.open(
          authorizationURL: "https://hub.example/native?x=1",
          callbackURI: SignInCallback.production.rawValue)
      }
    }

    func opened() async -> Session {
      while session == nil { await Task.yield() }
      return session!
    }
  }

  @Test func returnsTheCallbackURL() async throws {
    let browser = Browser()
    let result = browser.open()
    let session = await browser.opened()
    #expect(session.url.absoluteString == "https://hub.example/native?x=1")
    #expect(session.scheme == "ryco")
    session.completion(URL(string: "ryco://hosted/complete?code=1"))
    session.completion(nil)
    #expect(try await result.value == .success(url: "ryco://hosted/complete?code=1"))
  }

  @Test func closingTheSheetCancels() async throws {
    let browser = Browser()
    let result = browser.open()
    await browser.opened().completion(nil)
    #expect(try await result.value == .cancel)
  }

  @Test func cancellingTheTaskClosesTheSheet() async throws {
    let browser = Browser()
    let result = browser.open()
    let session = await browser.opened()
    result.cancel()
    #expect(try await result.value == .cancel)
    #expect(session.cancelled)
  }

  @Test func oneSheetAtATimeAndAgainAfterwards() async throws {
    let browser = Browser()
    let first = browser.open()
    let session = await browser.opened()
    await #expect(throws: SystemBrowserSignIn.Failure.alreadyOpen) {
      try await browser.open().value
    }
    session.completion(nil)
    _ = try await first.value
    browser.session = nil
    browser.starts = false
    await #expect(throws: SystemBrowserSignIn.Failure.notStarted) {
      try await browser.open().value
    }
  }

  @Test func onlyWebAddressesOpen() async {
    let signIn = Browser().signIn
    await #expect(throws: SystemBrowserSignIn.Failure.invalidURL) {
      try await signIn.open(authorizationURL: "ryco://x", callbackURI: "ryco://hosted/complete")
    }
  }
}
