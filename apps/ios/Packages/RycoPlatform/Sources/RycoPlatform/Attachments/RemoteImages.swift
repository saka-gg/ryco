import Foundation

/// Fetches images whose addresses came in someone else's text. The server learns that and from
/// where it was asked, and nothing more: no cookie, no sign-in, no referrer, nothing kept.
public struct RemoteImages: Sendable {
  public static let shared = RemoteImages()

  private let session: URLSession
  private let maximumBytes: Int
  private let schemes: Set<String>

  public init(
    configuration: URLSessionConfiguration = .ephemeral, maximumBytes: Int = 12 * 1024 * 1024
  ) {
    self.init(configuration: configuration, maximumBytes: maximumBytes, schemes: ["https"])
  }

  /// - Parameter schemes: a test's server has no certificate.
  init(configuration: URLSessionConfiguration, maximumBytes: Int, schemes: Set<String>) {
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCredentialStorage = nil
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = 30
    configuration.timeoutIntervalForResource = 120
    session = URLSession(configuration: configuration)
    self.maximumBytes = maximumBytes
    self.schemes = schemes
  }

  public func data(from url: URL) async throws -> Data {
    guard allows(url) else { throw URLError(.unsupportedURL) }
    var request = URLRequest(url: url)
    request.setValue("image/*", forHTTPHeaderField: "Accept")
    let (bytes, response) = try await session.bytes(
      for: request, delegate: Redirects(allows: allows))
    guard let response = response as? HTTPURLResponse, response.statusCode == 200 else {
      throw URLError(.badServerResponse)
    }
    guard response.expectedContentLength <= maximumBytes else {
      throw URLError(.dataLengthExceedsMaximum)
    }
    var data = Data(capacity: max(0, Int(response.expectedContentLength)))
    // The length is only what the server says.
    for try await byte in bytes {
      guard data.count < maximumBytes else { throw URLError(.dataLengthExceedsMaximum) }
      data.append(byte)
    }
    return data
  }

  private func allows(_ url: URL) -> Bool { schemes.contains(url.scheme?.lowercased() ?? "") }
}

private final class Redirects: NSObject, URLSessionTaskDelegate, Sendable {
  private let allows: @Sendable (URL) -> Bool

  init(allows: @escaping @Sendable (URL) -> Bool) { self.allows = allows }

  func urlSession(
    _: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    guard let url = request.url, allows(url) else { return completionHandler(nil) }
    var request = request
    request.setValue(nil, forHTTPHeaderField: "Referer")
    completionHandler(request)
  }

  /// A server that wants a sign-in gets none.
  func urlSession(
    _: URLSession, task _: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let isServerTrust =
      challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
    completionHandler(isServerTrust ? .performDefaultHandling : .rejectProtectionSpace, nil)
  }
}
