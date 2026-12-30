import Foundation
import Observation

/// Where the core's script comes from.
public enum CoreScript: Sendable, Equatable {
  case file(URL)
  /// Downloaded at every start: a development build pointed at a script server.
  case remote(URL)

  func load() async throws(CoreFault) -> (source: String, url: URL) {
    do {
      switch self {
      case .file(let url):
        return (try String(contentsOf: url, encoding: .utf8), url)
      case .remote(let url):
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, response) = try await URLSession.shared.data(for: request)
        if let response = response as? HTTPURLResponse, response.statusCode != 200 {
          throw URLError(.badServerResponse)
        }
        return (String(decoding: data, as: UTF8.self), url)
      }
    } catch {
      throw .scriptUnavailable(error.localizedDescription)
    }
  }
}

/// `CoreConfig` in packages/mobile-core/src/core.ts explains each value.
public struct CoreConfiguration: Sendable {
  public struct Hub: Encodable, Equatable, Sendable {
    public var baseUrl: String
    public var relyingParty: String

    public init(baseURL: String, relyingParty: String) {
      baseUrl = baseURL
      self.relyingParty = relyingParty
    }
  }

  /// Which of the app's builds this is.
  public enum Variant: String, Encodable, Sendable {
    case development, preview, production
  }

  /// The push a build is signed for.
  public struct Push: Encodable, Equatable, Sendable {
    public enum Environment: String, Encodable, Sendable {
      case sandbox, production
    }

    /// The bundle id, which is the APNs topic.
    public var topic: String
    public var environment: Environment

    public init(topic: String, environment: Environment) {
      self.topic = topic
      self.environment = environment
    }
  }

  public var script: CoreScript
  /// The hosted web app, whose pairing links this build opens.
  public var hostedAppURL: URL?
  /// The Hub this build signs in to; nil for a build that only pairs directly.
  public var hub: Hub?
  public var variant: Variant
  public var appVersion: String
  /// Which build of that version this is; nil when it is not known.
  public var buildNumber: String?
  public var deviceLabel: String
  /// Nil for a build that can receive none.
  public var push: Push?
  #if DEBUG
    /// Runs a core that reports no contract fingerprints: a test's script. A built
    /// core always has them, so the app never sets this.
    var allowsMissingFingerprints = false
  #endif

  public init(
    script: CoreScript, hostedAppURL: URL? = nil, hub: Hub? = nil, variant: Variant,
    appVersion: String, buildNumber: String? = nil, deviceLabel: String, push: Push? = nil
  ) {
    self.script = script
    self.hostedAppURL = hostedAppURL
    self.hub = hub
    self.variant = variant
    self.appVersion = appVersion
    self.buildNumber = buildNumber
    self.deviceLabel = deviceLabel
    self.push = push
  }
}

/// The running TypeScript core, and the app's only way to it: commands,
/// subscriptions and signals, all typed by `Contract/Generated`.
@MainActor @Observable public final class RycoCore {
  public enum Phase: Equatable, Sendable {
    case stopped
    case starting
    case running
    case failed(CoreFault)
  }

  public private(set) var phase: Phase = .stopped {
    didSet {
      guard phase != .starting else { return }
      let waiting = startWaiters
      startWaiters = [:]
      for waiter in waiting.values { waiter.resume() }
    }
  }

  /// Hears of every exception nothing in the core caught, with its stack.
  @ObservationIgnored public var onUncaughtException: ((_ message: String, _ stack: String) -> Void)?

  /// The pictures of the remote screens, which do not come as messages.
  public nonisolated let remoteFrames = RemoteFrames()

  @ObservationIgnored private let configuration: CoreConfiguration
  @ObservationIgnored private let services: PlatformServices
  @ObservationIgnored private let dispatcher: HostServiceDispatcher
  @ObservationIgnored private var instance: Instance?
  @ObservationIgnored private var nextID = 1
  @ObservationIgnored private var subscriptions: [Int: Subscription] = [:]
  @ObservationIgnored private var commands: [Int: @MainActor () -> Void] = [:]
  /// Commands that came while the core was starting.
  @ObservationIgnored private var startWaiters: [Int: CheckedContinuation<Void, Never>] = [:]
  /// The last signal of each kind, for a core that starts later.
  @ObservationIgnored private var signals: [String: String] = [:]
  /// The last standing command of each name, for a core that starts later.
  @ObservationIgnored private var standing: [String: @MainActor () -> Void] = [:]
  @ObservationIgnored private var signalTasks: [Task<Void, Never>] = []

  /// One started core; a restart replaces it, and with it everything it still sends.
  @MainActor private final class Instance {
    let id = UUID()
    let host = CoreHost()
    let messages = InboundMessages()
  }

  private struct Subscription {
    let request: String
    /// Connects the store to an instance; nil once the store is gone.
    let attach: @MainActor (InboundMessages) -> Bool
  }

  public init(configuration: CoreConfiguration, services: PlatformServices) {
    self.configuration = configuration
    self.services = services
    dispatcher = HostServiceDispatcher(services: services)
  }

  isolated deinit {
    for task in signalTasks { task.cancel() }
    instance?.messages.close()
    instance?.host.stop()
    if let instance { dispatcher.cancelAll(from: instance.id) }
  }

  // MARK: Lifecycle

  public func start() async {
    guard instance == nil else { return }
    followSignals()
    await boot()
  }

  /// Drops the JavaScript context and starts a new one. Subscriptions carry on
  /// with the new core's snapshots; commands in flight end as `notRunning`.
  public func restart() async {
    stopInstance()
    await boot()
  }

  private func stopInstance() {
    // At once: the host stops when its thread gets to it, and the old core may
    // still answer with a snapshot after the new one's.
    instance?.messages.close()
    instance?.host.stop()
    if let instance { dispatcher.cancelAll(from: instance.id) }
    instance = nil
    let unanswered = commands.values
    commands = [:]
    for end in unanswered { end() }
  }

  private func boot() async {
    let instance = Instance()
    self.instance = instance
    phase = .starting
    let script: (source: String, url: URL)
    do {
      script = try await configuration.script.load()
    } catch {
      if self.instance === instance { fail(error) }
      return
    }
    // A restart may have come in while the script loaded.
    guard self.instance === instance else { return }

    let messages = instance.messages
    let host = instance.host
    let id = instance.id
    let start: String
    do {
      start = try Wire.encode(StartConfiguration(configuration: configuration))
    } catch {
      fail(.couldNotStart("\(error)"))
      return
    }
    messages.setHandler(
      { [weak self, weak instance] _, body in
        let ready = try? JSONDecoder().decode(ReadyBody.self, from: body)
        return {
          guard let self, let instance, self.instance === instance else { return }
          self.coreIsReady(ready, instance)
        }
      }, for: 0)
    host.start(
      script: script.source,
      sourceURL: script.url,
      config: start,
      output: EngineOutput(
        message: { messages.post(kind: $0, id: $1, body: $2) },
        serviceCall: { [dispatcher, weak host] request in
          dispatcher.handle(request, from: id) { [weak host] in host?.receive($0) }
        },
        serviceCancel: { [dispatcher] in dispatcher.cancel($0, from: id) },
        uncaughtException: { [weak self] message, stack in
          CoreLog.error("Uncaught \(message)\n\(stack)")
          Task { @MainActor in self?.onUncaughtException?(message, stack) }
        }, remoteFrames: remoteFrames),
      inflater: services.inflater,
      onFault: { [weak self, weak instance] fault in
        Task { @MainActor in
          guard let self, let instance, self.instance === instance else { return }
          self.fail(fault)
        }
      })
  }

  private func coreIsReady(_ ready: ReadyBody?, _ instance: Instance) {
    guard let ready, ready.protocol == BridgeContracts.protocolVersion else {
      fail(.incompatible(features: []))
      return
    }
    let differing = isAllowedWithoutFingerprints(ready)
      ? [] : BridgeContracts.fingerprints.filter { ready.contracts[$0.key] != $0.value }.keys.sorted()
    guard differing.isEmpty else {
      fail(.incompatible(features: differing))
      return
    }
    phase = .running
    for signal in signals.values { instance.host.receive(signal) }
    for send in standing.values { send() }
    for (id, subscription) in subscriptions {
      if subscription.attach(instance.messages) {
        instance.host.receive(subscription.request)
      } else {
        subscriptions[id] = nil
      }
    }
  }

  private func isAllowedWithoutFingerprints(_ ready: ReadyBody) -> Bool {
    #if DEBUG
      configuration.allowsMissingFingerprints && ready.contracts.isEmpty
    #else
      false
    #endif
  }

  private func fail(_ fault: CoreFault) {
    CoreLog.error("The core is not running: \(fault)")
    stopInstance()
    phase = .failed(fault)
  }

  // MARK: Signals

  private func followSignals() {
    guard signalTasks.isEmpty else { return }
    let phases = services.appPhase.phases()
    let paths = services.networkPath.paths()
    let tokenChanges = services.notifications.deviceTokenChanges()
    let activityEvents = services.liveActivities.events()
    signalTasks = [
      Task { [weak self] in
        for await phase in phases { self?.send(HostAppPhaseSignal(phase: phase)) }
      },
      Task { [weak self] in
        for await path in paths { self?.send(path) }
      },
      Task { [weak self] in
        // An event and no state: a core that starts later asks for the token itself.
        for await _ in tokenChanges { self?.tell(HostDeviceTokenChangedSignal()) }
      },
      Task { [weak self] in
        for await event in activityEvents { self?.send(event) }
      },
    ]
  }

  private func send<Signal: HostSignal>(_ signal: Signal) {
    signals[Signal.name] = tell(signal)
  }

  private func send(_ event: LiveActivityEvent) {
    switch event {
    case .permission(let signal): send(signal)
    case .startToken(let signal): send(signal)
    case .token(let signal):
      // A core that starts later hears the token of every card that is still there.
      let message = tell(signal)
      signals["\(type(of: signal).name)/\(signal.activityId)"] = signal.token == nil ? nil : message
    }
  }

  /// To the running core only.
  @discardableResult private func tell<Signal: HostSignal>(_ signal: Signal) -> String? {
    guard let message = Wire.encodeOrLog(SignalMessage(signal)) else { return nil }
    if phase == .running { instance?.host.receive(message) }
    return message
  }

  // MARK: Subscriptions

  /// Opens a subscription that lasts as long as the store is held. It survives
  /// a restart of the core and may be made before the core has started.
  public func subscribe<Topic: BridgeTopic>(to topic: Topic) -> TopicStore<Topic> {
    let id = nextID
    nextID += 1
    let store = TopicStore(topic: topic)
    let message = SubscribeMessage(id: id, topic: Topic.name, params: topic)
    guard let request = Wire.encodeOrLog(message) else {
      store.fail(BridgeError(code: "invalid-request", message: "This could not be shown."))
      return store
    }
    let subscription = Subscription(
      request: request,
      attach: { [weak store] messages in
        guard let store else { return false }
        store.coreDidRestart()
        messages.setHandler(
          { [weak store] kind, body in
            let update = TopicUpdate<Topic>(kind: kind, body: body)
            return { store?.apply(update) }
          }, for: id)
        return true
      })
    subscriptions[id] = subscription
    store.register(
      requestSnapshot: { [weak self] in self?.post(ResyncMessage(id: id)) ?? false },
      onEnd: { [weak self] in Task { @MainActor in self?.unsubscribe(id) } })
    if phase == .running, let instance, subscription.attach(instance.messages) {
      instance.host.receive(subscription.request)
    }
    return store
  }

  private func unsubscribe(_ id: Int) {
    guard subscriptions.removeValue(forKey: id) != nil else { return }
    instance?.messages.setHandler(nil, for: id)
    post(UnsubscribeMessage(id: id))
  }

  // MARK: Commands

  /// Tells the core something about the app that holds until told otherwise, such as which screen
  /// is in front. Every core hears it: the running one now, and one that starts later or replaces
  /// it before it shows anything. The last command of a type counts, and an answer is not given.
  ///
  /// A command that acts once goes through `run`, or a restart would do it again.
  public func keep<Command: BridgeCommand>(_ command: Command)
  where Command.Failure == NoFailure {
    let send: @MainActor () -> Void = { [weak self] in
      guard let self else { return }
      let id = nextID
      nextID += 1
      post(CommandMessage(id: id, name: Command.name, payload: command))
    }
    standing[Command.name] = send
    if phase == .running { send() }
  }

  /// Runs a command and waits for its answer, while the core is still starting
  /// for that first. Cancelling the task cancels the command.
  public func run<Command: BridgeCommand>(
    _ command: Command
  ) async throws(CommandError<Command.Failure>) -> Command.Result {
    typealias Answer = Result<Command.Result, CommandError<Command.Failure>>
    let id = nextID
    nextID += 1
    if phase == .starting {
      await waitForStart(id)
      if Task.isCancelled { throw .cancelled }
    }
    guard phase == .running, let instance else { throw .notRunning }
    let message: String
    do {
      message = try Wire.encode(CommandMessage(id: id, name: Command.name, payload: command))
    } catch {
      // A number that is not finite: a bug in the caller, and no reason to crash.
      CoreLog.error("\(Command.name) cannot be sent: \(error)")
      throw .unexpected(message: "Something went wrong. Try again.")
    }
    let answer = await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Answer, Never>) in
        // Whoever takes the entry out resumes: the answer or the end of the core.
        commands[id] = { continuation.resume(returning: .failure(.notRunning)) }
        instance.messages.setHandler(
          { [weak self] kind, body in
            let answer = Self.answer(to: Command.self, kind: kind, body: body)
            return {
              guard let self, self.commands.removeValue(forKey: id) != nil else { return }
              self.instance?.messages.setHandler(nil, for: id)
              continuation.resume(returning: answer)
            }
          }, for: id)
        instance.host.receive(message)
        if Task.isCancelled { post(CancelMessage(id: id)) }
      }
    } onCancel: {
      Task { @MainActor [weak self] in
        guard let self, self.commands[id] != nil else { return }
        self.post(CancelMessage(id: id))
      }
    }
    return try answer.get()
  }

  /// Returns when the core runs or has failed to, or when the task is cancelled.
  private func waitForStart(_ id: Int) async {
    await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        if Task.isCancelled { continuation.resume() } else { startWaiters[id] = continuation }
      }
    } onCancel: {
      Task { @MainActor [weak self] in self?.startWaiters.removeValue(forKey: id)?.resume() }
    }
  }

  private nonisolated static func answer<Command: BridgeCommand>(
    to _: Command.Type, kind: CoreMessageKind, body: Data
  ) -> Result<Command.Result, CommandError<Command.Failure>> {
    let decoder = JSONDecoder()
    do {
      if kind == .result {
        return .success(try decoder.decode(ResultBody<Command.Result>.self, from: body).value)
      }
      let error = try decoder.decode(ErrorBody.self, from: body).error
      if let failure = Command.Failure(rawValue: error.code) {
        return .failure(.failed(failure, message: error.message))
      }
      return .failure(error.code == "cancelled" ? .cancelled : .unexpected(message: error.message))
    } catch {
      CoreLog.error(
        "\(Command.name) got an unreadable answer: \(describeUnreadable(error, in: body))")
      return .failure(.unexpected(message: "Something went wrong. Try again."))
    }
  }

  /// False when no core is running, which would not hear it.
  @discardableResult private func post(_ message: some Encodable) -> Bool {
    guard phase == .running, let instance, let json = Wire.encodeOrLog(message) else {
      return false
    }
    instance.host.receive(json)
    return true
  }
}

// MARK: Messages (`HostMessage` in packages/mobile-core/src/bridge/protocol.ts)

private struct CommandMessage<Payload: Encodable>: Encodable {
  let type = "command"
  let id: Int
  let name: String
  let payload: Payload
}

private struct CancelMessage: Encodable {
  let type = "cancel"
  let id: Int
}

private struct SubscribeMessage<Params: Encodable>: Encodable {
  let type = "subscribe"
  let id: Int
  let topic: String
  let params: Params
}

private struct UnsubscribeMessage: Encodable {
  let type = "unsubscribe"
  let id: Int
}

private struct ResyncMessage: Encodable {
  let type = "resync"
  let id: Int
}

/// `CoreConfig` in packages/mobile-core/src/core.ts.
private struct StartConfiguration: Encodable {
  let configuration: CoreConfiguration

  /// What is missing is null, not absent.
  func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(configuration.hostedAppURL, forKey: .hostedAppUrl)
    try container.encode(configuration.hub, forKey: .hub)
    try container.encode(configuration.variant, forKey: .variant)
    try container.encode(configuration.appVersion, forKey: .appVersion)
    try container.encode(configuration.buildNumber, forKey: .buildNumber)
    try container.encode(configuration.deviceLabel, forKey: .deviceLabel)
    try container.encode(configuration.push, forKey: .push)
  }

  private enum CodingKeys: String, CodingKey {
    case hostedAppUrl, hub, variant, appVersion, buildNumber, deviceLabel, push
  }
}

private struct ReadyBody: Decodable {
  let `protocol`: Int
  let contracts: [String: String]
}

private struct ResultBody<Value: Decodable>: Decodable {
  let value: Value
}
