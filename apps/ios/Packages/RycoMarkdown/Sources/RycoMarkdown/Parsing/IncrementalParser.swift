import Foundation

/// Parses a growing text without parsing its finished part again.
struct IncrementalParser {
  private(set) var elements: [Element] = []

  /// The first elements, whose text is finished.
  private var settledCount = 0
  private var bytes: [UInt8] = []
  private var prefix = StablePrefix()
  private var options = ParserOptions()
  /// How much of the text the settled elements stand for, and the kind of its last block.
  private var settledEnd = 0
  private var settledKind = MarkdownParser.BlockKind.none

  /// Whether `text` continues what was parsed last.
  func isContinued(by text: String) -> Bool {
    var text = text
    return text.withUTF8 { new in
      new.count >= bytes.count
        && (bytes.isEmpty || memcmp(new.baseAddress!, bytes, bytes.count) == 0)
    }
  }

  /// - Returns: how many of the first elements are the same as before.
  mutating func update(_ text: String, options: ParserOptions) -> Int {
    let old = elements
    if options != self.options || !isContinued(by: text) { self = IncrementalParser() }
    self.options = options
    var unchanged = settledCount
    var text = text
    text.withUTF8 { new in
      bytes.append(contentsOf: new[bytes.count...])
      prefix.advance(in: new)
      if prefix.end < settledEnd {
        // A definition applies to text that was thought finished.
        elements = []
        settledCount = 0
        unchanged = 0
        settledEnd = 0
        settledKind = .none
      }
      elements.removeSubrange(settledCount...)
      if prefix.end > settledEnd {
        elements += MarkdownParser.parse(
          UnsafeBufferPointer(rebasing: new[settledEnd..<prefix.end]), options: options,
          after: &settledKind)
        settledEnd = prefix.end
      }
      settledCount = elements.count
      var kind = settledKind
      elements += MarkdownParser.parse(
        UnsafeBufferPointer(rebasing: new[settledEnd...]), options: options, after: &kind)
    }
    while unchanged < min(old.count, elements.count), old[unchanged] == elements[unchanged] {
      unchanged += 1
    }
    return unchanged
  }
}
