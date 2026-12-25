import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

// Small pieces both pull request screens share. What they say comes from the core.

extension PullRequestsTone {
  /// For text.
  var color: Color {
    switch self {
    case .neutral, .progress: .ryco.foregroundMuted
    case .success: .ryco.success
    case .warning: .ryco.warning
    case .danger: .ryco.dangerForeground
    case .merged: .ryco.merged
    }
  }

  /// For a picture, which is quieter than text without a tone and says when something runs.
  var symbolColor: Color {
    switch self {
    case .neutral: .ryco.iconMuted
    case .progress: .ryco.accent
    case .success, .warning, .danger, .merged: color
    }
  }
}

struct PullRequestSymbol: View {
  let glyph: PullRequestsGlyph
  var size: CGFloat = 20
  /// A small warning on the corner: it conflicts with its base.
  var conflict = false

  var body: some View {
    RycoSymbol(glyph.symbol, size: size)
      .foregroundStyle(glyph.tone.symbolColor)
      .overlay(alignment: .bottomTrailing) {
        if conflict {
          RycoSymbol("exclamationmark.triangle.fill", size: 11)
            .foregroundStyle(.ryco.dangerForeground)
            .background(.ryco.screen, in: .circle)
            .offset(x: 4, y: 4)
        }
      }
      .accessibilityElement()
      .accessibilityLabel(glyph.label)
  }
}

/// The checks as one ring: passed, failed and running ones as arcs in that order from the top.
struct PullRequestCheckRing: View {
  let counts: PullRequestsCheckCounts?
  var size: CGFloat = 18
  var lineWidth: CGFloat?

  var body: some View {
    let width = lineWidth ?? max(2, size / 8)
    ZStack {
      Circle().stroke(.ryco.border, lineWidth: width)
      if let counts, counts.total > 0 {
        let total = CGFloat(counts.total)
        let passed = CGFloat(counts.passed) / total
        let failed = CGFloat(counts.failed) / total
        arc(from: 0, length: passed, .ryco.success, width)
        arc(from: passed, length: failed, .ryco.dangerForeground, width)
        arc(from: passed + failed, length: CGFloat(counts.running) / total, .ryco.warning, width)
      }
    }
    .padding(width / 2)
    .frame(width: size, height: size)
    .accessibilityElement()
    .accessibilityLabel(counts?.description ?? "")
    .accessibilityHidden(counts == nil)
  }

  private func arc(from start: CGFloat, length: CGFloat, _ color: Color, _ width: CGFloat)
    -> some View
  {
    Circle().trim(from: start, to: min(1, start + length))
      .stroke(length > 0 ? color : .clear, lineWidth: width)
      .rotationEffect(.degrees(-90))
  }
}

struct PullRequestLabelChip: View {
  let label: PullRequestsLabel

  var body: some View {
    let color = label.color.flatMap { Color(css: $0) }
    HStack(spacing: .ryco.x1) {
      if let color { Circle().fill(color).frame(width: 6, height: 6) }
      Text(label.name)
        .rycoFont(.caption, .medium)
        .foregroundStyle(.ryco.foregroundSecondary)
        .lineLimit(1)
    }
    .padding(.horizontal, .ryco.x1_5)
    .padding(.vertical, .ryco.x0_5)
    .background(color?.opacity(0.15) ?? .ryco.subtle, in: .ryco(.badge))
  }
}

struct PullRequestDiffStats: View {
  let diff: PullRequestsDiffStats
  var style = RycoTextStyle.caption

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      Text("+\(diff.additions)").foregroundStyle(.ryco.success)
      Text("−\(diff.deletions)").foregroundStyle(.ryco.dangerForeground)
    }
    .rycoMono(style)
    .lineLimit(1)
    .fixedSize()
    .accessibilityElement()
    .accessibilityLabel("\(diff.additions) additions, \(diff.deletions) deletions")
  }
}

/// Why something is not current, with the button that acts on it.
struct PullRequestNoticeRow: View {
  let text: String
  var symbol: String?
  var action: String?
  var run: () -> Void = {}

  var body: some View {
    HStack(spacing: .ryco.x2) {
      if let symbol { RycoSymbol(symbol, size: 14).foregroundStyle(.ryco.iconMuted) }
      Text(text)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let action {
        Button(action: run) {
          Text(action)
            .rycoFont(.label, .bold)
            .foregroundStyle(.ryco.foreground)
            .padding(.horizontal, .ryco.x2)
            .frame(minHeight: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("pullrequests.notice.action")
      }
    }
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, action == nil ? .ryco.x2_5 : 0)
    .background(.ryco.subtle, in: .ryco(.control))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("pullrequests.notice")
  }
}

/// Markdown from the host. Anyone who can comment there wrote it, so only the web opens.
struct PullRequestText: View {
  let text: String

  @Environment(\.openURL) private var openURL

  init(_ text: String) { self.text = text }

  var body: some View {
    let openURL = openURL
    MarkdownView(text, preservesLineBreaks: true)
      .markdownLinkAction { link in
        if case .url(let url) = link { openURL.web(url) }
      }
  }
}

extension OpenURLAction {
  /// Opens an address from the host, if it is one of the web.
  @MainActor func web(_ url: URL) {
    if ["http", "https"].contains(url.scheme?.lowercased()) { callAsFunction(url) }
  }

  @MainActor func web(_ address: String) {
    if let url = URL(string: address) { web(url) }
  }
}

/// Copies and says so with a tap of the phone.
@MainActor func copyPullRequestText(_ text: String, said: String = "Copied") {
  UIPasteboard.general.string = text
  UINotificationFeedbackGenerator().notificationOccurred(.success)
  AccessibilityNotification.Announcement(said).post()
}
