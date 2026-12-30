import UIKit

/// Looks for words in the lines of a diff, all of them and each to its end: what is on screen is a
/// few of them, and the start of a very long one.
@MainActor final class DiffSearch: UIFindSession {
  struct Match: Equatable, Sendable {
    let line: Int
    /// In the text that is drawn; past its end, the sign that says that there is more.
    let range: NSRange
  }

  /// One letter in a large diff; nobody steps through more.
  nonisolated private static let mostMatches = 50_000

  /// Asked again of other lines, such as when more of the file is shown.
  var lines: DiffRows {
    didSet {
      guard lines.id != oldValue.id else { return }
      let line = found?.line
      // They are places in lines that are gone.
      (matches, index) = ([], nil)
      if !query.isEmpty { look(from: line) }
    }
  }
  /// The first line on screen: the reader goes on from there.
  var firstLine: () -> Int = { 0 }

  private let changed: (_ goesThere: Bool) -> Void
  private var query = ""
  private var options: NSString.CompareOptions = []
  private var wholeWords = UITextSearchOptions.WordMatchMethod.contains
  private var matches: [Match] = []
  private var index: Int?
  private var looking: Task<Void, Never>?

  init(_ lines: DiffRows, changed: @escaping (_ goesThere: Bool) -> Void) {
    self.lines = lines
    self.changed = changed
    super.init()
  }

  var found: Match? { index.map { matches[$0] } }

  func ranges(in line: Int) -> [NSRange] {
    var ranges: [NSRange] = []
    for at in matches.partitioningIndex(line)..<matches.count {
      guard matches[at].line == line else { break }
      if ranges.last != matches[at].range { ranges.append(matches[at].range) }
    }
    return ranges
  }

  func current(in line: Int) -> NSRange? { found.flatMap { $0.line == line ? $0.range : nil } }

  // MARK: UIFindSession

  override var resultCount: Int { matches.count }
  override var highlightedResultIndex: Int { index ?? NSNotFound }
  override var searchResultDisplayStyle: SearchResultDisplayStyle {
    get { .currentAndTotal }
    set {}
  }
  override var supportsReplacement: Bool { false }

  override func performSearch(query: String, options: UITextSearchOptions?) {
    self.query = query
    self.options = options?.stringCompareOptions ?? .caseInsensitive
    wholeWords = options?.wordMatchMethod ?? .contains
    look(from: nil)
  }

  override func highlightNextResult(in direction: UITextStorageDirection) {
    guard !matches.isEmpty else { return }
    let step = direction == .forward ? 1 : matches.count - 1
    index = index.map { ($0 + step) % matches.count } ?? 0
    changed(true)
    if let found { UIAccessibility.post(notification: .announcement, argument: lines.rows[found.line].text) }
  }

  override func invalidateFoundResults() {
    looking?.cancel()
    (matches, index) = ([], nil)
    changed(false)
  }

  /// `line` is where the reader was; without one it is what is on screen.
  private func look(from line: Int?) {
    looking?.cancel()
    guard !query.isEmpty else { return invalidateFoundResults() }
    looking = Task { [lines, query, options, wholeWords, weak self] in
      let found = await Self.matches(of: query, in: lines, options: options, word: wholeWords)
      guard let self, !Task.isCancelled, let found else { return }
      matches = found
      let next = found.partitioningIndex(line ?? firstLine())
      index = found.isEmpty ? nil : next < found.count ? next : 0
      changed(line == nil)
    }
  }

  @concurrent nonisolated static func matches(
    of query: String, in lines: DiffRows, options: NSString.CompareOptions,
    word: UITextSearchOptions.WordMatchMethod
  ) async -> [Match]? {
    var matches: [Match] = []
    for (line, row) in lines.rows.enumerated() where row.kind != .separator && row.kind != .remark {
      if line.isMultiple(of: 512), Task.isCancelled { return nil }
      let text = (row.whole ?? row.text) as NSString
      var from = 0
      var place: Drawn?
      while from < text.length {
        let range = text.range(
          of: query, options: options, range: NSRange(location: from, length: text.length - from))
        guard range.location != NSNotFound, range.length > 0 else { break }
        from = range.upperBound
        guard isWord(range, in: text, word) else { continue }
        place = place ?? Drawn(row)
        matches.append(Match(line: line, range: place!.range(range)))
        if matches.count.isMultiple(of: 512), Task.isCancelled { return nil }
        if matches.count == mostMatches { return matches }
      }
    }
    return matches
  }

  nonisolated private static func isWord(
    _ range: NSRange, in text: NSString, _ method: UITextSearchOptions.WordMatchMethod
  ) -> Bool {
    func isPart(_ at: Int) -> Bool {
      guard at >= 0, at < text.length, let scalar = Unicode.Scalar(text.character(at: at)) else {
        return false
      }
      return CharacterSet.alphanumerics.contains(scalar) || scalar == "_"
    }
    switch method {
    case .contains: return true
    case .startsWith: return !isPart(range.location - 1)
    case .fullWord: return !isPart(range.location - 1) && !isPart(range.upperBound)
    @unknown default: return true
    }
  }

  /// From the line to what is drawn of it: four spaces for a tab, and not all of a long one.
  private struct Drawn {
    let length: Int
    var tabs: [Int] = []
    let isSame: Bool
    let isCut: Bool

    init(_ row: DiffRows.Row) {
      length = row.text.utf16.count
      isSame = row.whole == nil
      if let whole = row.whole {
        for (at, unit) in whole.utf16.enumerated() where unit == 9 { tabs.append(at) }
        isCut = row.text.hasSuffix("…") && whole.utf16.count + tabs.count * 3 > length
      } else {
        isCut = false
      }
    }

    func range(_ range: NSRange) -> NSRange {
      if isSame { return range }
      /// A line may hold thousands of tabs, and as many matches.
      func at(_ place: Int) -> Int {
        var (low, high) = (0, tabs.count)
        while low < high {
          let middle = (low + high) / 2
          if tabs[middle] < place { low = middle + 1 } else { high = middle }
        }
        return place + 3 * low
      }
      let (start, end) = (at(range.location), at(range.upperBound))
      let last = isCut ? length - 1 : length
      if end <= last { return NSRange(location: start, length: end - start) }
      // The "…" stands for it, with what of it is drawn.
      let from = min(start, last)
      return NSRange(location: from, length: length - from)
    }
  }
}

extension [DiffSearch.Match] {
  /// The first match at or after `line`.
  fileprivate func partitioningIndex(_ line: Int) -> Int {
    var (low, high) = (0, count)
    while low < high {
      let middle = (low + high) / 2
      if self[middle].line < line { low = middle + 1 } else { high = middle }
    }
    return low
  }
}
