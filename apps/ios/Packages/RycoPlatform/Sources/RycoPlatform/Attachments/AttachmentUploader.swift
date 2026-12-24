import Foundation

/// Sends a file as the body of one POST, straight from disk. Cancelling the
/// task that awaits it cancels the transfer.
public struct AttachmentUploader: Sendable {
  private let session: URLSession

  public init(configuration: URLSessionConfiguration = .ephemeral) {
    session = URLSession(configuration: configuration)
  }

  public func upload(
    _ file: URL, to url: URL, headers: [String: String],
    progress: @escaping @Sendable (Double) -> Void
  ) async throws -> (status: Int, body: String) {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    let (data, response) = try await session.upload(
      for: request, fromFile: file, delegate: Transfer(progress: progress))
    guard let response = response as? HTTPURLResponse else {
      throw URLError(.badServerResponse)
    }
    return (response.statusCode, String(decoding: data, as: UTF8.self))
  }
}

private final class Transfer: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let progress: @Sendable (Double) -> Void
  /// Only touched on the session's delegate queue, which is serial.
  private var reported = 0.0

  init(progress: @escaping @Sendable (Double) -> Void) {
    self.progress = progress
  }

  func urlSession(
    _: URLSession, task _: URLSessionTask, didSendBodyData _: Int64, totalBytesSent: Int64,
    totalBytesExpectedToSend: Int64
  ) {
    guard totalBytesExpectedToSend > 0 else { return }
    let fraction = min(1, Double(totalBytesSent) / Double(totalBytesExpectedToSend))
    // Steps a person can see: each one crosses to the core and back.
    guard fraction - reported >= 0.02 || (fraction == 1 && reported < 1) else { return }
    reported = fraction
    progress(fraction)
  }

  /// The request carries the machine's credential, which is for that address only.
  func urlSession(
    _: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
    newRequest _: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
