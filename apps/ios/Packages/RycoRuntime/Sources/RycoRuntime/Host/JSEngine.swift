import Foundation
@preconcurrency import JavaScriptCore
import Security

/// What a running core tells the rest of the app, from the JavaScript thread.
struct EngineOutput: Sendable {
  /// A bridge message (`CoreMessages` in `packages/mobile-core/src/bridge/protocol.ts`).
  let message: @Sendable (_ kind: String, _ id: Int, _ body: String) -> Void
  let serviceCall: @Sendable (HostServiceRequest) -> Void
  let serviceCancel: @Sendable (_ id: Int) -> Void
  /// An exception nothing in JavaScript caught, or (in a debug build) a rejected promise.
  let uncaughtException: @Sendable (_ message: String, _ stack: String) -> Void
  var remoteFrames = RemoteFrames()
}

/// Seconds since the device started.
struct DeviceClock: Sendable {
  var now: @Sendable () -> TimeInterval = {
    TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9
  }
  /// Without the time it slept.
  var awake: @Sendable () -> TimeInterval = {
    TimeInterval(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
  }
}

/// One JavaScript context with the core in it. Lives on its `JSThread`: only
/// `CoreHost` reaches it, and only from there. The functions it installs are
/// `NativeHost` in `packages/mobile-core/src/host/native.ts`.
final class JSEngine {
  private let context: JSContext
  private let network: HostNetwork
  private let output: EngineOutput
  private let inflater: any RelayPayloadInflater
  private var core: JSValue?
  private var callbacks: JSValue?
  /// `dueAt` is on `clock.now`.
  private var timers: [Int: (timer: Timer, dueAt: TimeInterval)] = [:]
  private let clock: DeviceClock
  /// The device's sleep since it started, as of which `timers` are set.
  private var countedSleep: TimeInterval
  /// Set by the context's exception handler, for `start` to throw.
  private var lastException: (message: String, stack: String)?

  init(
    output: EngineOutput,
    inflater: any RelayPayloadInflater,
    clock: DeviceClock,
    onNetworkEvent: @escaping @Sendable (NetworkEvent) -> Void,
    onTimer: @escaping @Sendable (Int) -> Void,
    onInflated: @escaping @Sendable (Int, Result<Data, any Error>) -> Void
  ) {
    self.output = output
    self.inflater = inflater
    self.clock = clock
    countedSleep = clock.now() - clock.awake()
    context = JSContext(virtualMachine: JSVirtualMachine())
    context.name = "Ryco core"
    #if DEBUG
      context.isInspectable = true
    #endif
    network = HostNetwork(onEvent: onNetworkEvent)
    context.exceptionHandler = { [weak self] _, exception in
      let message = exception?.toString() ?? "Unknown exception"
      let stack = exception?.objectForKeyedSubscript("stack")?.toString() ?? ""
      self?.lastException = (message, stack)
      output.uncaughtException(message, stack)
    }
    #if DEBUG
      reportUnhandledRejections()
    #endif
    install(onTimer: onTimer, onInflated: onInflated)
  }

  #if DEBUG
    /// Reports a promise that is rejected and has no handler when the running
    /// JavaScript is done, like an exception nothing caught. JavaScriptCore offers
    /// this only as a private function, which must not be in a released app; that
    /// one's log hides messages anyway (`CoreLog`).
    private func reportUnhandledRejections() {
      typealias SetCallback = @convention(c) (
        JSGlobalContextRef, JSObjectRef, UnsafeMutablePointer<JSValueRef?>?
      ) -> Void
      let anyLibrary = UnsafeMutableRawPointer(bitPattern: -2)  // RTLD_DEFAULT
      guard let symbol = dlsym(anyLibrary, "JSGlobalContextSetUnhandledRejectionCallback") else {
        CoreLog.error("Unhandled promise rejections are not reported on this system.")
        return
      }
      let output = output
      let report: @convention(block) (JSValue, JSValue) -> Void = { _, reason in
        let stack = reason.isObject ? reason.objectForKeyedSubscript("stack") : nil
        output.uncaughtException(
          "Unhandled rejection: \(reason.toString() ?? "unknown")",
          stack.flatMap { $0.isString ? $0.toString() : nil } ?? "")
      }
      let callback = JSValue(object: report, in: context)!
      unsafeBitCast(symbol, to: SetCallback.self)(
        context.jsGlobalContextRef, callback.jsValueRef, nil)
    }
  #endif

  /// Evaluates the core and boots it.
  func start(script: String, sourceURL: URL, config: String) throws(CoreFault) {
    context.evaluateScript(script, withSourceURL: sourceURL)
    guard let core = context.objectForKeyedSubscript("__rycoCore"), core.isObject else {
      throw startFault("The script does not define a core.")
    }
    self.core = core
    callbacks = core.objectForKeyedSubscript("callbacks")
    lastException = nil
    core.invokeMethod("start", withArguments: [config])
    if lastException != nil { throw startFault("The core did not start.") }
  }

  private func startFault(_ fallback: String) -> CoreFault {
    .couldNotStart(lastException?.message ?? fallback)
  }

  /// A `Timer` waits while the device sleeps, but JavaScript means the time of day: a deadline
  /// that passed meanwhile is over now, not a minute after the person came back. Called with
  /// whatever reaches the core first, the app's return above all.
  private func countSleep() {
    let now = clock.now()
    let asleep = now - clock.awake()
    guard asleep - countedSleep > 0.1 else { return }
    countedSleep = asleep
    // Those that are over fire in the order they are set, so in the one they were due.
    for timer in timers.values.sorted(by: { $0.dueAt < $1.dueAt }) {
      timer.timer.fireDate = Date(timeIntervalSinceNow: timer.dueAt - now)
    }
  }

  func receive(_ message: String) {
    countSleep()
    core?.invokeMethod("receive", withArguments: [message])
  }

  /// Ends everything that could still call into the context.
  func stop() {
    for timer in timers.values { timer.timer.invalidate() }
    timers = [:]
    network.invalidate()
    core = nil
    callbacks = nil
  }

  func timerFired(_ id: Int) {
    timers[id] = nil
    callbacks?.invokeMethod("timerFired", withArguments: [id])
  }

  func inflated(_ id: Int, _ result: Result<Data, any Error>) {
    switch result {
    case .success(let output):
      callbacks?.invokeMethod("inflated", withArguments: [id, context.arrayBuffer(output)])
    case .failure(let error):
      callbacks?.invokeMethod("inflateFailed", withArguments: [id, error.localizedDescription])
    }
  }

  func handle(_ event: NetworkEvent) {
    countSleep()
    network.settle(event)
    let call: (name: String, arguments: [Any])? =
      switch event {
      case .fetchCompleted(let id, let status, let url, let headers, let body):
        ("fetchCompleted", [id, status, url, headers, context.arrayBuffer(body)])
      case .fetchFailed(let id, let message): ("fetchFailed", [id, message])
      case .socketOpened(let id, let name): ("socketOpened", [id, name])
      case .socketText(let id, let text): ("socketMessage", [id, text])
      case .socketBytes(let id, let data): ("socketMessage", [id, context.arrayBuffer(data)])
      case .socketSent(let id): ("socketSent", [id])
      case .socketFlushed, .socketReceiveFailed: nil
      case .socketClosed(let id, let code, let reason, let clean):
        ("socketClosed", [id, code, reason, clean])
      }
    if let call { callbacks?.invokeMethod(call.name, withArguments: call.arguments) }
  }

  // MARK: What JavaScript can call

  private func install(
    onTimer: @escaping @Sendable (Int) -> Void,
    onInflated: @escaping @Sendable (Int, Result<Data, any Error>) -> Void
  ) {
    let host = JSValue(newObjectIn: context)!
    func define(_ name: String, _ function: Any) {
      host.setObject(function, forKeyedSubscript: name as NSString)
    }
    installBasics(define)
    installTimers(define, onTimer: onTimer)
    installText(define)
    installNetwork(define)
    installInflate(define, onInflated: onInflated)
    installRemoteFrames(define)
    context.setObject(host, forKeyedSubscript: "__rycoHost" as NSString)
  }

  private typealias Define = (_ name: String, _ function: Any) -> Void

  private func installBasics(_ define: Define) {
    let output = output
    define("now", { ProcessInfo.processInfo.systemUptime * 1000 } as @convention(block) () -> Double)
    define(
      "log",
      { level, message in CoreLog.write(message, level: level) }
        as @convention(block) (String, String) -> Void)
    define(
      "reportError",
      { message, stack in output.uncaughtException(message, stack) }
        as @convention(block) (String, String) -> Void)
    define(
      "send",
      { kind, id, body in output.message(kind, id, body) }
        as @convention(block) (String, Int, String) -> Void)
    define(
      "callService",
      { id, name, payload in
        output.serviceCall(.init(id: id, name: name, payload: Data(payload.utf8)))
      } as @convention(block) (Int, String, String) -> Void)
    define("cancelService", { output.serviceCancel($0) } as @convention(block) (Int) -> Void)
    define(
      "fillRandom",
      { target in
        target.withTypedArrayBytes { bytes in
          guard let start = bytes.baseAddress else { return }
          let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, start)
          // Going on with predictable keys would be worse than ending the process.
          precondition(status == errSecSuccess, "The system has no random bytes.")
        }
      } as @convention(block) (JSValue) -> Void)
    define(
      "randomUUID", { UUID().uuidString.lowercased() } as @convention(block) () -> String)
  }

  private func installTimers(_ define: Define, onTimer: @escaping @Sendable (Int) -> Void) {
    define(
      "setTimer",
      { [weak self] id, delay in
        guard delay > 0 else {
          // A yield, which Effect's scheduler asks for constantly.
          onTimer(id)
          return
        }
        guard let self else { return }
        countSleep()
        let timer = Timer(timeInterval: delay / 1000, repeats: false) { _ in onTimer(id) }
        timers[id] = (timer, clock.now() + delay / 1000)
        RunLoop.current.add(timer, forMode: .default)
      } as @convention(block) (Int, Double) -> Void)
    define(
      "clearTimer",
      { [weak self] id in self?.timers.removeValue(forKey: id)?.timer.invalidate() }
        as @convention(block) (Int) -> Void)
  }

  private func installText(_ define: Define) {
    let context = Unretained(context)
    define(
      "utf8Encode",
      { text in
        var text = text
        return text.withUTF8 { bytes in
          context.value.arrayBuffer(byteCount: bytes.count) { $0.copyBytes(from: bytes) }
        }
      } as @convention(block) (String) -> JSValue)
    define(
      "utf8Decode",
      { value, fatal in
        orNull(
          value.withTypedArrayBytes { bytes in
            fatal
              ? String(validating: bytes, as: UTF8.self) : String(decoding: bytes, as: UTF8.self)
          })
      } as @convention(block) (JSValue, Bool) -> Any)
    define(
      "domainToAscii",
      { host in
        // Foundation converts a host name to its IDNA form while it parses. `URL.host()`
        // would give the percent-encoded one.
        orNull(URLComponents(string: "http://\(host)/")?.encodedHost)
      } as @convention(block) (String) -> Any)
  }

  private func installInflate(
    _ define: Define, onInflated: @escaping @Sendable (Int, Result<Data, any Error>) -> Void
  ) {
    let inflater = inflater
    define(
      "inflateStart",
      { id, body, maxOutputBytes in
        let body = body.typedArrayData
        Task {
          do {
            let output = try await inflater.inflateRaw(body, maxOutputBytes: maxOutputBytes)
            onInflated(id, .success(output))
          } catch {
            onInflated(id, .failure(error))
          }
        }
      } as @convention(block) (Int, JSValue, Int) -> Void)
  }

  private func installRemoteFrames(_ define: Define) {
    let remoteFrames = output.remoteFrames
    define(
      "showRemoteFrame",
      { streamId, kind, data in
        remoteFrames.show(streamId, kind) {
          data.isNull
            ? nil : data.isString ? Data(base64Encoded: data.toString()) : data.typedArrayData
        }
      } as @convention(block) (String, String, JSValue) -> Void)
  }

  private func installNetwork(_ define: Define) {
    let network = network
    define(
      "fetchStart",
      { id, url, method, headers, body in
        let data: Data? =
          body.isNull ? nil : body.isString ? Data(body.toString().utf8) : body.typedArrayData
        network.startFetch(id: id, url: url, method: method, headers: headers, body: data)
      } as @convention(block) (Int, String, String, [String: String], JSValue) -> Void)
    define("fetchAbort", { network.abortFetch(id: $0) } as @convention(block) (Int) -> Void)
    define(
      "socketOpen",
      { id, url, protocols, headers in
        network.openSocket(id: id, url: url, protocols: protocols, headers: headers)
      } as @convention(block) (Int, String, [String], [String: String]) -> Void)
    define(
      "socketSend",
      { id, data in
        network.send(data.isString ? .string(data.toString()) : .data(data.typedArrayData), to: id)
      } as @convention(block) (Int, JSValue) -> Void)
    define(
      "socketClose",
      { id, code, reason in network.closeSocket(id: id, code: code, reason: reason) }
        as @convention(block) (Int, Int, String) -> Void)
  }
}

/// JavaScript's `null`; a nil would arrive as `undefined`.
private func orNull(_ value: Any?) -> Any { value ?? NSNull() }

/// The context, for functions the context itself holds: a strong reference
/// from them would keep both alive forever. They run only while it is alive.
private struct Unretained {
  private unowned let context: JSContext

  init(_ context: JSContext) {
    self.context = context
  }

  var value: JSContext { context }
}
