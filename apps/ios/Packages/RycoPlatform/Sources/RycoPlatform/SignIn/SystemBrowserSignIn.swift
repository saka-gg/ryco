import AuthenticationServices

/// The app variant's exact sign-in callback (`nativeAuthorization.ts`).
public enum SignInCallback: String, CaseIterable, Sendable {
  case development = "ryco-dev://hosted/complete"
  case preview = "ryco-preview://hosted/complete"
  case production = "ryco://hosted/complete"
}

/// The browser half of `NativeAuthorizationService`. The runtime owns PKCE,
/// state and the callback's validation; its random bytes and hashing are
/// `RelayCrypto.randomBytes` and `RelayCrypto.sha256`, its device label
/// `DeviceLabel.current`.
@MainActor
public final class SystemBrowserSignIn {
  /// The contract's `dismiss` and `locked` never happen here: closing the sheet
  /// and cancelling the task both report `cancel`, as in the Expo app.
  public enum Outcome: Equatable, Sendable {
    case success(url: String)
    case cancel
  }

  public enum Failure: Error, Equatable {
    case invalidURL
    /// A sign-in is already on screen.
    case alreadyOpen
    case notStarted
  }

  private let makeSession: MakeBrowserSession
  private var current: BrowserSheet?

  public convenience init() {
    self.init(makeSession: SystemBrowserSession.init)
  }

  init(makeSession: @escaping MakeBrowserSession) {
    self.makeSession = makeSession
  }

  /// Opens the system browser's shared session, whose Hub sign-in this handoff
  /// reuses, and returns the URL it called back with. Cancelling the task closes it.
  public func open(authorizationURL: String, callbackURI: String) async throws -> Outcome {
    if Task.isCancelled { return .cancel }
    guard let url = URL(string: authorizationURL), url.scheme == "https" || url.scheme == "http",
      let scheme = URL(string: callbackURI)?.scheme
    else { throw Failure.invalidURL }
    guard current == nil else { throw Failure.alreadyOpen }
    let sheet = BrowserSheet()
    current = sheet
    defer { current = nil }
    return try await sheet.run { completion in makeSession(url, scheme, completion) }
  }
}

typealias BrowserCompletion = @MainActor @Sendable (URL?) -> Void
typealias MakeBrowserSession =
  @MainActor (_ url: URL, _ callbackScheme: String, _ completion: @escaping BrowserCompletion) ->
  any BrowserSession

@MainActor
protocol BrowserSession: AnyObject {
  func start() -> Bool
  func cancel()
}

@MainActor
private final class BrowserSheet {
  private var session: (any BrowserSession)?
  private var continuation: CheckedContinuation<SystemBrowserSignIn.Outcome, any Error>?

  func run(
    _ make: (@escaping BrowserCompletion) -> any BrowserSession
  ) async throws -> SystemBrowserSignIn.Outcome {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        if Task.isCancelled {
          continuation.resume(returning: .cancel)
          return
        }
        self.continuation = continuation
        let session = make { [weak self] url in
          self?.finish(.success(url.map { .success(url: $0.absoluteString) } ?? .cancel))
        }
        self.session = session
        if !session.start() { finish(.failure(SystemBrowserSignIn.Failure.notStarted)) }
      }
    } onCancel: {
      Task { @MainActor in
        guard self.continuation != nil else { return }
        self.finish(.success(.cancel))
        self.session?.cancel()
      }
    }
  }

  private func finish(_ result: Result<SystemBrowserSignIn.Outcome, any Error>) {
    continuation?.resume(with: result)
    continuation = nil
  }
}

/// `ASWebAuthenticationSession`, set up as expo-web-browser does for a custom scheme.
@MainActor
private final class SystemBrowserSession: NSObject, BrowserSession,
  ASWebAuthenticationPresentationContextProviding
{
  private let session: ASWebAuthenticationSession

  init(url: URL, callbackScheme: String, completion: @escaping BrowserCompletion) {
    session = ASWebAuthenticationSession(url: url, callback: .customScheme(callbackScheme)) {
      @Sendable callbackURL, _ in
      Task { @MainActor in completion(callbackURL) }
    }
    super.init()
    session.prefersEphemeralWebBrowserSession = false
    session.presentationContextProvider = self
  }

  func start() -> Bool { session.start() }

  func cancel() { session.cancel() }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    signInPresentationAnchor()
  }
}
