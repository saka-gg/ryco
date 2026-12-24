import Foundation

#if os(iOS)
  import MetricKit
#endif

/// A crash of an earlier run, as iOS recorded it.
public struct CrashReport: Hashable, Sendable {
  public let date: Date
  public let message: String
  /// The innermost frames of the thread that crashed: a binary's name and an offset in it, which
  /// the build's symbols resolve. Nil when iOS gave none.
  public let stack: String?
}

extension CrashReport {
  private static let longestStack = 24

  /// The frames of a `MXCallStackTree`, as its `jsonRepresentation()` has them.
  static func stack(from tree: Data) -> String? {
    struct Tree: Decodable {
      let callStacks: [CallStack]
    }
    struct CallStack: Decodable {
      let threadAttributed: Bool?
      let callStackRootFrames: [Frame]
    }
    struct Frame: Decodable {
      let binaryName: String?
      let offsetIntoBinaryTextSegment: Int?
      let subFrames: [Frame]?
    }
    guard let stacks = try? JSONDecoder().decode(Tree.self, from: tree).callStacks,
      let stack = stacks.first(where: { $0.threadAttributed == true }) ?? stacks.first
    else { return nil }
    var lines: [String] = []
    // A crash has one frame at each depth.
    var frame = stack.callStackRootFrames.first
    while let current = frame, lines.count < longestStack {
      // In hexadecimal, which the core does not take for a private number.
      let offset = String(current.offsetIntoBinaryTextSegment ?? 0, radix: 16)
      lines.append("at \(current.binaryName ?? "unknown") + 0x\(offset)")
      frame = current.subFrames?.first
    }
    return lines.isEmpty ? nil : lines.joined(separator: "\n")
  }
}

#if os(iOS)
  extension CrashReport {
    init(_ crash: MXCrashDiagnostic, at date: Date) {
      self.date = date
      let facts: [String?] = [
        crash.exceptionReason?.exceptionName ?? "The app stopped",
        crash.exceptionReason?.composedMessage,
        crash.terminationReason,
        crash.signal.map { "Signal \($0)" },
        crash.exceptionType.map { "Exception type \($0)" },
        "Version \(crash.applicationVersion) (\(crash.metaData.applicationBuildVersion))",
      ]
      message = facts.compactMap { $0 }.joined(separator: ". ")
      stack = Self.stack(from: crash.callStackTree.jsonRepresentation())
    }

    /// iOS hands each crash over once, at a later start of the app. Listening ends with the stream.
    public static func arriving() -> AsyncStream<[CrashReport]> {
      let (stream, continuation) = AsyncStream.makeStream(of: [CrashReport].self)
      let subscriber = Subscriber(continuation)
      MXMetricManager.shared.add(subscriber)
      continuation.onTermination = { _ in MXMetricManager.shared.remove(subscriber) }
      return stream
    }

    private final class Subscriber: NSObject, MXMetricManagerSubscriber, Sendable {
      private let reports: AsyncStream<[CrashReport]>.Continuation

      init(_ reports: AsyncStream<[CrashReport]>.Continuation) { self.reports = reports }

      func didReceive(_ payloads: [MXDiagnosticPayload]) {
        let crashes = payloads.flatMap { payload in
          (payload.crashDiagnostics ?? []).map { CrashReport($0, at: payload.timeStampEnd) }
        }
        if !crashes.isEmpty { reports.yield(crashes) }
      }
    }
  }
#endif
