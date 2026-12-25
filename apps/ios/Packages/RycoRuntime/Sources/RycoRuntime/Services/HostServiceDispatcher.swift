import Foundation
import Synchronization

struct HostServiceRequest: Sendable {
  let id: Int
  let name: String
  let payload: Data
}

/// Answers the core's service calls. Calls to a store or the device key run one
/// after the other, so two writes to a key land in the order the core made them.
/// A call that waits for a person or for the system, and an upload, runs at once and
/// on its own, and the core may cancel it.
///
/// It outlives a core: what a stopped core had asked to store is still stored,
/// and before the next core reads it. What a stopped core waited for ends.
final class HostServiceDispatcher: Sendable {
  typealias Reply = @Sendable (String) -> Void

  private typealias Job = (request: HostServiceRequest, reply: Reply)

  /// Every core counts its requests from 1.
  private struct CallID: Hashable {
    let core: UUID
    let request: Int
  }

  /// Whether a call takes as long as a person or the network needs.
  private static func waits(_ name: String, of service: String) -> Bool {
    ["authorization-browser", "passkeys", "background-stay"].contains(service)
      || [
        HostAttachmentsUploadCall.name, HostNotificationsRequestPermissionCall.name,
        HostNotificationsDeviceTokenCall.name,
      ].contains(name)
  }

  private let services: PlatformServices
  private let queues: [String: AsyncStream<Job>.Continuation]
  private let waiting = Mutex(Waiting())

  private struct Waiting {
    var calls: [CallID: Task<Void, Never>] = [:]
    /// A stopped core may still be running, and calling, until its thread gets to the stop.
    var endedCores: Set<UUID> = []
  }

  init(services: PlatformServices) {
    var queues: [String: AsyncStream<Job>.Continuation] = [:]
    for service in [
      "storage", "secrets", "device-key", "device-secrets", "client-cache", "attachments",
      "notifications", "push-key", "live-activity", "widgets",
    ] {
      let (jobs, continuation) = AsyncStream<Job>.makeStream()
      queues[service] = continuation
      Task {
        for await job in jobs {
          job.reply(await Self.answer(job.request, services: services, report: job.reply))
        }
      }
    }
    self.queues = queues
    self.services = services
  }

  deinit {
    // The workers end once they have done what is queued.
    for queue in queues.values { queue.finish() }
  }

  func handle(_ request: HostServiceRequest, from core: UUID, reply: @escaping Reply) {
    let service = String(request.name.prefix { $0 != "." })
    if Self.waits(request.name, of: service) {
      let id = CallID(core: core, request: request.id)
      waiting.withLock { waiting in
        // Nobody is left to hear an answer, or to cancel.
        guard !waiting.endedCores.contains(core) else { return }
        // Its end waits for this lock, so it cannot come before the entry.
        waiting.calls[id] = Task { [weak self, services] in
          let answer = await Self.answer(request, services: services, report: reply)
          self?.waiting.withLock { $0.calls[id] = nil }
          reply(answer)
        }
      }
      return
    }
    guard let queue = queues[service] else {
      reply(Self.failure(request, "The app has no service named \(service)."))
      return
    }
    queue.yield((request, reply))
  }

  /// Ends a call early where it waits; it is still answered.
  func cancel(_ request: Int, from core: UUID) {
    waiting.withLock { $0.calls[CallID(core: core, request: request)] }?.cancel()
  }

  /// Closes the sheets, ends the uploads and gives back the background time of a core that is gone.
  func cancelAll(from core: UUID) {
    let calls = waiting.withLock { waiting in
      waiting.endedCores.insert(core)
      return waiting.calls.filter { $0.key.core == core }.values
    }
    for call in calls { call.cancel() }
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

  /// `report` takes what the core hears before the answer: an upload's progress.
  private static func answer(
    _ request: HostServiceRequest, services: PlatformServices, report: @escaping Reply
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
      case HostDeviceSecretsGetCall.name:
        return try await call(HostDeviceSecretsGetCall.self) {
          .init(value: try await services.deviceSecrets.secret(forKey: $0.key))
        }
      case HostDeviceSecretsSetCall.name:
        return try await call(HostDeviceSecretsSetCall.self) {
          try await services.deviceSecrets.setSecret($0.value, forKey: $0.key)
          return .init()
        }
      case HostDeviceSecretsRemoveCall.name:
        return try await call(HostDeviceSecretsRemoveCall.self) {
          try await services.deviceSecrets.removeSecret(forKey: $0.key)
          return .init()
        }
      case HostClientCacheExecuteCall.name:
        return try await call(HostClientCacheExecuteCall.self) {
          try await services.clientCache.execute($0.sql)
          return .init()
        }
      case HostClientCacheRunCall.name:
        return try await call(HostClientCacheRunCall.self) {
          try await services.clientCache.run($0.sql, $0.params)
          return .init()
        }
      case HostClientCacheAllCall.name:
        return try await call(HostClientCacheAllCall.self) {
          .init(rows: try await services.clientCache.all($0.sql, $0.params))
        }
      case HostCrashLogReadCall.name:
        return try await call(HostCrashLogReadCall.self) { _ in
          .init(text: try await services.crashLog.read())
        }
      case HostCrashLogWriteCall.name:
        return try await call(HostCrashLogWriteCall.self) {
          try await services.crashLog.write($0.text)
          return .init()
        }
      case HostAuthorizationBrowserOpenCall.name:
        return try await call(HostAuthorizationBrowserOpenCall.self) {
          guard let url = URL(string: $0.url), let callback = URL(string: $0.callbackUri) else {
            throw HostServiceError.unreadable
          }
          return try await services.authorizationBrowser.open(url, callback: callback)
        }
      case HostPasskeysSupportedCall.name:
        return try await call(HostPasskeysSupportedCall.self) { _ in
          .init(supported: services.passkeys.isSupported)
        }
      case HostPasskeysGetCall.name:
        return try await call(HostPasskeysGetCall.self) {
          do {
            return .init(
              response: try await services.passkeys.authenticate($0.request), error: nil)
          } catch let failure as PasskeyFailure {
            return .init(response: nil, error: failure.code)
          }
        }
      case HostPasskeysCreateCall.name:
        return try await call(HostPasskeysCreateCall.self) {
          do {
            return .init(response: try await services.passkeys.register($0.request), error: nil)
          } catch let failure as PasskeyFailure {
            return .init(response: nil, error: failure.code)
          }
        }
      case HostBackgroundStayHoldCall.name:
        return try await call(HostBackgroundStayHoldCall.self) { _ in
          .init(end: await services.backgroundTime.hold())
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
      case HostAttachmentsUploadCall.name:
        return try await call(HostAttachmentsUploadCall.self) { upload in
          try await services.attachments.upload(upload) { progress in
            let signal = HostUploadProgressSignal(uploadId: upload.uploadId, progress: progress)
            if let message = Wire.encodeOrLog(SignalMessage(signal)) { report(message) }
          }
        }
      case HostAttachmentsKeepOnlyCall.name:
        return try await call(HostAttachmentsKeepOnlyCall.self) {
          try await services.attachments.keepOnly($0.references)
          return .init()
        }
      case HostNotificationsReadPermissionCall.name:
        return try await call(HostNotificationsReadPermissionCall.self) { _ in
          .init(granted: await services.notifications.isPermitted())
        }
      case HostNotificationsRequestPermissionCall.name:
        return try await call(HostNotificationsRequestPermissionCall.self) { _ in
          .init(granted: try await services.notifications.requestPermission())
        }
      case HostNotificationsSetCategoriesCall.name:
        return try await call(HostNotificationsSetCategoriesCall.self) {
          await services.notifications.setCategories($0.categories)
          return .init()
        }
      case HostNotificationsPresentCall.name:
        return try await call(HostNotificationsPresentCall.self) {
          try await services.notifications.present($0)
          return .init()
        }
      case HostNotificationsDeviceTokenCall.name:
        return try await call(HostNotificationsDeviceTokenCall.self) { _ in
          .init(token: try await services.notifications.deviceToken())
        }
      case HostNotificationsSetBadgeCall.name:
        return try await call(HostNotificationsSetBadgeCall.self) {
          try await services.notifications.setBadge($0.count)
          return .init()
        }
      case HostPushKeyEnsureCall.name:
        return try await call(HostPushKeyEnsureCall.self) { _ in
          let key = try await services.pushKeys.ensure()
          return .init(publicKey: key.publicKey, enrollmentId: key.enrollmentId)
        }
      case HostPushKeyReadCall.name:
        return try await call(HostPushKeyReadCall.self) { _ in
          .init(key: try await services.pushKeys.read())
        }
      case HostPushKeySetRegistrationCall.name:
        return try await call(HostPushKeySetRegistrationCall.self) {
          try await services.pushKeys.setRegistration(
            enrollmentId: $0.enrollmentId, sound: $0.sound)
          return .init()
        }
      case HostPushKeyDeleteCall.name:
        return try await call(HostPushKeyDeleteCall.self) { _ in
          try await services.pushKeys.delete()
          return .init()
        }
      case HostPushKeyReadExcerptCall.name:
        return try await call(HostPushKeyReadExcerptCall.self) {
          .init(
            value: await services.pushKeys.excerpt(
              environmentId: $0.environmentId, threadId: $0.threadId))
        }
      case HostPushKeyRemoveExcerptCall.name:
        return try await call(HostPushKeyRemoveExcerptCall.self) {
          await services.pushKeys.removeExcerpt(
            environmentId: $0.environmentId, threadId: $0.threadId)
          return .init()
        }
      case HostPushKeySetBadgeCountsCall.name:
        return try await call(HostPushKeySetBadgeCountsCall.self) {
          .init(
            total: try await services.pushKeys.setBadgeCounts(live: $0.live, listed: $0.listed))
        }
      case HostPushKeyClearBadgeCall.name:
        return try await call(HostPushKeyClearBadgeCall.self) { _ in
          try await services.pushKeys.clearBadge()
          return .init()
        }
      case HostLiveActivityListCall.name:
        return try await call(HostLiveActivityListCall.self) { _ in
          .init(cards: await services.liveActivities.cards())
        }
      case HostLiveActivityStartCall.name:
        return try await call(HostLiveActivityStartCall.self) {
          .init(activityId: try await services.liveActivities.start($0))
        }
      case HostLiveActivityUpdateCall.name:
        return try await call(HostLiveActivityUpdateCall.self) {
          try await services.liveActivities.update($0)
          return .init()
        }
      case HostLiveActivityEndCall.name:
        return try await call(HostLiveActivityEndCall.self) {
          try await services.liveActivities.end($0)
          return .init()
        }
      case HostLiveActivityDismissAllCall.name:
        return try await call(HostLiveActivityDismissAllCall.self) {
          await services.liveActivities.dismissAll(endedOnly: $0.endedOnly)
          return .init()
        }
      case HostWidgetsInstalledCall.name:
        return try await call(HostWidgetsInstalledCall.self) { _ in
          .init(kinds: await services.widgets.installedKinds())
        }
      case HostWidgetsWriteTimelineCall.name:
        return try await call(HostWidgetsWriteTimelineCall.self) {
          try await services.widgets.write($0.timeline, kind: $0.kind)
          return .init()
        }
      case HostWidgetsClearCall.name:
        return try await call(HostWidgetsClearCall.self) {
          try await services.widgets.clear(kind: $0.kind)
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
