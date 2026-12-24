import Foundation
import Synchronization

struct HostServiceRequest: Sendable {
  let id: Int
  let name: String
  let payload: Data
}

/// Answers the core's service calls. Calls to one service run one after the
/// other, so two writes to a key land in the order the core made them; a slow
/// service (a sign-in sheet) does not hold up the others. Only uploads run side by
/// side, because they take long and can be cancelled.
///
/// It outlives a core: what a stopped core had asked to store is still stored,
/// and before the next core reads it.
final class HostServiceDispatcher: Sendable {
  typealias Reply = @Sendable (String) -> Void

  private typealias Job = (request: HostServiceRequest, reply: Reply)

  private let queues: [String: AsyncStream<Job>.Continuation]
  private let services: PlatformServices
  private let uploads = Mutex<[String: Task<Void, Never>]>([:])

  init(services: PlatformServices) {
    self.services = services
    var queues: [String: AsyncStream<Job>.Continuation] = [:]
    for service in ["storage", "secrets", "device-key", "authorization-browser", "attachments"] {
      let (jobs, continuation) = AsyncStream<Job>.makeStream()
      queues[service] = continuation
      Task {
        for await job in jobs {
          job.reply(await Self.answer(job.request, services: services))
        }
      }
    }
    self.queues = queues
  }

  deinit {
    // The workers end once they have done what is queued.
    for queue in queues.values { queue.finish() }
  }

  func handle(_ request: HostServiceRequest, reply: @escaping Reply) {
    switch request.name {
    case HostAttachmentsUploadCall.name: return startUpload(request, reply: reply)
    case HostAttachmentsCancelUploadCall.name: return cancelUpload(request, reply: reply)
    default: break
    }
    let service = String(request.name.prefix { $0 != "." })
    guard let queue = queues[service] else {
      reply(Self.failure(request, "The app has no service named \(service)."))
      return
    }
    queue.yield((request, reply))
  }

  // MARK: Uploads

  /// Registered before this returns, so a cancel that follows finds it.
  private func startUpload(_ request: HostServiceRequest, reply: @escaping Reply) {
    guard let call = try? JSONDecoder().decode(HostAttachmentsUploadCall.self, from: request.payload)
    else { return reply(Self.failure(request, HostServiceError.unreadable.localizedDescription)) }
    let attachments = services.attachments
    uploads.withLock { uploads in
      uploads[call.uploadId] = Task { [weak self] in
        let answer: String
        do {
          let result = try await attachments.upload(call) { progress in
            let signal = HostUploadProgressSignal(uploadId: call.uploadId, progress: progress)
            if let message = Wire.encodeOrLog(SignalMessage(signal)) { reply(message) }
          }
          answer = try Wire.encode(ResultMessage(id: request.id, result: result))
        } catch {
          answer = Self.failure(request, error.localizedDescription)
        }
        self?.uploads.withLock { $0[call.uploadId] = nil }
        reply(answer)
      }
    }
  }

  /// The core that asked for them is gone, and its successor uploads again.
  func cancelUploads() {
    for upload in uploads.withLock({ $0.values.map { $0 } }) { upload.cancel() }
  }

  private func cancelUpload(_ request: HostServiceRequest, reply: @escaping Reply) {
    let call = try? JSONDecoder().decode(HostAttachmentsCancelUploadCall.self, from: request.payload)
    let upload = call.flatMap { call in uploads.withLock { $0[call.uploadId] } }
    upload?.cancel()
    let answer = ResultMessage(id: request.id, result: HostAttachmentsCancelUploadCall.Result())
    reply(Wire.encodeOrLog(answer) ?? "")
  }

  private struct ResultMessage<Result: Encodable>: Encodable {
    let type = "service-result"
    let id: Int
    let result: Result
  }

  private struct ErrorMessage: Encodable {
    let type = "service-error"
    let id: Int
    let message: String
  }

  private static func failure(_ request: HostServiceRequest, _ message: String) -> String {
    // An id and a text always encode.
    Wire.encodeOrLog(ErrorMessage(id: request.id, message: message)) ?? ""
  }

  private static func answer(
    _ request: HostServiceRequest, services: PlatformServices
  ) async -> String {
    func call<Call: HostServiceCall>(
      _: Call.Type, _ run: (Call) async throws -> Call.Result
    ) async throws -> String {
      let call = try JSONDecoder().decode(Call.self, from: request.payload)
      let result = try await run(call)
      return try Wire.encode(ResultMessage(id: request.id, result: result))
    }

    do {
      switch request.name {
      case HostStorageGetCall.name:
        return try await call(HostStorageGetCall.self) {
          .init(value: try await services.storage.value(forKey: $0.key))
        }
      case HostStorageSetCall.name:
        return try await call(HostStorageSetCall.self) {
          try await services.storage.setValue($0.value, forKey: $0.key)
          return .init()
        }
      case HostStorageRemoveCall.name:
        return try await call(HostStorageRemoveCall.self) {
          try await services.storage.removeValue(forKey: $0.key)
          return .init()
        }
      case HostSecretsGetCall.name:
        return try await call(HostSecretsGetCall.self) {
          .init(value: try await services.secrets.secret(forKey: $0.key))
        }
      case HostSecretsSetCall.name:
        return try await call(HostSecretsSetCall.self) {
          .init(stored: try await services.secrets.setSecret($0.value, forKey: $0.key))
        }
      case HostSecretsRemoveCall.name:
        return try await call(HostSecretsRemoveCall.self) {
          try await services.secrets.removeSecret(forKey: $0.key)
          return .init()
        }
      case HostDeviceKeyDescribeCall.name:
        return try await call(HostDeviceKeyDescribeCall.self) { _ in
          .init(
            publicKey: try await services.deviceKey.publicKey().base64EncodedString(),
            hardwareBacked: services.deviceKey.isHardwareBacked)
        }
      case HostDeviceKeySignCall.name:
        return try await call(HostDeviceKeySignCall.self) {
          guard let message = Data(base64Encoded: $0.message) else {
            throw HostServiceError.unreadable
          }
          return .init(
            signature: try await services.deviceKey.signature(for: message).base64EncodedString())
        }
      case HostAuthorizationBrowserOpenCall.name:
        return try await call(HostAuthorizationBrowserOpenCall.self) {
          guard let url = URL(string: $0.url), let callback = URL(string: $0.callbackUri) else {
            throw HostServiceError.unreadable
          }
          return try await services.authorizationBrowser.open(url, callback: callback)
        }
      case HostAttachmentsReadCall.name:
        return try await call(HostAttachmentsReadCall.self) {
          try await services.attachments.read($0.reference)
        }
      case HostAttachmentsSaveCall.name:
        return try await call(HostAttachmentsSaveCall.self) {
          guard let data = Data(base64Encoded: $0.base64) else { throw HostServiceError.unreadable }
          return .init(reference: try await services.attachments.save(data, name: $0.name))
        }
      case HostAttachmentsKeepOnlyCall.name:
        return try await call(HostAttachmentsKeepOnlyCall.self) {
          try await services.attachments.keepOnly($0.references)
          return .init()
        }
      default:
        return failure(request, "The app has no service call named \(request.name).")
      }
    } catch {
      return failure(request, "\(request.name) failed: \(error.localizedDescription)")
    }
  }
}

enum HostServiceError: LocalizedError {
  case unreadable

  var errorDescription: String? { "The request could not be read." }
}

struct SignalMessage<Signal: HostSignal & Encodable>: Encodable {
  let type = "signal"
  let name = Signal.name
  let payload: Signal

  init(_ signal: Signal) { payload = signal }
}

enum Wire {
  /// Throws for a number that is not finite, which JSON cannot hold.
  static func encode(_ value: some Encodable) throws -> String {
    String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
  }

  static func encodeOrLog(_ value: some Encodable) -> String? {
    do {
      return try encode(value)
    } catch {
      CoreLog.error("\(type(of: value)) cannot be sent: \(error)")
      return nil
    }
  }
}
