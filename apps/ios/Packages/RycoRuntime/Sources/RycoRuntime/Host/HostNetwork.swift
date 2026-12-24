import Foundation

/// What the network reports back, by the id JavaScript gave the request.
enum NetworkEvent: Sendable {
  case fetchCompleted(id: Int, status: Int, url: String, headers: [String: String], body: Data)
  case fetchFailed(id: Int, message: String)
  case socketOpened(id: Int, protocol: String)
  case socketText(id: Int, String)
  case socketBytes(id: Int, Data)
  case socketSent(id: Int)
  /// The peer has everything sent before the socket was closed.
  case socketFlushed(id: Int)
  /// Nothing more arrives, though the socket may still be open.
  case socketReceiveFailed(id: Int)
  case socketClosed(id: Int, code: Int, reason: String, clean: Bool)
}

/// `fetch` and `WebSocket` on URLSession. Used from the JavaScript thread;
/// events arrive on the session's own serial queue and are passed on in order.
final class HostNetwork {
  /// The default of 1 MB closes the socket on a large frame.
  private static let maximumMessageSize = 64 << 20
  /// What a closed socket reports when no close frame said otherwise (RFC 6455, 7.1.5).
  fileprivate static let abnormalClosure = 1006
  /// How long a closed socket may take to deliver what was queued before the close.
  static let flushLimit: DispatchTimeInterval = .seconds(5)

  private struct Socket {
    let task: URLSessionWebSocketTask
    var hasSent = false
    /// Set while a closed socket still sends what was queued before the close.
    var close: (code: Int, reason: String)?
  }

  private let session: URLSession
  private let events: Events
  private var fetches: [Int: URLSessionDataTask] = [:]
  private var sockets: [Int: Socket] = [:]

  init(onEvent: @escaping @Sendable (NetworkEvent) -> Void) {
    let configuration = URLSessionConfiguration.ephemeral
    // The runtime signs in with bearer tokens; a cookie would be a second identity.
    configuration.httpCookieAcceptPolicy = .never
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    events = Events(onEvent)
    session = URLSession(configuration: configuration, delegate: events, delegateQueue: queue)
  }

  func invalidate() {
    session.invalidateAndCancel()
  }

  func startFetch(id: Int, url: String, method: String, headers: [String: String], body: Data?) {
    let send = events.send
    guard let target = exactURL(url) else {
      send(.fetchFailed(id: id, message: "Invalid URL."))
      return
    }
    var request = URLRequest(url: target)
    request.httpMethod = method
    request.httpBody = body
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    let task = session.dataTask(with: request) { data, response, error in
      guard let response = response as? HTTPURLResponse, error == nil else {
        send(.fetchFailed(id: id, message: error?.localizedDescription ?? "No HTTP response."))
        return
      }
      guard !Redirect.isRefused(response) else {
        send(.fetchFailed(id: id, message: "The server redirected to another address."))
        return
      }
      var headers: [String: String] = [:]
      for (name, value) in response.allHeaderFields { headers["\(name)"] = "\(value)" }
      send(
        .fetchCompleted(
          id: id, status: response.statusCode, url: response.url?.absoluteString ?? url,
          headers: headers, body: data ?? Data()))
    }
    fetches[id] = task
    task.resume()
  }

  func abortFetch(id: Int) {
    fetches.removeValue(forKey: id)?.cancel()
  }

  func openSocket(id: Int, url: String, protocols: [String], headers: [String: String]) {
    guard let target = exactURL(url) else {
      events.send(.socketClosed(id: id, code: Self.abnormalClosure, reason: "", clean: false))
      return
    }
    var request = URLRequest(url: target)
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    if !protocols.isEmpty {
      request.setValue(
        protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
    }
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = Self.maximumMessageSize
    task.taskDescription = String(id)
    sockets[id] = Socket(task: task)
    events.receive(from: task, id: id)
    task.resume()
  }

  func send(_ message: URLSessionWebSocketTask.Message, to id: Int) {
    guard let task = sockets[id]?.task, sockets[id]?.close == nil else { return }
    sockets[id]?.hasSent = true
    let send = events.send
    task.send(message) { error in
      // The runtime must learn that a message is lost: a failed send ends the socket.
      if error == nil { send(.socketSent(id: id)) } else { task.cancel() }
    }
  }

  /// Closes once the peer has what was sent before. A close given to the system
  /// cuts off a large message, even one whose sending it has reported as done, so
  /// a ping goes first: its answer comes after everything ahead of it. Without an
  /// answer in time the socket ends as lost (1006), because messages may be.
  func closeSocket(id: Int, code: Int, reason: String) {
    guard let socket = sockets[id], socket.close == nil else { return }
    guard socket.hasSent else {
      finishClose(id: id, code: code, reason: reason)
      return
    }
    sockets[id]?.close = (code, reason)
    let task = socket.task
    let send = events.send
    task.sendPing { error in
      if error == nil { send(.socketFlushed(id: id)) } else { task.cancel() }
    }
    // Does nothing to a task that has ended by then.
    DispatchQueue.global().asyncAfter(deadline: .now() + Self.flushLimit) { task.cancel() }
  }

  /// Reports the close without waiting for the peer to confirm it.
  private func finishClose(id: Int, code: Int, reason: String) {
    guard let task = sockets.removeValue(forKey: id)?.task else { return }
    // Given a reason of one byte, the system ends the connection without a close frame.
    let sent = reason.utf8.count == 1 ? nil : Data(reason.utf8)
    task.cancel(with: .init(rawValue: code) ?? .normalClosure, reason: sent)
    events.send(.socketClosed(id: id, code: code, reason: reason, clean: true))
  }

  /// Forgets what an event ended, and goes on with what waited for it.
  func settle(_ event: NetworkEvent) {
    switch event {
    case .fetchCompleted(let id, _, _, _, _), .fetchFailed(let id, _):
      fetches[id] = nil
    case .socketFlushed(let id):
      if let close = sockets[id]?.close {
        finishClose(id: id, code: close.code, reason: close.reason)
      }
    case .socketReceiveFailed(let id):
      // A message over the limit fails there alone and leaves the task open; any
      // other end the delegate reports too. Decided here and not where it failed:
      // a cancel that ran into a close of ours would drop what the close still sends.
      if let task = sockets[id]?.task, task.closeCode == .invalid { task.cancel() }
    case .socketClosed(let id, _, _, _):
      sockets[id] = nil
    default:
      break
    }
  }
}

/// The URL with exactly the bytes JavaScript serialized. `URL(string:)` would find
/// characters the URL standard leaves alone (`|`, `^`, `[`) invalid and escape
/// them, together with the `%` of everything that is escaped already.
private func exactURL(_ url: String) -> URL? {
  let bytes = Array(url.utf8)
  return CFURLCreateWithBytes(
    nil, bytes, bytes.count, CFStringBuiltInEncodings.UTF8.rawValue, nil) as URL?
}

private enum Redirect {
  /// A redirect inside one origin is followed, so one that arrives as the answer was refused.
  static func isRefused(_ response: HTTPURLResponse) -> Bool {
    [301, 302, 303, 307, 308].contains(response.statusCode)
      && response.value(forHTTPHeaderField: "Location") != nil
  }

  static func staysInOrigin(from: URL?, to: URL?) -> Bool {
    guard let from = from.flatMap(origin), let to = to.flatMap(origin) else { return false }
    return from == to
  }

  /// A socket's handshake is an http request, whichever scheme names it.
  private static func origin(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host()?.lowercased() else {
      return nil
    }
    let isSecure = scheme == "https" || scheme == "wss"
    return "\(isSecure ? "https" : "http")://\(host):\(url.port ?? (isSecure ? 443 : 80))"
  }
}

/// The session's delegate: holds no state, so it can live on the session's queue.
private final class Events: NSObject, URLSessionWebSocketDelegate {
  let send: @Sendable (NetworkEvent) -> Void

  init(_ send: @escaping @Sendable (NetworkEvent) -> Void) {
    self.send = send
  }

  func receive(from task: URLSessionWebSocketTask, id: Int) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)): send(.socketText(id: id, text))
      case .success(.data(let data)): send(.socketBytes(id: id, data))
      case .success: break
      case .failure:
        send(.socketReceiveFailed(id: id))
        return
      }
      receive(from: task, id: id)
    }
  }

  /// The system drops only `Authorization` when a redirect leaves the origin: a DPoP proof, the
  /// other headers and the body would go on to whoever the server names.
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    let stays = Redirect.staysInOrigin(from: response.url, to: request.url)
    completionHandler(stays ? request : nil)
  }

  private func id(of task: URLSessionTask) -> Int? {
    task is URLSessionWebSocketTask ? task.taskDescription.flatMap(Int.init) : nil
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    guard let id = id(of: webSocketTask) else { return }
    send(.socketOpened(id: id, protocol: `protocol` ?? ""))
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    guard let id = id(of: webSocketTask) else { return }
    let reason = reason.map { String(decoding: $0, as: UTF8.self) } ?? ""
    send(.socketClosed(id: id, code: closeCode.rawValue, reason: reason, clean: true))
  }

  /// Follows every end; JavaScript ignores it after a close it already heard of.
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError: (any Error)?) {
    guard let id = id(of: task) else { return }
    send(.socketClosed(id: id, code: HostNetwork.abnormalClosure, reason: "", clean: false))
  }
}
