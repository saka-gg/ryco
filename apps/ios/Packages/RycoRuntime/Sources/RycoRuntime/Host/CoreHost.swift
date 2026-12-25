import Foundation

/// Why there is no running core.
public enum CoreFault: Error, Equatable, Sendable {
  /// The script could not be read or downloaded.
  case scriptUnavailable(String)
  /// It threw while it loaded or started.
  case couldNotStart(String)
  /// It speaks another version of the bridge, or its contract for these features differs.
  case incompatible(features: [String])
}

/// One core on its own thread. A restart makes a new one.
final class CoreHost: Sendable {
  /// Holds the engine for the blocks of one `JSThread`, the only code that touches it.
  private final class Confined: @unchecked Sendable {
    var engine: JSEngine?
  }

  private let thread = JSThread()
  private let confined = Confined()

  func start(
    script: String, sourceURL: URL, config: String, output: EngineOutput,
    inflater: any RelayPayloadInflater,
    clock: DeviceClock = DeviceClock(),
    onFault: @escaping @Sendable (CoreFault) -> Void
  ) {
    thread.perform { [thread, confined] in
      let perform: @Sendable (@escaping @Sendable (JSEngine) -> Void) -> Void = { body in
        thread.perform { if let engine = confined.engine { body(engine) } }
      }
      let engine = JSEngine(
        output: output,
        inflater: inflater,
        clock: clock,
        onNetworkEvent: { event in perform { $0.handle(event) } },
        onTimer: { id in perform { $0.timerFired(id) } },
        onInflated: { id, result in perform { $0.inflated(id, result) } })
      confined.engine = engine
      do throws(CoreFault) {
        try engine.start(script: script, sourceURL: sourceURL, config: config)
      } catch {
        onFault(error)
      }
    }
  }

  func receive(_ message: String) {
    thread.perform { [confined] in confined.engine?.receive(message) }
  }

  /// Safe to call more than once. Nothing reaches `output` after it has taken effect.
  func stop() {
    thread.perform { [confined] in
      confined.engine?.stop()
      confined.engine = nil
    }
    thread.stop()
  }

  deinit { stop() }
}
