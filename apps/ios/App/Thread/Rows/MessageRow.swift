import RycoDesign
import RycoRuntime
import SwiftUI

/// What the reader or the agent wrote: the reader's in a bubble on the right, a reply across the
/// screen without one.
struct MessageRow: View {
  static let inset = CGFloat.ryco.x4
  static let replyInset = CGFloat.ryco.x1

  let row: ThreadRow
  let message: ThreadMessage

  @Environment(ThreadFeedModel.self) private var feed

  private var isUser: Bool { row.kind == .user }

  var body: some View {
    VStack(alignment: isUser ? .trailing : .leading, spacing: 0) {
      if let fold = message.fold, !feed.isOpen(row.id), feed.found?.row != row.id {
        BubbleWidth { foldedMessage(fold) }
      } else {
        if let fold = message.fold { closeFold(fold) }
        if let startedBy = message.startedBy {
          Text(startedBy).rycoFont(.caption, .medium).foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x1)
            .accessibilityIdentifier("thread.started-by")
        }
        if isUser {
          BubbleWidth { bubble }
          BubbleWidth { UserFooter(row: row, message: message) }
        } else {
          content
            .padding(Self.replyInset)
            .frame(maxWidth: .infinity, alignment: .leading)
          if message.canCopy || message.canUndoFiles || message.changes != nil
            || message.forkMessageId != nil
          {
            ReplyFooter(message: message)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
    .padding(.horizontal, Self.inset)
    .padding(.vertical, .ryco.x2)
  }

  private var bubble: some View {
    content
      .foregroundStyle(.ryco.userBubbleForeground)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .background(.ryco.userBubble, in: .ryco(.bubble))
      .opacity(message.sending ? 0.6 : 1)
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 0) {
      if message.steered {
        Text("Steered").rycoCapsLabel(.caption).foregroundStyle(.ryco.foregroundMuted)
          .padding(.bottom, .ryco.x1)
      }
      if showsText { text }
      if let label = message.wholeTextLabel {
        WholeTextButton(label: label, messageId: message.messageId)
      }
      if !message.contexts.isEmpty {
        MessageContexts(contexts: message.contexts)
          .padding(.top, showsText ? .ryco.x2 : 0)
      }
      if !message.attachments.isEmpty {
        MessageAttachments(message: message)
          .padding(.top, .ryco.x2)
      }
    }
  }

  /// A delivered file comes with a blank text, which would be an empty line above it.
  private var showsText: Bool {
    !row.text.allSatisfy(\.isWhitespace)
      || (message.attachments.isEmpty && message.contexts.isEmpty)
  }

  @ViewBuilder private var text: some View {
    if isUser {
      FoundText(
        text: row.text, pattern: feed.findPattern, current: feed.occurrence(in: row.id),
        onShow: feed.showMatch
      )
      .rycoFont(.body)
      .textSelection(.enabled)
      .accessibilityIdentifier("thread.user")
    } else {
      ThreadText(row.text.isEmpty && row.streaming ? "…" : row.text, rowId: row.id)
        .accessibilityIdentifier("thread.\(row.kind.rawValue)")
    }
  }

  // MARK: A message from another chat's agent

  private func foldedMessage(_ fold: ThreadMessageFold) -> some View {
    Button {
      feed.toggle(row.id)
    } label: {
      HStack(spacing: .ryco.x2) {
        Text(fold.label).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
        if !fold.summary.isEmpty {
          Text(fold.summary).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
            .lineLimit(1)
        }
        RycoSymbol("chevron.down", size: 10).foregroundStyle(.ryco.foregroundTertiary)
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2)
      .background(.ryco.subtle, in: .ryco(.card))
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(fold.summary.isEmpty ? fold.label : "\(fold.label): \(fold.summary)")
    .accessibilityValue("Collapsed")
  }

  private func closeFold(_ fold: ThreadMessageFold) -> some View {
    Button {
      feed.toggle(row.id)
    } label: {
      HStack(spacing: .ryco.x1) {
        Text(fold.label).rycoFont(.caption, .medium).foregroundStyle(.ryco.foregroundMuted)
        RycoSymbol("chevron.up", size: 10).foregroundStyle(.ryco.foregroundTertiary)
      }
    }
    .buttonStyle(.rycoPress)
    .padding(.bottom, .ryco.x1)
    .accessibilityValue("Expanded")
  }
}

/// At most 88% of the row, and no wider than its content.
struct BubbleWidth: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first?.sizeThatFits(limited(proposal)) ?? .zero
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    // The size it asked for, which is already within the limit.
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }

  private func limited(_ proposal: ProposedViewSize) -> ProposedViewSize {
    ProposedViewSize(width: proposal.width.map { $0 * 0.88 }, height: proposal.height)
  }
}

private struct UserFooter: View {
  let row: ThreadRow
  let message: ThreadMessage

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .trailing, spacing: 0) {
      if let pickup = message.pickupLabel, !message.sending {
        Text(pickup).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          .multilineTextAlignment(.trailing)
          .padding(.top, .ryco.x1)
          .padding(.trailing, .ryco.x1)
          .accessibilityIdentifier("thread.steer.pickup")
      }
      line
    }
  }

  private var line: some View {
    HStack(spacing: .ryco.x1) {
      if message.sending {
        time("Sending…").accessibilityIdentifier("thread.sending")
      } else if let date = ThreadDate.parse(row.createdAt) {
        let label = date.formatted(date: .abbreviated, time: .shortened)
        time(label).accessibilityLabel("Sent \(label)")
      }
      if message.canCopy { MessageCopyButton(messageId: message.messageId) }
      if message.canEdit {
        EditButton { await actions.askRevert(.edit, messageId: message.messageId) }
      }
    }
    .padding(.top, .ryco.x1)
    .padding(.trailing, .ryco.x1)
  }

  private func time(_ text: String) -> some View {
    Text(text).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary).lineLimit(1)
  }
}

private struct EditButton: View {
  let ask: () async -> Void
  @State private var isAsking = false

  var body: some View {
    Button {
      isAsking = true
      Task {
        await ask()
        isAsking = false
      }
    } label: {
      RycoSymbol("arrow.uturn.backward", size: 12)
        .foregroundStyle(.ryco.foregroundTertiary)
        .frame(width: 28, height: 28)
        .contentShape(Circle().inset(by: -8))
    }
    .buttonStyle(.rycoPress)
    .disabled(isAsking)
    .accessibilityLabel("Edit from here")
  }
}

private struct ReplyFooter: View {
  let message: ThreadMessage
  @Environment(ThreadActions.self) private var actions
  @State private var isAsking = false

  var body: some View {
    // Side by side as far as they fit; the words go under the icons before they break.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x4) {
        icons
        labels
      }
      VStack(alignment: .leading, spacing: .ryco.x2) {
        HStack(spacing: .ryco.x4) { icons }
        HStack(spacing: .ryco.x4) { labels }
      }
      VStack(alignment: .leading, spacing: .ryco.x2) {
        HStack(spacing: .ryco.x4) { icons }
        labels
      }
    }
    .padding(.top, .ryco.x1)
  }

  /// The touch areas reach 8 pt beyond the icons and meet halfway.
  @ViewBuilder private var icons: some View {
    if message.canCopy {
      MessageCopyButton(messageId: message.messageId)
      ReplyReadButton(messageId: message.messageId)
    }
    if let messageId = message.forkMessageId {
      Button {
        actions.sheet = .fork(messageId: messageId)
      } label: {
        RycoSymbol("arrow.triangle.branch", size: 12)
          .foregroundStyle(.ryco.foregroundTertiary)
          .frame(width: 28, height: 28)
          .contentShape(Circle().inset(by: -8))
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(actions.words.forkFromHere)
      .accessibilityIdentifier("thread.fork")
    }
  }

  @ViewBuilder private var labels: some View {
    if let changes = message.changes {
      RouteLink(
        ThreadReviewRoute(
          environmentId: actions.environmentId, threadId: actions.threadId, scope: changes.scope)
      ) {
        HStack(spacing: .ryco.x1) {
          RycoSymbol("doc.text.magnifyingglass", size: 12)
          Text(changes.label).rycoFont(.caption, .medium)
        }
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x2)
        .frame(minHeight: 28)
        .contentShape(RycoTouchShape(.rect))
      }
      .buttonStyle(.rycoPress)
      .accessibilityIdentifier("thread.changes")
    }
    if message.canUndoFiles {
      Button {
        isAsking = true
        Task {
          await actions.askRevert(.undoFiles, messageId: message.messageId)
          isAsking = false
        }
      } label: {
        HStack(spacing: .ryco.x1) {
          RycoSymbol("arrow.uturn.backward", size: 12)
          Text("Undo file changes").rycoFont(.caption, .medium)
        }
        .foregroundStyle(.ryco.foregroundTertiary)
        .padding(.horizontal, .ryco.x2)
        .frame(height: 28)
        .contentShape(RycoTouchShape(.rect))
      }
      .buttonStyle(.rycoPress)
      .disabled(isAsking)
    }
  }
}

/// Copies the message as it was written, whole, wherever the row shows less of it.
private struct MessageCopyButton: View {
  let messageId: String
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    RycoCopyButton("Copy message", appearance: appearance) {
      try await actions.text(of: messageId)
    }
    .accessibilityIdentifier("thread.copy")
  }

  private var appearance: RycoCopyButton.Appearance {
    var appearance = RycoCopyButton.Appearance()
    appearance.tint = .ryco.foregroundTertiary
    appearance.iconSize = 12
    appearance.size = 28
    return appearance
  }
}

/// A very long message shows its start until the reader asks for all of it.
private struct WholeTextButton: View {
  let label: String
  let messageId: String

  @Environment(ThreadActions.self) private var actions
  @State private var isLoading = false
  @State private var error: String?

  var body: some View {
    Button {
      isLoading = true
      Task {
        error = await actions.showWholeMessage(messageId)
        isLoading = false
      }
    } label: {
      Group {
        if isLoading {
          Text("Loading…").rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
        } else if let error {
          Text("\(error) Tap to retry.").rycoFont(.caption)
            .foregroundStyle(.ryco.dangerForeground)
        } else {
          Text(label).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(minHeight: 28)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .disabled(isLoading)
    .padding(.top, .ryco.x2)
  }
}

/// Page elements, file lines and terminal output sent along with a message.
private struct MessageContexts: View {
  let contexts: [ThreadMessageContext]

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1_5) {
      ForEach(contexts, id: \.id) { context in
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          HStack(spacing: .ryco.x1) {
            RycoSymbol(icon(context.kind), size: 11).foregroundStyle(.ryco.iconSubtle)
            Text(context.label).rycoFont(size: 11, .medium).lineLimit(1)
          }
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x2)
          .padding(.vertical, .ryco.x1)
          .background(.ryco.subtle, in: .capsule)
          if let comment = context.comment {
            Text(comment).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(3)
              .padding(.leading, .ryco.x1)
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(context.comment.map { "\(context.title): \($0)" } ?? context.title)
      }
    }
  }

  private func icon(_ kind: ThreadMessageContextKind) -> String {
    switch kind {
    case .browser: "globe"
    case .file: "doc.text"
    case .terminal: "terminal"
    }
  }
}
