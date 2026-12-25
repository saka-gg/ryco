import SwiftUI

/// A running time in the core's words: "40 s", "14 min", "2 h 5 min" (`durationLabel`).
public enum RycoRunningTime {
  public static func label(from start: Date, to now: Date) -> String {
    let seconds = max(0, Int(now.timeIntervalSince(start)))
    if seconds < 60 { return "\(seconds) s" }
    let minutes = seconds / 60
    return minutes < 60 ? "\(minutes) min" : "\(minutes / 60) h \(minutes % 60) min"
  }

  /// Ticks when ``label(from:to:)`` changes: every second at first, then every minute. A list of
  /// running chats costs nothing in between.
  struct Schedule: TimelineSchedule {
    let start: Date

    func entries(from date: Date, mode: TimelineScheduleMode) -> UnfoldFirstSequence<Date> {
      sequence(first: Self.tick(after: start, at: date)) { Self.next(after: start, from: $0) }
    }

    /// The last change up to `date`.
    static func tick(after start: Date, at date: Date) -> Date {
      let elapsed = max(0, date.timeIntervalSince(start))
      let step: TimeInterval = elapsed < 60 ? 1 : 60
      return start.addingTimeInterval((elapsed / step).rounded(.down) * step)
    }

    static func next(after start: Date, from date: Date) -> Date {
      // Rounded: the sum of an instant and a step is not exact.
      let elapsed = date.timeIntervalSince(start).rounded()
      return start.addingTimeInterval(elapsed + (elapsed < 60 ? 1 : 60))
    }
  }
}

/// Redraws `content` whenever the running time since `start` reads differently.
struct RycoRunningTimeView<Content: View>: View {
  let start: Date
  @ViewBuilder let content: (_ label: String) -> Content

  var body: some View {
    TimelineView(RycoRunningTime.Schedule(start: start)) { context in
      content(RycoRunningTime.label(from: start, to: context.date))
    }
  }
}
