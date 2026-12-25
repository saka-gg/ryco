import AuthenticationServices
import Foundation
import RycoPush

/// A credential named by the server. `id` is base64url.
public struct PasskeyCredentialDescriptor: Codable, Equatable, Sendable {
  public var type: String
  public var id: String
  public var transports: [String]?

  public init(type: String = "public-key", id: String, transports: [String]? = nil) {
    self.type = type
    self.id = id
    self.transports = transports
  }
}

/// The JSON `encodeAuthenticationRequest` (`passkeyTranscript.ts`) makes from
/// the server's options. `timeout` and `extensions` in it are ignored: iOS runs
/// its own timeout, and no Ryco sign-in asks for an extension.
public struct PasskeyAuthenticationRequest: Codable, Equatable, Sendable {
  public var challenge: String
  public var rpId: String
  public var allowCredentials: [PasskeyCredentialDescriptor]?
  public var userVerification: String?

  public init(
    challenge: String, rpId: String, allowCredentials: [PasskeyCredentialDescriptor]? = nil,
    userVerification: String? = nil
  ) {
    self.challenge = challenge
    self.rpId = rpId
    self.allowCredentials = allowCredentials
    self.userVerification = userVerification
  }
}

/// The JSON `encodeRegistrationRequest` makes; see `PasskeyAuthenticationRequest`.
public struct PasskeyRegistrationRequest: Codable, Equatable, Sendable {
  public struct RelyingParty: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
  }

  public struct User: Codable, Equatable, Sendable {
    /// Base64url.
    public var id: String
    public var name: String
    public var displayName: String
  }

  public struct Parameter: Codable, Equatable, Sendable {
    public var type: String
    public var alg: Int
  }

  public struct AuthenticatorSelection: Codable, Equatable, Sendable {
    public var residentKey: String?
    public var userVerification: String?
  }

  public var challenge: String
  public var rp: RelyingParty
  public var user: User
  public var pubKeyCredParams: [Parameter]
  public var excludeCredentials: [PasskeyCredentialDescriptor]?
  public var authenticatorSelection: AuthenticatorSelection?
  public var attestation: String?
}

/// `AuthenticationResponseJson`; binary members are base64url.
public struct PasskeyAuthenticationResponse: Codable, Equatable, Sendable {
  public struct Response: Codable, Equatable, Sendable {
    public let clientDataJSON: String
    public let authenticatorData: String
    public let signature: String
    public let userHandle: String?
  }

  public let id: String
  public let rawId: String
  public let type: String
  public let response: Response
  public let clientExtensionResults: [String: String]

  init(
    credentialID: Data, clientDataJSON: Data, authenticatorData: Data?, signature: Data?,
    userID: Data?
  ) throws {
    guard !credentialID.isEmpty, !clientDataJSON.isEmpty,
      let authenticatorData, !authenticatorData.isEmpty, let signature, !signature.isEmpty
    else { throw PasskeyError.requestFailed }
    id = credentialID.base64URLEncodedString()
    rawId = id
    type = "public-key"
    response = Response(
      clientDataJSON: clientDataJSON.base64URLEncodedString(),
      authenticatorData: authenticatorData.base64URLEncodedString(),
      signature: signature.base64URLEncodedString(),
      userHandle: userID.flatMap { $0.isEmpty ? nil : $0.base64URLEncodedString() })
    clientExtensionResults = [:]
  }
}

/// `RegistrationResponseJson`; binary members are base64url.
public struct PasskeyRegistrationResponse: Codable, Equatable, Sendable {
  public struct Response: Codable, Equatable, Sendable {
    public let clientDataJSON: String
    public let attestationObject: String
    /// Only security keys report them.
    public let transports: [String]?
  }

  public let id: String
  public let rawId: String
  public let type: String
  public let response: Response
  public let clientExtensionResults: [String: String]

  init(
    credentialID: Data, clientDataJSON: Data, attestationObject: Data?, transports: [String] = []
  ) throws {
    guard !credentialID.isEmpty, !clientDataJSON.isEmpty,
      let attestationObject, !attestationObject.isEmpty
    else { throw PasskeyError.requestFailed }
    id = credentialID.base64URLEncodedString()
    rawId = id
    type = "public-key"
    response = Response(
      clientDataJSON: clientDataJSON.base64URLEncodedString(),
      attestationObject: attestationObject.base64URLEncodedString(),
      transports: transports.isEmpty ? nil : transports)
    clientExtensionResults = [:]
  }
}

/// Why a ceremony failed. The raw values are the codes `mapNativePasskeyError`
/// knows and the messages are its fixed ones, so no system text gets through.
public enum PasskeyError: String, Error, CaseIterable, LocalizedError {
  case userCancelled = "UserCancelled"
  case badConfiguration = "BadConfiguration"
  case noCredentials = "NoCredentials"
  case credentialAlreadyExists = "CredentialAlreadyExists"
  case requestFailed = "RequestFailed"
  case invalidChallenge = "InvalidChallenge"
  case invalidUserId = "InvalidUserId"
  /// Another ceremony is already on screen.
  case interrupted = "Interrupted"
  case timedOut = "TimedOut"
  case unknown = "UnknownError"

  public var errorDescription: String? {
    switch self {
    case .userCancelled: "Passkey ceremony was cancelled."
    case .badConfiguration: "Passkeys are not configured for this app."
    case .noCredentials: "No passkey is available for this account on this device."
    case .credentialAlreadyExists: "A passkey for this account already exists on this device."
    case .requestFailed, .invalidChallenge, .invalidUserId: "The passkey request failed."
    case .interrupted: "The passkey request was interrupted. Try again."
    case .timedOut: "The passkey request timed out."
    case .unknown: "Passkey ceremony failed."
    }
  }

  /// By code alone, like react-native-passkey 3.6.2 (`handleErrorCode`).
  init(system error: any Error) {
    switch (error as NSError).code {
    case 1001: self = .userCancelled
    case 1004: self = .requestFailed
    case 1005: self = .noCredentials
    case 1006: self = .credentialAlreadyExists
    case 4004: self = .badConfiguration
    case 31: self = .timedOut
    default: self = .unknown
    }
  }
}

/// Builds the system requests: a passkey on this device or nearby, and a
/// hardware security key, offered together.
extension PasskeyAuthenticationRequest {
  func systemRequests() throws -> [ASAuthorizationRequest] {
    guard let challenge = Data(base64URLEncoded: challenge), !challenge.isEmpty else {
      throw PasskeyError.invalidChallenge
    }
    guard !rpId.isEmpty else { throw PasskeyError.badConfiguration }

    let platform = ASAuthorizationPlatformPublicKeyCredentialProvider(
      relyingPartyIdentifier: rpId
    ).createCredentialAssertionRequest(challenge: challenge)
    let securityKey = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(
      relyingPartyIdentifier: rpId
    ).createCredentialAssertionRequest(challenge: challenge)
    if let allowCredentials {
      platform.allowedCredentials = try allowCredentials.map { try $0.platform() }
      securityKey.allowedCredentials = try allowCredentials.map { try $0.securityKey() }
    }
    if let userVerification {
      platform.userVerificationPreference = .init(rawValue: userVerification)
      securityKey.userVerificationPreference = .init(rawValue: userVerification)
    }
    return [platform, securityKey]
  }
}

extension PasskeyRegistrationRequest {
  func systemRequests() throws -> [ASAuthorizationRequest] {
    guard let challenge = Data(base64URLEncoded: challenge), !challenge.isEmpty else {
      throw PasskeyError.invalidChallenge
    }
    guard let userID = Data(base64URLEncoded: user.id), !userID.isEmpty else {
      throw PasskeyError.invalidUserId
    }
    guard !rp.id.isEmpty else { throw PasskeyError.badConfiguration }

    let platform = ASAuthorizationPlatformPublicKeyCredentialProvider(
      relyingPartyIdentifier: rp.id
    ).createCredentialRegistrationRequest(challenge: challenge, name: user.name, userID: userID)
    let securityKey = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(
      relyingPartyIdentifier: rp.id
    ).createCredentialRegistrationRequest(
      challenge: challenge, displayName: user.displayName, name: user.name, userID: userID)
    securityKey.credentialParameters = pubKeyCredParams.map {
      ASAuthorizationPublicKeyCredentialParameters(
        algorithm: ASCOSEAlgorithmIdentifier(rawValue: $0.alg))
    }
    if let excludeCredentials {
      platform.excludedCredentials = try excludeCredentials.map { try $0.platform() }
      securityKey.excludedCredentials = try excludeCredentials.map { try $0.securityKey() }
    }
    if let residentKey = authenticatorSelection?.residentKey {
      securityKey.residentKeyPreference = .init(rawValue: residentKey)
    }
    if let userVerification = authenticatorSelection?.userVerification {
      platform.userVerificationPreference = .init(rawValue: userVerification)
      securityKey.userVerificationPreference = .init(rawValue: userVerification)
    }
    // As sent, "none" included, which react-native-passkey turned into "direct".
    // Platform passkeys carry no attestation.
    if let attestation { securityKey.attestationPreference = .init(rawValue: attestation) }
    return [platform, securityKey]
  }
}

extension PasskeyCredentialDescriptor {
  fileprivate func credentialID() throws -> Data {
    guard type == "public-key", let data = Data(base64URLEncoded: id), !data.isEmpty else {
      throw PasskeyError.requestFailed
    }
    return data
  }

  fileprivate func platform() throws -> ASAuthorizationPlatformPublicKeyCredentialDescriptor {
    ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: try credentialID())
  }

  fileprivate func securityKey() throws -> ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor {
    typealias Transport = ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor.Transport
    let known = (transports ?? []).compactMap { name -> Transport? in
      switch name {
      case "usb": .usb
      case "nfc": .nfc
      case "ble": .bluetooth
      default: nil
      }
    }
    return ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor(
      credentialID: try credentialID(), transports: known.isEmpty ? Transport.allSupported : known)
  }
}
