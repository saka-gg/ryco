import Foundation

/// A part of the document with a view of its own.
@MainActor
final class Segment: Identifiable {
  enum Content {
    case text(TextBlock)
    case code(CodeBlock)
    case table(TableBlock)
    case image(ImageElement)
    case rule
  }

  nonisolated let id: Int
  private(set) var placement: Placement
  private(set) var content: Content

  nonisolated init(id: Int, placement: Placement, content: Content) {
    self.id = id
    self.placement = placement
    self.content = content
  }

  func apply(_ change: Composition.Change) {
    if let placement = change.placement { self.placement = placement }
    switch (change.content, content) {
    case (.text(let edit), .text(let block)): block.apply(edit)
    case (.code(let edit), .code(let block)): block.apply(edit)
    case (.replacement(let new), _): content = new
    default: break
    }
  }

  func height(width: CGFloat) -> CGFloat {
    switch content {
    case .text(let block): block.size.height
    case .code(let block): block.height
    case .table(let block): block.size.height
    case .image: ((width - placement.leading) * 9 / 16).rounded()
    case .rule: 1
    }
  }
}

/// What a new version of the text changes on screen.
struct Composition: Sendable {
  struct Change: Sendable {
    enum Content: Sendable {
      case none
      case text(TextEdit)
      case code(CodeChange)
      case replacement(Segment.Content)
    }

    var segment: Segment
    var placement: Placement?
    var content = Content.none
  }

  var segments: [Segment]
  var changes: [Change]
  /// Whether code is left to color.
  var needsColor: Bool
}

extension Segment.Content: Sendable {}

/// Everything about a document that is worked out off the main thread: the parsed text and what
/// each segment shows. One thread uses it at a time.
///
/// `@unchecked Sendable`: `MarkdownDocument` hands it to a worker and gets it back.
final class Composer: @unchecked Sendable {
  struct Input: Equatable, Sendable {
    var text: String
    var preservesLineBreaks: Bool
    var skills: [MarkdownSkill]
    var width: CGFloat
    var sheet: StyleSheet

    static func == (left: Input, right: Input) -> Bool {
      left.width == right.width && left.sheet === right.sheet
        && left.preservesLineBreaks == right.preservesLineBreaks && left.skills == right.skills
        && left.text == right.text
    }
  }

  private struct Entry {
    var elements: ArraySlice<Element>
    var segment: Segment
    var text: NSAttributedString?
    var code: CodeComposer?
    var table: TableBlock?

    var isText: Bool { text != nil }
  }

  /// A text segment ends with the paragraph that reaches this length. One text view holds what
  /// can be selected together, but a taller one costs more whenever it appears.
  private static let textLimit = 2000
  /// How long coloring may hold up what is ready to be shown.
  private static let colorBudget = Duration.milliseconds(2)

  private var parser = IncrementalParser()
  private var entries: [Entry] = []
  private var width: CGFloat = 0
  private var sheet: StyleSheet?
  private var nextID = 0

  /// - Parameter colors: false shows new code plain, for a caller that cannot wait.
  func update(_ input: Input, colors: Bool) -> Composition {
    let sheet = input.sheet
    let options = ParserOptions(
      preservesLineBreaks: input.preservesLineBreaks, skills: input.skills, scale: sheet.scale)
    var unchanged = parser.update(input.text, options: options)
    if input.width != width || sheet !== self.sheet {
      width = input.width
      self.sheet = sheet
      entries = []
      unchanged = 0
    }
    let deadline = colors ? ContinuousClock.now + Self.colorBudget : nil
    let old = entries
    let groups = Self.groups(parser.elements)
    var changes: [Composition.Change] = []
    entries.removeAll(keepingCapacity: true)
    var added: [Int] = []
    for (index, group) in groups.enumerated() {
      let elements = parser.elements[group]
      if index < old.count, old[index].elements.indices == group, old[index].isText || !colors
        || old[index].code == nil || old[index].code!.isColored, group.upperBound <= unchanged
      {
        entries.append(old[index])
      } else if index < old.count,
        let (entry, change) = Self.changed(old[index], to: elements, sheet, width, deadline)
      {
        entries.append(entry)
        if let change { changes.append(change) }
      } else {
        added.append(entries.count)
        entries.append(Entry(elements: elements, segment: Segment(
          id: nextID, placement: Placement(), content: .rule)))
        nextID += 1
      }
    }
    make(added, sheet, deadline)
    return Composition(
      segments: entries.map(\.segment), changes: changes,
      needsColor: entries.contains { $0.code.map { !$0.isColored } ?? false })
  }

  /// Which elements share a segment: consecutive paragraphs do, anything else stands alone.
  /// Decided from the start, so appended text never regroups what came before.
  private static func groups(_ elements: [Element]) -> [Range<Int>] {
    var groups: [Range<Int>] = []
    var length = Int.max
    for (index, element) in elements.enumerated() {
      if case .paragraph(let paragraph) = element.content {
        if length < textLimit {
          groups[groups.count - 1] = groups.last!.lowerBound..<index + 1
          length += paragraph.length
        } else {
          groups.append(index..<index + 1)
          length = paragraph.length
        }
      } else {
        groups.append(index..<index + 1)
        length = .max
      }
    }
    return groups
  }

  private static func changed(
    _ entry: Entry, to elements: ArraySlice<Element>, _ sheet: StyleSheet,
    _ width: CGFloat, _ deadline: ContinuousClock.Instant?
  ) -> (Entry, Composition.Change?)? {
    guard entry.elements.startIndex == elements.startIndex, let first = elements.first,
      let oldFirst = entry.elements.first
    else { return nil }
    var entry = entry
    entry.elements = elements
    var change = Composition.Change(segment: entry.segment)
    if first.placement != oldFirst.placement { change.placement = placement(elements) }
    switch first.content {
    case .paragraph:
      guard let old = entry.text else { return nil }
      let text = TextBuilder.text(elements, sheet)
      entry.text = text
      if let edit = TextEdit(from: old, to: text) { change.content = .text(edit) }
    case .code(let code):
      guard let composer = entry.code else { return nil }
      if let edit = composer.update(code, sheet, until: deadline) { change.content = .code(edit) }
    case .table(let table):
      guard let old = entry.table else { return nil }
      if first != oldFirst {
        let block = TableBlock(
          table, sheet, available: width - placement(elements).leading, previous: old)
        entry.table = block
        change.content = .replacement(.table(block))
      }
    case .image, .rule:
      guard first == oldFirst else { return nil }
    }
    if case .none = change.content, change.placement == nil { return (entry, nil) }
    return (entry, change)
  }

  /// Paragraphs carry their own indent; anything else is placed by its view.
  private static func placement(_ elements: ArraySlice<Element>) -> Placement {
    elements.first?.placement ?? Placement()
  }

  /// Lays out new segments, on several cores when there are several.
  private func make(_ added: [Int], _ sheet: StyleSheet, _ deadline: ContinuousClock.Instant?) {
    guard !added.isEmpty else { return }
    nonisolated(unsafe) let entries = entries
    let width = width
    func entry(_ index: Int) -> Entry {
      var entry = entries[index]
      let elements = entry.elements
      let first = elements.first!
      let id = entry.segment.id
      let content: Segment.Content
      switch first.content {
      case .paragraph:
        let text = TextBuilder.text(elements, sheet)
        entry.text = text
        content = .text(TextBlock(text, width: width))
      case .code(let code):
        // A code block starts over when the width changes, as everything does.
        let composer = CodeComposer(
          wrapWidth: sheet.wrapsCode
            ? max(
              40, width - Self.placement(elements).leading - 2 * CodeBlock.padding.width) : nil)
        let change = composer.update(code, sheet, until: deadline)
        entry.code = composer
        content = .code(CodeBlock(id: id, code: code, parts: change?.added ?? [], sheet: sheet))
      case .table(let table):
        let block = TableBlock(
          table, sheet, available: width - Self.placement(elements).leading)
        entry.table = block
        content = .table(block)
      case .image(let image): content = .image(image)
      case .rule: content = .rule
      }
      entry.segment = Segment(id: id, placement: Self.placement(elements), content: content)
      return entry
    }
    if added.count == 1 {
      self.entries[added[0]] = entry(added[0])
      return
    }
    nonisolated(unsafe) let results = UnsafeMutableBufferPointer<Entry?>.allocate(
      capacity: added.count)
    results.initialize(repeating: nil)
    defer {
      results.deinitialize()
      results.deallocate()
    }
    withoutActuallyEscaping(entry) { entry in
      nonisolated(unsafe) let entry = entry
      DispatchQueue.concurrentPerform(iterations: added.count) { results[$0] = entry(added[$0]) }
    }
    for (position, index) in added.enumerated() { self.entries[index] = results[position]! }
  }
}
