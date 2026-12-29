import Foundation
import Network
import Synchronization
import Testing

@testable import RycoPlatform

private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0])

@Suite struct AttachmentStoreTests {
  private let library = FileManager.default.temporaryDirectory
    .appending(path: "attachments-\(UUID().uuidString)", directoryHint: .isDirectory)

  @Test func aFileIsCopiedAndReadBack() async throws {
    let store = AttachmentStore(library: library)
    let source = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).txt")
    try Data("log".utf8).write(to: source)
    let stored = try await store.add(copying: source, name: "a log/of mine.txt")
    try FileManager.default.removeItem(at: source)

    #expect(stored.name == "a log/of mine.txt")
    #expect(stored.mimeType == "text/plain")
    #expect(stored.sizeBytes == 3)
    #expect(!stored.reference.contains(library.path))
    #expect(try await store.read(stored.reference).data == Data("log".utf8))
    // The next version of the app finds it in another container.
    #expect(AttachmentStore(library: library).url(for: stored.reference) != nil)
  }

  @Test func aCopyNothingTookIsDeleted() async throws {
    let store = AttachmentStore(library: library)
    let left = try await store.add(png, name: "left.png")
    let kept = try await store.add(png, name: "kept.png")
    await store.remove([left.reference, "Application Support/../elsewhere/file"])
    await #expect(throws: AttachmentStoreError.unknownReference) {
      try await store.read(left.reference)
    }
    #expect(try await store.read(kept.reference).data == png)
  }

  @Test func aSlowCopyDoesNotHoldUpWhatTheCoreAsksFor() async throws {
    let isCopying = DispatchSemaphore(value: 0)
    let mayEnd = DispatchSemaphore(value: 0)
    let store = AttachmentStore(library: library) { _, target in
      isCopying.signal()
      // Fails when the calls below had to wait for it.
      guard mayEnd.wait(timeout: .now() + 10) == .success else { throw CancellationError() }
      try Data("late".utf8).write(to: target)
    }
    async let slow = store.add(copying: URL(filePath: "/elsewhere/film.mov"))
    await withCheckedContinuation { started in
      DispatchQueue.global().async {
        isCopying.wait()
        started.resume()
      }
    }
    let other = try await store.add(png, name: "a.png")
    #expect(try await store.read(other.reference).data == png)
    try await store.keepOnly([])
    mayEnd.signal()
    // The sweep did not take the file that was still arriving.
    #expect(try await store.read(slow.reference).data == Data("late".utf8))
  }

  @Test func anImageIsWhatItsBytesSay() async throws {
    let store = AttachmentStore(library: library)
    let stored = try await store.add(png, name: "IMG_1.HEIC")
    #expect(stored.name == "IMG_1.png")
    #expect(stored.mimeType == "image/png")
    #expect(try await store.read(stored.reference).mimeType == "image/png")
    #expect(try await store.add(Data("x".utf8), name: "x").mimeType == "application/octet-stream")
  }

  @Test func aReferenceCannotLeaveTheFolder() async throws {
    let store = AttachmentStore(library: library)
    for reference in [
      "", "Preferences/x.plist", "Application Support/Attachments/../x",
      "Application Support/Attachments//x", "/etc/passwd",
    ] {
      #expect(store.url(for: reference) == nil)
    }
    await #expect(throws: AttachmentStoreError.unknownReference) {
      _ = try await store.read("Application Support/Attachments/a/b/gone.txt")
    }
  }

  @Test func aFolderIsNotAnAttachment() async throws {
    let store = AttachmentStore(library: library)
    let folder = library.appending(path: "folder")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    await #expect(throws: AttachmentStoreError.unreadable(name: "folder")) {
      _ = try await store.add(copying: folder)
    }
  }

  @Test func theSweepTakesOnlyWhatEarlierLaunchesLeft() async throws {
    let earlier = AttachmentStore(library: library)
    let named = try await earlier.add(png, name: "a.png")
    let forgotten = try await earlier.add(png, name: "b.png")
    let store = AttachmentStore(library: library)
    let new = try await store.add(png, name: "c.png")

    try await store.keepOnly([named.reference])
    _ = try await store.read(named.reference)
    _ = try await store.read(new.reference)
    await #expect(throws: AttachmentStoreError.unknownReference) {
      _ = try await store.read(forgotten.reference)
    }
  }
}

/// Answers one request after its whole body arrived, or never.
private final class OneShotServer: Sendable {
  let listener: NWListener
  let request = Mutex(Data())
  let closed = Mutex(false)

  init(answer: String?) throws {
    listener = try NWListener(using: .tcp, on: .any)
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: .global())
      self?.receive(on: connection, answer: answer)
    }
  }

  func start() async -> URL {
    await withCheckedContinuation { ready in
      listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
      listener.start(queue: .global())
    }
    return URL(string: "http://127.0.0.1:\(listener.port!.rawValue)/upload")!
  }

  private func receive(on connection: NWConnection, answer: String?) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) {
      [weak self] data, _, done, error in
      guard let self else { return }
      if done || error != nil {
        closed.withLock { $0 = true }
        return
      }
      let complete = request.withLock { request in
        request.append(data ?? Data())
        return Self.isComplete(request)
      }
      if complete, let answer { connection.send(content: Data(answer.utf8), completion: .idempotent) }
      receive(on: connection, answer: answer)
    }
  }

  private static func isComplete(_ request: Data) -> Bool {
    guard let end = request.range(of: Data("\r\n\r\n".utf8)) else { return false }
    let head = String(decoding: request[..<end.lowerBound], as: UTF8.self).lowercased()
    let length = head.split(separator: "\r\n").first { $0.hasPrefix("content-length:") }
    return request.count - end.upperBound >= Int(length?.split(separator: " ").last ?? "0")!
  }
}

@Suite struct AttachmentUploaderTests {
  private func file(bytes: Int) throws -> URL {
    let file = FileManager.default.temporaryDirectory.appending(path: "upload-\(UUID().uuidString)")
    try Data(repeating: 7, count: bytes).write(to: file)
    return file
  }

  @Test func sendsTheFileWithItsHeadersAndReportsProgress() async throws {
    let server = try OneShotServer(
      answer: "HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\n{}")
    let url = await server.start()
    let reported = Mutex<[Double]>([])
    let answer = try await AttachmentUploader().upload(
      try file(bytes: 3_000_000), to: url, headers: ["Authorization": "Bearer t"]
    ) { value in reported.withLock { $0.append(value) } }

    #expect(answer.status == 201)
    #expect(answer.body == "{}")
    let request = server.request.withLock { $0 }
    let head = String(decoding: request.prefix(400), as: UTF8.self)
    #expect(head.hasPrefix("POST /upload"))
    #expect(head.contains("Authorization: Bearer t"))
    #expect(request.suffix(3_000_000).allSatisfy { $0 == 7 })
    let steps = reported.withLock { $0 }
    #expect(steps.last == 1)
    #expect(steps == steps.sorted())
    #expect(steps.count <= 51)
  }

  @Test func doesNotFollowARedirectWithTheCredential() async throws {
    let server = try OneShotServer(
      answer: "HTTP/1.1 307 Moved\r\nLocation: http://127.0.0.1:1/x\r\nContent-Length: 0\r\n\r\n")
    let url = await server.start()
    let answer = try await AttachmentUploader().upload(
      try file(bytes: 10), to: url, headers: [:], progress: { _ in })
    #expect(answer.status == 307)
  }

  @Test func cancellingTheTaskEndsTheTransfer() async throws {
    let server = try OneShotServer(answer: nil)
    let url = await server.start()
    let file = try file(bytes: 10)
    let upload = Task {
      try await AttachmentUploader().upload(file, to: url, headers: [:], progress: { _ in })
    }
    while server.request.withLock({ $0.isEmpty }) { await Task.yield() }
    upload.cancel()
    await #expect(throws: (any Error).self) { _ = try await upload.value }
    while !server.closed.withLock({ $0 }) { await Task.yield() }
  }
}

@Suite struct RemoteImagesTests {
  private func images(maximumBytes: Int = 100) -> RemoteImages {
    RemoteImages(configuration: .ephemeral, maximumBytes: maximumBytes, schemes: ["http"])
  }

  @Test func asksWithoutCookiesAndKeepsNone() async throws {
    let server = try OneShotServer(
      answer: "HTTP/1.1 200 OK\r\nSet-Cookie: who=me\r\nContent-Length: 2\r\n\r\nab")
    let url = await server.start()
    let configuration = URLSessionConfiguration.ephemeral
    let cookie = HTTPCookie(properties: [
      .name: "who", .value: "me", .domain: "127.0.0.1", .path: "/",
    ])!
    configuration.httpCookieStorage?.setCookie(cookie)
    let images = RemoteImages(configuration: configuration, maximumBytes: 100, schemes: ["http"])
    #expect(try await images.data(from: url) == Data("ab".utf8))
    let head = String(decoding: server.request.withLock { $0 }, as: UTF8.self).lowercased()
    #expect(!head.contains("cookie:"))
    #expect(!head.contains("referer:"))
  }

  @Test(arguments: ["Content-Length: 20000\r\n", ""]) func stopsAtTheLimit(length: String) async throws {
    let body = String(repeating: "x", count: 20_000)
    let server = try OneShotServer(answer: "HTTP/1.1 200 OK\r\n\(length)\r\n\(body)")
    let url = await server.start()
    await #expect(throws: URLError(.dataLengthExceedsMaximum)) {
      _ = try await images().data(from: url)
    }
  }

  @Test func refusesOtherSchemesAlsoAfterARedirect() async throws {
    await #expect(throws: URLError(.unsupportedURL)) {
      _ = try await RemoteImages().data(from: URL(string: "http://127.0.0.1:1/a.png")!)
    }
    let server = try OneShotServer(
      answer: "HTTP/1.1 302 Moved\r\nLocation: ftp://127.0.0.1/a\r\nContent-Length: 0\r\n\r\n")
    let url = await server.start()
    await #expect(throws: URLError(.badServerResponse)) { _ = try await images().data(from: url) }
  }
}
