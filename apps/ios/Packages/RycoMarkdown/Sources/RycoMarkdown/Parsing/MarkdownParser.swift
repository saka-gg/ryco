import CoreGraphics
import Foundation
import cmark_gfm
import cmark_gfm_extensions

/// How markdown is read.
struct ParserOptions: Hashable, Sendable {
  /// Whether a line break in a paragraph breaks the line, as people and agents mean it in chat;
  /// markdown itself reads it as a space.
  var preservesLineBreaks = false
  var skills: [MarkdownSkill] = []
  /// Scales list columns with the text.
  var scale: CGFloat = 1
}

/// Turns markdown into the flat list of elements the layout draws.
struct MarkdownParser {
  /// What the space above the next top-level block depends on.
  enum BlockKind: Sendable { case none, heading, text, other }

  /// Never changed after registration, so every thread may read them.
  nonisolated(unsafe) private static let extensions = {
    cmark_gfm_core_extensions_ensure_registered()
    return ["table", "strikethrough", "autolink", "tasklist"].map { (name: String) in
      cmark_find_syntax_extension(name)
    }
  }()

  /// - Parameter previous: the kind of the block before `bytes`; becomes that of its last block.
  static func parse(
    _ bytes: UnsafeBufferPointer<UInt8>, options: ParserOptions, after previous: inout BlockKind
  ) -> [Element] {
    guard let base = bytes.baseAddress, !bytes.isEmpty else { return [] }
    let parser = cmark_parser_new(CMARK_OPT_DEFAULT | CMARK_OPT_VALIDATE_UTF8)!
    defer { cmark_parser_free(parser) }
    for item in extensions { cmark_parser_attach_syntax_extension(parser, item) }
    base.withMemoryRebound(to: CChar.self, capacity: bytes.count) {
      cmark_parser_feed(parser, $0, bytes.count)
    }
    guard let document = cmark_parser_finish(parser) else { return [] }
    defer { cmark_node_free(document) }

    var flattener = Flattener(options: options)
    for node in document.children {
      let kind = Flattener.kind(node)
      flattener.spacing =
        switch (previous, kind) {
        case (.none, _): 0
        case (_, .heading): 20
        case (.heading, _): 10
        case (.text, .text): 12
        default: 14
        }
      let count = flattener.elements.count
      flattener.block(node, Flattener.Context())
      // A block that shows nothing, such as a comment, takes no space.
      if flattener.elements.count > count { previous = kind }
    }
    return flattener.elements
  }
}

private typealias Node = UnsafeMutablePointer<cmark_node>

extension UnsafeMutablePointer<cmark_node> {
  fileprivate var children: some Sequence<Node> {
    sequence(first: cmark_node_first_child(self)) { cmark_node_next($0) }.lazy
      .prefix { $0 != nil }.map { $0! }
  }

  fileprivate var type: cmark_node_type { cmark_node_get_type(self) }

  fileprivate var literal: String {
    cmark_node_get_literal(self).map { String(cString: $0) } ?? ""
  }

  /// All the text inside, found without recursion.
  fileprivate var plainText: String {
    let iterator = cmark_iter_new(self)
    defer { cmark_iter_free(iterator) }
    var text = ""
    while case let event = cmark_iter_next(iterator), event != CMARK_EVENT_DONE {
      guard event == CMARK_EVENT_ENTER, let node = cmark_iter_get_node(iterator) else { continue }
      switch node.type {
      case CMARK_NODE_TEXT, CMARK_NODE_CODE, CMARK_NODE_CODE_BLOCK: text += node.literal
      case CMARK_NODE_SOFTBREAK, CMARK_NODE_LINEBREAK: text += " "
      default: break
      }
    }
    return text
  }

  fileprivate var isTable: Bool { String(cString: cmark_node_get_type_string(self)) == "table" }

  fileprivate var isTask: Bool { String(cString: cmark_node_get_type_string(self)) == "tasklist" }

  fileprivate var isStrikethrough: Bool {
    String(cString: cmark_node_get_type_string(self)) == "strikethrough"
  }
}

/// Resolves nesting: walks the tree and emits elements that know their own indent and bars.
private struct Flattener {
  /// One quote's bar, shared by everything inside the quote.
  final class Bar {
    let x: CGFloat
    var isDrawn = false
    init(x: CGFloat) { self.x = x }
  }

  struct Context {
    var leading: CGFloat = 0
    var bars: [Bar] = []
    var listDepth = 0
    /// How many lists and quotes this is in.
    var depth = 0
  }

  /// Text nested deeper is shown at this depth. No one writes that, but a thousand ">" must not
  /// overflow a worker's stack.
  static let deepest = 24

  let options: ParserOptions
  var elements: [Element] = []
  /// The space above the next element.
  var spacing: CGFloat = 0
  /// A list marker waiting for the first element of its item.
  var marker: Paragraph.Marker?

  static func kind(_ node: Node) -> MarkdownParser.BlockKind {
    switch node.type {
    case CMARK_NODE_HEADING: .heading
    case CMARK_NODE_PARAGRAPH, CMARK_NODE_LIST, CMARK_NODE_BLOCK_QUOTE, CMARK_NODE_HTML_BLOCK:
      .text
    default: .other
    }
  }

  private mutating func emit(_ content: Element.Content, _ context: Context) {
    var context = context
    if marker != nil, case .paragraph = content {
    } else if marker != nil {
      // The marker of an item that begins with a code block stands on a line of its own.
      emitParagraph(.body, [], context)
      spacing = 7
    }
    let bars = context.bars.map { bar in
      defer { bar.isDrawn = true }
      return QuoteBar(x: bar.x, continues: bar.isDrawn)
    }
    if case .paragraph(let paragraph) = content, let marker = paragraph.marker {
      context.leading -= marker.column
    }
    elements.append(
      Element(
        placement: Placement(spacing: spacing, leading: context.leading, bars: bars),
        content: content))
    spacing = 0
  }

  private mutating func emitParagraph(
    _ kind: Paragraph.Kind, _ runs: [Run], _ context: Context
  ) {
    var runs = runs
    // A line break at either end would only add an empty line.
    while let last = runs.last, let end = last.text.last, end.isWhitespace {
      runs[runs.count - 1].text.removeLast()
      if runs[runs.count - 1].text.isEmpty { runs.removeLast() }
    }
    while let first = runs.first, let start = first.text.first, start.isWhitespace {
      runs[0].text.removeFirst()
      if runs[0].text.isEmpty { runs.removeFirst() }
    }
    guard !runs.isEmpty || marker != nil else { return }
    let paragraph = Paragraph(
      kind: kind, runs: runs, marker: marker,
      length: runs.reduce(0) { $0 + $1.text.utf16.count })
    marker = nil
    emit(.paragraph(paragraph), context)
  }

  mutating func block(_ node: Node, _ context: Context) {
    if context.depth > Self.deepest {
      emitParagraph(.body, [Run(text: node.plainText)], context)
      return
    }
    switch node.type {
    case CMARK_NODE_PARAGRAPH:
      paragraph(node, context)
    case CMARK_NODE_HEADING:
      emitParagraph(
        .heading(level: Int(cmark_node_get_heading_level(node))), inline(node), context)
    case CMARK_NODE_LIST:
      list(node, context)
    case CMARK_NODE_BLOCK_QUOTE:
      let first = spacing
      var context = context
      context.bars.append(Bar(x: context.leading))
      context.leading += 13
      context.depth += 1
      blocks(node, context, first: first) { _ in 6 }
    case CMARK_NODE_CODE_BLOCK:
      var text = node.literal
      if text.hasSuffix("\n") { text.removeLast() }
      let info = String(cString: cmark_node_get_fence_info(node))
      let language = info.split(whereSeparator: \.isWhitespace).first.map(String.init)
      emit(.code(Code(language: language, text: text)), context)
    case CMARK_NODE_THEMATIC_BREAK:
      emit(.rule, context)
    case CMARK_NODE_HTML_BLOCK:
      emitParagraph(.body, [Run(text: Self.withoutTags(node.literal))], context)
    default:
      if node.isTable {
        let rows = node.children.map { row in row.children.map { inline($0) } }
        emit(.table(Table(rows: rows)), context)
      } else {
        blocks(node, context, first: spacing) { _ in 6 }
      }
    }
  }

  private mutating func blocks(
    _ parent: Node, _ context: Context, first: CGFloat, between: (Node) -> CGFloat
  ) {
    var isFirst = true
    for child in parent.children {
      spacing = isFirst ? first : between(child)
      // Code and tables need air on both sides inside a list or a quote.
      if !isFirst, let last = elements.last, !last.isText || Self.kind(child) == .other {
        spacing = 7
      }
      let count = elements.count
      block(child, context)
      if elements.count > count { isFirst = false }
    }
  }

  private mutating func list(_ node: Node, _ context: Context) {
    let depth = context.listDepth
    let isOrdered = cmark_node_get_list_type(node) == CMARK_ORDERED_LIST
    let start = isOrdered ? Int(cmark_node_get_list_start(node)) : 0
    let count = node.children.reduce(0) { count, _ in count + 1 }
    let digits = String(start + max(0, count - 1)).count
    var isFirst = true
    for (index, item) in node.children.enumerated() {
      var marker: Paragraph.Marker
      if item.isTask {
        let isDone = cmark_gfm_extensions_get_tasklist_item_checked(item)
        marker = Paragraph.Marker(text: isDone ? "☑︎" : "☐︎", column: 28, alignsRight: false)
      } else if isOrdered {
        marker = Paragraph.Marker(
          text: "\(start + index).", column: 18 + CGFloat(digits) * 8, alignsRight: true)
      } else {
        marker = Paragraph.Marker(text: ["•", "◦", "▪︎"][depth % 3], column: 24, alignsRight: false)
      }
      marker.column = (marker.column * options.scale).rounded()
      var inner = context
      inner.leading += marker.column
      inner.listDepth += 1
      inner.depth += 1
      let above = isFirst ? spacing : depth == 0 ? 4 : 2
      self.marker = marker
      spacing = above
      if cmark_node_first_child(item) == nil {
        emitParagraph(.body, [], inner)
      } else {
        blocks(item, inner, first: above) { $0.type == CMARK_NODE_LIST ? 2 : 6 }
        // Everything in the item was invisible.
        if self.marker != nil { emitParagraph(.body, [], inner) }
      }
      isFirst = false
    }
  }

  /// A paragraph with images shows each on its own, between the text around them.
  private mutating func paragraph(_ node: Node, _ context: Context) {
    var inline = InlineBuilder(options: options)
    var isFirst = true
    for child in node.children {
      if child.type == CMARK_NODE_IMAGE,
        let link = MarkdownLink(destination: String(cString: cmark_node_get_url(child)))
      {
        let count = elements.count
        emitParagraph(.body, inline.finish(), context)
        if elements.count > count { isFirst = false }
        if !isFirst { spacing = 8 }
        var text = InlineBuilder(options: options)
        text.append(childrenOf: child, traits: [], link: nil)
        let alternative = text.finish().map(\.text).joined()
        emit(.image(ImageElement(link: link, alternative: alternative)), context)
        if !alternative.isEmpty {
          spacing = 6
          emitParagraph(.caption, [Run(text: alternative)], context)
        }
        isFirst = false
        spacing = 8
        inline = InlineBuilder(options: options)
      } else {
        inline.append(child, traits: [], link: nil)
      }
    }
    emitParagraph(.body, inline.finish(), context)
  }

  private func inline(_ node: Node) -> [Run] {
    var builder = InlineBuilder(options: options)
    builder.append(childrenOf: node, traits: [], link: nil)
    return builder.finish()
  }

  /// The text of an HTML block. Ryco shows no HTML.
  static func withoutTags(_ html: String) -> String {
    var text = ""
    var rest = html[...]
    while let start = rest.firstIndex(of: "<"), let end = rest[start...].firstIndex(of: ">") {
      text += rest[..<start]
      if isLineBreak(rest[start...end]) { text += "\u{2028}" }
      rest = rest[rest.index(after: end)...]
    }
    return InlineBuilder.unescaped(text + rest).replacing("\n", with: "\u{2028}")
  }

  static func isLineBreak(_ tag: Substring) -> Bool {
    let name = tag.dropFirst().lowercased().prefix { $0.isLetter }
    return name == "br"
  }
}

/// Collects the runs of one paragraph, heading or table cell.
private struct InlineBuilder {
  let options: ParserOptions
  private var runs: [Run] = []
  private var depth = 0

  init(options: ParserOptions) { self.options = options }

  mutating func append(childrenOf node: Node, traits: Run.Traits, link: MarkdownLink?) {
    if depth > Flattener.deepest {
      append(node.plainText, traits, link)
      return
    }
    depth += 1
    defer { depth -= 1 }
    for child in node.children { append(child, traits: traits, link: link) }
  }

  mutating func append(_ node: Node, traits: Run.Traits, link: MarkdownLink?) {
    switch node.type {
    case CMARK_NODE_TEXT:
      append(node.literal, traits, link)
    case CMARK_NODE_SOFTBREAK:
      append(options.preservesLineBreaks ? "\u{2028}" : " ", traits, link)
    case CMARK_NODE_LINEBREAK:
      append("\u{2028}", traits, link)
    case CMARK_NODE_CODE:
      append(node.literal, traits.union(.code), link)
    case CMARK_NODE_HTML_INLINE:
      if Flattener.isLineBreak(node.literal[...]) { append("\u{2028}", traits, link) }
    case CMARK_NODE_EMPH:
      append(childrenOf: node, traits: traits.union(.italic), link: link)
    case CMARK_NODE_STRONG:
      append(childrenOf: node, traits: traits.union(.bold), link: link)
    case CMARK_NODE_LINK:
      let destination = String(cString: cmark_node_get_url(node))
      let target = MarkdownLink(destination: destination)
      if case .file(let path, let line, let column) = target {
        runs.append(
          Run(
            text: MarkdownLink.label(path: path, line: line, column: column),
            traits: traits.subtracting(.code).union(.bold), link: target,
            icon: .file(FileIcon.name(for: MarkdownLink.fileName(path)))))
      } else {
        append(childrenOf: node, traits: traits, link: target)
      }
    default:
      let isStruck = node.isStrikethrough
      append(childrenOf: node, traits: isStruck ? traits.union(.strikethrough) : traits, link: link)
    }
  }

  private mutating func append(_ text: String, _ traits: Run.Traits, _ link: MarkdownLink?) {
    if text.isEmpty { return }
    if let last = runs.last, last.traits == traits, last.link == link, last.icon == nil {
      runs[runs.count - 1].text += text
    } else {
      runs.append(Run(text: text, traits: traits, link: link))
    }
  }

  func finish() -> [Run] {
    if options.skills.isEmpty { return runs }
    return runs.flatMap { run in
      run.link == nil && !run.traits.contains(.code) && run.text.contains("$")
        ? decoratingSkills(run) : [run]
    }
  }

  /// Turns "$name" of a known skill into its label.
  private func decoratingSkills(_ run: Run) -> [Run] {
    var result: [Run] = []
    var plain = ""
    // Words stay whole because a skill's name must have white space on both sides.
    var rest = run.text[...]
    while !rest.isEmpty {
      let word = rest.prefix { !$0.isWhitespace }
      if word.first == "$", let skill = options.skills.first(where: { $0.name == word.dropFirst() })
      {
        if !plain.isEmpty { result.append(run.replacingText(plain)) }
        plain = ""
        var decorated = run.replacingText(skill.label)
        decorated.icon = .skill
        decorated.traits.insert(.bold)
        result.append(decorated)
      } else {
        plain += word
      }
      let space = rest[word.endIndex...].prefix { $0.isWhitespace }
      plain += space
      rest = rest[space.endIndex...]
    }
    if !plain.isEmpty { result.append(run.replacingText(plain)) }
    return result
  }

  /// `text` with its character references resolved, by letting cmark, which knows them all, read
  /// each as markdown.
  static func unescaped(_ text: String) -> String {
    var result = ""
    var rest = text[...]
    while let ampersand = rest.firstIndex(of: "&") {
      result += rest[..<ampersand]
      rest = rest[ampersand...]
      let name = rest.dropFirst().prefix(32).prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "#") }
      let end = name.endIndex
      guard !name.isEmpty, end < rest.endIndex, rest[end] == ";" else {
        result += "&"
        rest = rest.dropFirst()
        continue
      }
      let entity = String(rest[...end])
      let parsed = entity.withCString { source -> String? in
        guard let document = cmark_parse_document(source, strlen(source), CMARK_OPT_DEFAULT) else {
          return nil
        }
        defer { cmark_node_free(document) }
        guard let paragraph = cmark_node_first_child(document) else { return nil }
        return paragraph.children.map(\.literal).joined()
      }
      result += parsed ?? entity
      rest = rest[rest.index(after: end)...]
    }
    return result + rest
  }
}

extension Run {
  fileprivate func replacingText(_ text: String) -> Run {
    var run = self
    run.text = text
    return run
  }
}
