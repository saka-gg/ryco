import AuthenticationServices

/// `PasskeyCeremonyService`: one passkey sheet at a time. Cancelling the calling
/// task closes the sheet and fails with `userCancelled`.
///
/// Needs the app's `webcredentials:` associated domain for the relying party.
@MainActor
public final class PasskeyCeremony {
  private var current: PasskeySheet?

  public init() {}

  public func authenticate(
    _ request: PasskeyAuthenticationRequest
  ) async throws -> PasskeyAuthenticationResponse {
    switch try await perform(request.systemRequests()) {
    case let credential as ASAuthorizationPlatformPublicKeyCredentialAssertion:
      return try PasskeyAuthenticationResponse(credential)
    case let credential as ASAuthorizationSecurityKeyPublicKeyCredentialAssertion:
      return try PasskeyAuthenticationResponse(credential)
    default:
      throw PasskeyError.requestFailed
    }
  }

  public func register(
    _ request: PasskeyRegistrationRequest
  ) async throws -> PasskeyRegistrationResponse {
    switch try await perform(request.systemRequests()) {
    case let credential as ASAuthorizationPlatformPublicKeyCredentialRegistration:
      return try PasskeyRegistrationResponse(credential)
    case let credential as ASAuthorizationSecurityKeyPublicKeyCredentialRegistration:
      return try PasskeyRegistrationResponse(
        credential, transports: credential.transports.map(\.rawValue))
    default:
      throw PasskeyError.requestFailed
    }
  }

  private func perform(
    _ requests: [ASAuthorizationRequest]
  ) async throws -> any ASAuthorizationCredential {
    guard current == nil else { throw PasskeyError.interrupted }
    let sheet = PasskeySheet(requests: requests)
    current = sheet
    defer { current = nil }
    return try await sheet.run()
  }
}

extension PasskeyAuthenticationResponse {
  fileprivate init(_ credential: any ASAuthorizationPublicKeyCredentialAssertion) throws {
    try self.init(
      credentialID: credential.credentialID, clientDataJSON: credential.rawClientDataJSON,
      authenticatorData: credential.rawAuthenticatorData, signature: credential.signature,
      userID: credential.userID)
  }
}

extension PasskeyRegistrationResponse {
  fileprivate init(
    _ credential: any ASAuthorizationPublicKeyCredentialRegistration, transports: [String] = []
  ) throws {
    try self.init(
      credentialID: credential.credentialID, clientDataJSON: credential.rawClientDataJSON,
      attestationObject: credential.rawAttestationObject, transports: transports)
  }
}

/// One presentation of the system sheet.
@MainActor
private final class PasskeySheet: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding
{
  private let controller: ASAuthorizationController
  private var continuation: CheckedContinuation<Void, any Error>?
  private var credential: (any ASAuthorizationCredential)?

  init(requests: [ASAuthorizationRequest]) {
    controller = ASAuthorizationController(authorizationRequests: requests)
    super.init()
    controller.delegate = self
    controller.presentationContextProvider = self
  }

  func run() async throws -> any ASAuthorizationCredential {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation {
        (continuation: CheckedContinuation<Void, any Error>) in
        if Task.isCancelled {
          continuation.resume(throwing: PasskeyError.userCancelled)
          return
        }
        self.continuation = continuation
        controller.performRequests()
      }
    } onCancel: {
      Task { @MainActor in
        guard self.continuation != nil else { return }
        self.finish(.userCancelled)
        self.controller.cancel()
      }
    }
    guard let credential else { throw PasskeyError.requestFailed }
    return credential
  }

  /// The first outcome wins; the controller reports its own cancel afterwards.
  private func finish(_ error: PasskeyError? = nil) {
    if let error { continuation?.resume(throwing: error) } else { continuation?.resume() }
    continuation = nil
  }

  func authorizationController(
    controller: ASAuthorizationController,
    didCompleteWithAuthorization authorization: ASAuthorization
  ) {
    guard continuation != nil else { return }
    credential = authorization.credential
    finish()
  }

  func authorizationController(
    controller: ASAuthorizationController, didCompleteWithError error: any Error
  ) {
    finish(PasskeyError(system: error))
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    signInPresentationAnchor()
  }
}
