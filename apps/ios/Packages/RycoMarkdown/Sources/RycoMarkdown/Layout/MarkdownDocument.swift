import SwiftUI

/// A markdown text on its way to the screen. Belongs to one view at a time; `DocumentCache` keeps
/// it when the view goes away.
@MainActor
final class MarkdownDocument {
  private(set) var segments: [Segment] = []
  /// Where each segment starts, and the end of the last.
  private(set) var offsets: [CGFloat] = [0]
  private(set) var shown: Composer.Input?
  /// Called when a worker's result is on screen.
  var onChange: (() -> Void)?
  /// How long the main thread was busy showing a worker's result, for the performance tests.
  var onMeasure: ((Duration) -> Void)?

  private let composer = Composer()
  private var wanted: Composer.Input?
  /// What a worker is busy with.
  private var working: Composer.Input?
  private var needsColor = false
  private var waiting: [CheckedContinuation<Void, Never>] = []

  var height: CGFloat { offsets.last! }
  var width: CGFloat { shown?.width ?? 0 }

  /// Shows `input`: at once when there is nothing of it on screen yet or it is `urgent`, else as
  /// soon as a worker is done with it. Versions that arrive in the meantime are skipped.
  func show(_ input: Composer.Input, urgent: Bool = false) {
    wanted = input
    if input == shown { return }
    if working == nil, shown == nil || urgent {
      apply(composer.update(input, colors: false), input)
    }
    work()
  }

  /// Works out `input` without holding up the caller.
  func prepare(_ input: Composer.Input) {
    wanted = input
    work()
  }

  /// Waits until everything asked for is on screen.
  func settle() async {
    if working != nil { await withCheckedContinuation { waiting.append($0) } }
  }

  /// Whether it shows what it was asked to, except perhaps for the colors of code.
  var isCurrent: Bool {
    shown != nil && shown == wanted && (working == nil || working == shown)
  }

  /// Starts the next piece of work, unless one is running.
  private func work() {
    guard working == nil else { return }
    guard let input = wanted, input != shown || needsColor else {
      for continuation in waiting { continuation.resume() }
      waiting = []
      return
    }
    working = input
    let composer = composer
    DispatchQueue.global(qos: .userInitiated).async {
      let composition = composer.update(input, colors: true)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          let start = self.onMeasure.map { _ in ContinuousClock.now }
          self.working = nil
          self.apply(composition, input)
          self.onChange?()
          if let start { self.onMeasure?(ContinuousClock.now - start) }
          self.work()
        }
      }
    }
  }

  private func apply(_ composition: Composition, _ input: Composer.Input) {
    for change in composition.changes { change.segment.apply(change) }
    segments = composition.segments
    needsColor = composition.needsColor
    shown = input
    var y: CGFloat = 0
    offsets = [0]
    offsets.reserveCapacity(segments.count + 1)
    for segment in segments {
      y += segment.placement.spacing
      offsets[offsets.count - 1] = y
      y += segment.height(width: input.width)
      offsets.append(y)
    }
  }
}

/// Documents whose views are gone, ready to be shown again: a thread's list makes and drops views
/// as it scrolls.
@MainActor
final class DocumentCache {
  static let shared = DocumentCache()

  /// About forty long replies.
  private let limit: Int
  private var entries: [(input: Composer.Input, document: MarkdownDocument)] = []
  private var size = 0

  init(limit: Int = 600_000) {
    self.limit = limit
    #if canImport(UIKit)
      NotificationCenter.default.addObserver(
        forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.removeAll() }
      }
    #endif
  }

  /// Takes the document out, since only one view may show it.
  func take(_ input: Composer.Input) -> MarkdownDocument? {
    guard let index = entries.lastIndex(where: { $0.input == input }) else { return nil }
    let entry = entries.remove(at: index)
    size -= entry.input.text.utf8.count
    return entry.document
  }

  func contains(_ input: Composer.Input) -> Bool {
    entries.contains { $0.input == input }
  }

  func put(_ document: MarkdownDocument) {
    guard let input = document.shown, document.isCurrent, !contains(input) else { return }
    document.onChange = nil
    entries.append((input, document))
    size += input.text.utf8.count
    while size > limit, !entries.isEmpty {
      size -= entries.removeFirst().input.text.utf8.count
    }
  }

  func removeAll() {
    entries = []
    size = 0
  }
}
