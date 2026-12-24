import Foundation

/// The one thread that touches a JavaScript context.
///
/// A thread and not a dispatch queue: JavaScriptCore sizes its recursion limit
/// from the stack, and other threads than the main one get 512 KB by default.
final class JSThread: Sendable {
  private static let stackSize = 8 << 20

  // A CFRunLoop may be used from any thread; the type just does not say so.
  private nonisolated(unsafe) let runLoop: CFRunLoop

  init() {
    final class Started: @unchecked Sendable {
      var runLoop: CFRunLoop?
      let signal = DispatchSemaphore(value: 0)
    }
    let started = Started()
    let thread = Thread {
      started.runLoop = CFRunLoopGetCurrent()
      // A run loop without a source returns at once.
      RunLoop.current.add(NSMachPort(), forMode: .default)
      started.signal.signal()
      while !Thread.current.isCancelled {
        autoreleasepool { _ = RunLoop.current.run(mode: .default, before: .distantFuture) }
      }
    }
    thread.stackSize = Self.stackSize
    thread.qualityOfService = .userInteractive
    thread.name = "space.ryco.javascript"
    thread.start()
    started.signal.wait()
    // Written before the signal, on the thread that has started by now.
    runLoop = started.runLoop!
  }

  /// Runs `block` on the thread, after everything already asked for.
  func perform(_ block: @escaping @Sendable () -> Void) {
    CFRunLoopPerformBlock(runLoop, CFRunLoopMode.defaultMode.rawValue, block)
    CFRunLoopWakeUp(runLoop)
  }

  /// Ends the thread once the blocks already asked for have run.
  func stop() {
    perform {
      Thread.current.cancel()
      // Running a block does not make the loop's `run` return; without this the
      // thread would wait for another event that never comes.
      CFRunLoopStop(CFRunLoopGetCurrent())
    }
  }
}
