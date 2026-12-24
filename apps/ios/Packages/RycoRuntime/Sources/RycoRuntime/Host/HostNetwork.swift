import Foundation

/// What the network reports back, by the id JavaScript gave the request.
enum NetworkEvent: Sendable {
  case fetchCompleted(id: Int, status: Int, url: String, headers: [String: String], body: Data)
  case fetchFailed(id: Int, message: String)
  case socketOpened(id: Int, protocol: String)
  case socketText(id: Int, String)
  case socketBytes(id: Int, Data)
  case socketSent(id: Int)
  case socketClosed(id: Int, code: Int, reason: String, clean: Bool)
}

/// `fetch` and `WebSocket` on URLSession. Used from the JavaScript thread;
/// events arrive on the session's own serial queue and are passed on in order.
final class HostNetwork {
  /// The default of 1 MB closes the socket on a large frame.
  private static let maximumMessageSize = 64 << 20
  /// What a closed socket reports when no close frame said otherwise (RFC 6455, 7.1.5).
  fileprivate static let abnormalClosure = 1006

  private let session: URLSession
  private let events: Events
  private var fetches: [Int: URLSessionDataTask] = [:]
  private var sockets: [Int: URLSessionWebSocketTask] = [:]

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
    guard let target = URL(string: url) else {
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
    guard let target = URL(string: url) else {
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
    sockets[id] = task
    events.receive(from: task, id: id)
    task.resume()
  }

  func send(_ message: URLSessionWebSocketTask.Message, to id: Int) {
    guard let task = sockets[id] else { return }
    let send = events.send
    task.send(message) { error in
      // The runtime must learn that a message is lost: a failed send ends the socket.
      if error == nil { send(.socketSent(id: id)) } else { task.cancel() }
    }
  }

  /// Reports the close at once: a peer that is gone would never confirm it.
  func closeSocket(id: Int, code: Int, reason: String) {
    guard let task = sockets.removeValue(forKey: id) else { return }
    task.cancel(with: .init(rawValue: code) ?? .normalClosure, reason: Data(reason.utf8))
    events.send(.socketClosed(id: id, code: code, reason: reason, clean: true))
  }

  /// Forgets what an event ended.
  func settle(_ event: NetworkEvent) {
    switch event {
    case .fetchCompleted(let id, _, _, _, _), .fetchFailed(let id, _):
      fetches[id] = nil
    case .socketClosed(let id, _, _, _):
      sockets[id] = nil
    default:
      break
    }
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
        // The delegate reports the end. A message over the limit fails here
        // alone, and leaves the task open.
        if task.closeCode == .invalid { task.cancel() }
        return
      }
      receive(from: task, id: id)
    }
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
