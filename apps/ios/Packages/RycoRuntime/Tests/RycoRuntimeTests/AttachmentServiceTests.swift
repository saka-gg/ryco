import Foundation
import Testing

@testable import RycoRuntime

/// Uploads as the test says: half, then the answer or the cancellation.
private struct HeldUploads: AttachmentFiles {
  let finish: AsyncStream<Void>

  func read(_ reference: String) -> HostAttachmentsReadCall.Result {
    .init(mimeType: "image/png", base64: "AAAA")
  }
  func save(_ data: Data, name: String) -> String { "saved/\(name)/\(data.count)" }
  func keepOnly(_ references: [String]) {}
  func upload(
    _ upload: HostAttachmentsUploadCall, progress: @escaping @Sendable (Double) -> Void
  ) async throws -> HostAttachmentsUploadCall.Result {
    progress(0.5)
    for await _ in finish { return .init(status: 201, body: upload.headers["A"] ?? "") }
    throw CancellationError()
  }
}

@Suite struct AttachmentServiceTests {
  private func collect(
    from dispatcher: HostServiceDispatcher
  ) -> (AsyncStream<String>, @Sendable (Int, String, String) -> Void) {
    let (answers, continuation) = AsyncStream<String>.makeStream()
    return (
      answers,
      { id, name, payload in
        dispatcher.handle(.init(id: id, name: name, payload: Data(payload.utf8)), from: core) {
          continuation.yield($0)
        }
      }
    )
  }

  private let core = UUID()
  private let upload =
    #"{"uploadId":"u1","reference":"r","url":"http://node.test","headers":{"A":"b"}}"#

  private func field(_ name: String, of message: String) -> Any? {
    let object = try? JSONSerialization.jsonObject(with: Data(message.utf8)) as? [String: Any]
    return object?[name]
  }

  @Test func anUploadReportsProgressAndHoldsNothingUp() async throws {
    let (finish, finisher) = AsyncStream<Void>.makeStream()
    var services = PlatformServices.inMemory()
    services.attachments = HeldUploads(finish: finish)
    let dispatcher = HostServiceDispatcher(services: services)
    let (answers, call) = collect(from: dispatcher)
    var iterator = answers.makeAsyncIterator()

    call(1, "attachments.upload", upload)
    let progress = try #require(await iterator.next())
    #expect(field("name", of: progress) as? String == "upload-progress")
    call(2, "attachments.save", #"{"name":"a","base64":"AAAA"}"#)
    #expect(field("id", of: try #require(await iterator.next())) as? Int == 2)
    finisher.yield()
    let result = try #require(await iterator.next())
    #expect(field("id", of: result) as? Int == 1)
    #expect((field("result", of: result) as? [String: Any])?["status"] as? Int == 201)
  }

  @Test func aCancelRightAfterTheStartEndsTheUpload() async throws {
    let (finish, finisher) = AsyncStream<Void>.makeStream()
    defer { finisher.finish() }
    var services = PlatformServices.inMemory()
    services.attachments = HeldUploads(finish: finish)
    let dispatcher = HostServiceDispatcher(services: services)
    let (answers, call) = collect(from: dispatcher)

    call(1, "attachments.upload", upload)
    dispatcher.cancel(1, from: core)
    for await answer in answers where field("id", of: answer) as? Int == 1 {
      #expect(field("type", of: answer) as? String == "service-error")
      break
    }
  }

  @Test func theUploadsOfACoreThatStoppedEnd() async throws {
    let (finish, finisher) = AsyncStream<Void>.makeStream()
    defer { finisher.finish() }
    var services = PlatformServices.inMemory()
    services.attachments = HeldUploads(finish: finish)
    let dispatcher = HostServiceDispatcher(services: services)
    let (answers, call) = collect(from: dispatcher)
    var iterator = answers.makeAsyncIterator()

    call(1, "attachments.upload", upload)
    let progress = try #require(await iterator.next())
    #expect(field("name", of: progress) as? String == "upload-progress")
    dispatcher.cancelAll(from: core)
    #expect(field("type", of: try #require(await iterator.next())) as? String == "service-error")
  }
}
