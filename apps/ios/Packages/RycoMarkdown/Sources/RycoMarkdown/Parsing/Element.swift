import CoreGraphics

/// A piece of inline text that looks the same throughout.
struct Run: Equatable, Sendable {
  struct Traits: OptionSet, Sendable {
    let rawValue: UInt8
    static let bold = Traits(rawValue: 1)
    static let italic = Traits(rawValue: 2)
    static let strikethrough = Traits(rawValue: 4)
    static let code = Traits(rawValue: 8)
  }

  enum Icon: Hashable, Sendable {
    /// One of `Resources/FileIcons`.
    case file(String)
    case skill
  }

  var text: String
  var traits: Traits = []
  var link: MarkdownLink?
  /// Drawn before the text.
  var icon: Icon?
}

/// The line left of a quote.
struct QuoteBar: Hashable, Sendable {
  var x: CGFloat
  /// Whether it also spans the space above, because the quote began with an earlier element.
  var continues: Bool
}

/// Where an element sits in the document.
struct Placement: Hashable, Sendable {
  /// The space above it, unless it is the first of the document.
  var spacing: CGFloat = 0
  var leading: CGFloat = 0
  var bars: [QuoteBar] = []
}

struct Paragraph: Equatable, Sendable {
  enum Kind: Hashable, Sendable {
    case body
    case heading(level: Int)
    /// Beside an image.
    case caption
  }

  struct Marker: Hashable, Sendable {
    var text: String
    /// The width of the column the marker sits in.
    var column: CGFloat
    /// Numbers end at the same place; bullets start there.
    var alignsRight: Bool
  }

  var kind: Kind
  var runs: [Run]
  /// The list marker before the first line; the text hangs beside it.
  var marker: Marker?
  /// In UTF-16 units, not counting marker and icons.
  var length: Int
}

struct Code: Equatable, Sendable {
  var language: String?
  /// Without the last line break.
  var text: String
}

struct Table: Equatable, Sendable {
  /// The first row is the header. Rows may be shorter than the header.
  var rows: [[[Run]]]
}

struct ImageElement: Equatable, Sendable {
  var link: MarkdownLink
  var alternative: String
}

/// A block of the document after nesting is resolved: lists and quotes become the indents, markers
/// and bars of the blocks they hold.
struct Element: Equatable, Sendable {
  enum Content: Equatable, Sendable {
    case paragraph(Paragraph)
    case code(Code)
    case table(Table)
    case image(ImageElement)
    case rule
  }

  var placement: Placement
  var content: Content

  var isText: Bool {
    if case .paragraph = content { true } else { false }
  }
}
