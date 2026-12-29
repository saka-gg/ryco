import Foundation

/// A text whose very long lines are cut into paragraphs. The system draws each paragraph as one
/// picture, and one of many screens, like a minified file's only line, stays empty.
public struct BrokenLines: Sendable {
  /// Lines up to this many UTF-16 units stay whole.
  static let longest = 3_000
  static let piece = 2_000
  private static let separator = "\u{2029}"

  public let text: String
  /// Where the cuts are in `text`, one unit each, in order.
  public let cuts: [Int]
  /// Where each line of the original begins in `text`, in UTF-16 units.
  public let lineStarts: [Int]

  public init(_ original: String) {
    let source = original as NSString
    var pieces: [String] = []
    var cuts: [Int] = []
    var lineStarts = [0]
    /// What of the source is in `pieces`.
    var taken = 0
    var start = 0
    while true {
      let rest = NSRange(location: start, length: source.length - start)
      let newline = source.range(of: "\n", options: .literal, range: rest).location
      let end = newline == NSNotFound ? source.length : newline
      if end - start > Self.longest {
        var next = start + Self.piece
        while next < end {
          let cut = Self.boundary(near: next, in: source)
          if cut > taken {
            pieces.append(source.substring(with: NSRange(location: taken, length: cut - taken)))
            cuts.append(cut + cuts.count)
            taken = cut
          }
          next += Self.piece
        }
      }
      guard newline != NSNotFound else { break }
      start = newline + 1
      lineStarts.append(start + cuts.count)
    }
    if cuts.isEmpty {
      text = original
    } else {
      pieces.append(source.substring(from: taken))
      text = pieces.joined(separator: Self.separator)
    }
    self.cuts = cuts
    self.lineStarts = lineStarts
  }

  /// Where the character at `index` begins. It looks a few units around only: a run of joined
  /// characters can be as long as the text.
  private static func boundary(near index: Int, in source: NSString) -> Int {
    let start = max(0, index - 32)
    let around = source.substring(
      with: NSRange(location: start, length: min(source.length, index + 32) - start))
    let found = start + (around as NSString).rangeOfComposedCharacterSequence(at: index - start).location
    return UTF16.isTrailSurrogate(source.character(at: found)) ? found - 1 : found
  }

  /// A part of `text` as it is in the original.
  public func original(in range: NSRange) -> String {
    let part = NSMutableString(string: (text as NSString).substring(with: range))
    for cut in cuts.reversed() where NSLocationInRange(cut, range) {
      part.deleteCharacters(in: NSRange(location: cut - range.location, length: 1))
    }
    return part as String
  }
}
