import RycoRuntime

/// One file's lines, whichever screen of the core they came from.
struct DiffContent: Equatable, Sendable {
  var revision: String
  var language: String
  /// One character per line, for `DiffRows.Kind`.
  var kinds: String
  var text: String
  var sections: [DiffSection]
}

struct DiffSection: Equatable, Sendable {
  var line: Int
  var oldLine: Int
  var newLine: Int
  var heading: String
  var label: String
  /// Names what hides here; nil when nothing opens.
  var gap: String?
}

struct DiffLabels: Equatable {
  var previous = ""
  var next = ""
  var wrap = ""
  var share = ""
  var shareFailed = ""
  var copyPath = ""
  var copyLine = ""
  var copyBlock = ""
  var more = ""
  var expandHint = ""
}

extension DiffContent {
  init(_ diff: ReviewDiff) {
    self.init(
      revision: diff.revision, language: diff.language, kinds: diff.kinds, text: diff.text,
      sections: diff.sections.map {
        DiffSection(
          line: $0.line, oldLine: $0.oldLine, newLine: $0.newLine, heading: $0.heading,
          label: $0.label, gap: $0.gap)
      })
  }

  init(_ diff: PullRequestsDiff) {
    self.init(
      revision: diff.revision, language: diff.language, kinds: diff.kinds, text: diff.text,
      sections: diff.sections.map {
        DiffSection(
          line: $0.line, oldLine: $0.oldLine, newLine: $0.newLine, heading: $0.heading,
          label: $0.label, gap: $0.gap)
      })
  }
}

extension DiffLabels {
  init(_ labels: ReviewFileLabels) {
    self.init(
      previous: labels.previous, next: labels.next, wrap: labels.wrap, share: labels.share,
      shareFailed: labels.shareFailed, copyPath: labels.copyPath, copyLine: labels.copyLine,
      copyBlock: labels.copyBlock, more: labels.more, expandHint: labels.expandHint)
  }

  init(_ labels: PullRequestsFileLabels) {
    self.init(
      previous: labels.previous, next: labels.next, wrap: labels.wrap, share: labels.share,
      shareFailed: labels.shareFailed, copyPath: labels.copyPath, copyLine: labels.copyLine,
      copyBlock: labels.copyBlock, more: labels.more, expandHint: labels.expandHint)
  }
}

/// A line of one side of the diff: `left` is the file before the change.
struct DiffAnchor: Hashable, Sendable {
  enum Side: Sendable { case left, right }
  var line: Int
  var side: Side
}
