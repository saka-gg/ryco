import RycoDesign
import RycoRuntime
import SwiftUI

/// A page in the reply that brought it, on the chat's own background. Its frame has its height
/// before the page is read, so nothing below it moves.
struct PageInPlace: View {
  let attachment: ThreadAttachment
  let frames: [ThreadPageFrame]

  @Environment(RycoCore.self) private var core
  @Environment(ThreadActions.self) private var actions
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.openURL) private var openURL

  var body: some View {
    // The row keeps nothing: a cell of the list is another view each time it comes back.
    let model = actions.page(attachment)
    PageFrameLayout(frames: frames, size: model.size) {
      ZStack {
        if let content = model.content {
          PageView(
            html: content.html, isInPlace: true,
            theme: model.theme(isDark: colorScheme == .dark),
            outlet: model.outlet,
            onRequest: { model.said($0, tapped: true, open: openURL) },
            onReport: { model.said($0, tapped: false, open: openURL) },
            onCrash: model.giveUp
          )
          .accessibilityIdentifier("thread.page.in-place")
        } else {
          placeholder(model)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .overlay(alignment: .topTrailing) {
        if model.content != nil { fullSize }
      }
    }
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { model.width = $0 }
    .task(id: [model.attempts, actions.isOnline ? 1 : 0]) {
      guard attachment.autoLoad || model.attempts > 0, let page else { return }
      // A row that only flies past needs no page.
      try? await Task.sleep(for: .milliseconds(120))
      if Task.isCancelled { return }
      await model.read(page, with: core, in: actions, isDark: colorScheme == .dark)
    }
  }

  private var page: ThreadOpened? { ThreadOpened(attachment) }

  private var fullSize: some View {
    Button {
      actions.opened = page
    } label: {
      RycoSymbol("arrow.up.left.and.arrow.down.right", size: 12)
        .foregroundStyle(.ryco.icon)
        .frame(width: 30, height: 30)
        .rycoSurface(.ryco.card, border: .ryco.border, in: .circle)
        .contentShape(RycoTouchShape(.circle))
    }
    .buttonStyle(.rycoPress)
    .padding(.ryco.x1_5)
    .accessibilityLabel("\(attachment.name), \(actions.words.pageFullSize)")
    .accessibilityIdentifier("thread.page.open")
  }

  @ViewBuilder private func placeholder(_ model: PageModel) -> some View {
    let isAsking = !attachment.autoLoad && model.attempts == 0
    if isAsking || model.problem != nil {
      Button {
        model.attempts += 1
      } label: {
        VStack(spacing: .ryco.x1) {
          Text(isAsking ? attachment.name : actions.words.pageFailed)
            .rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
          Text(isAsking ? "\(actions.words.pageLoad) · \(attachment.detail)" : actions.words.pageRetry)
            .rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.center)
        .padding(.ryco.x3)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.ryco.subtle, in: .ryco(.card))
        .contentShape(.ryco(.card))
      }
      .buttonStyle(.rycoPress)
      .accessibilityIdentifier("thread.page.load")
    } else {
      ProgressView().tint(.ryco.spinner)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.ryco.subtle, in: .ryco(.card))
        .accessibilityLabel(actions.words.pageLoading)
    }
  }
}

/// As wide as the reply and as tall as the core has the page at that width.
private struct PageFrameLayout: Layout {
  let frames: [ThreadPageFrame]
  let size: (frame: ThreadPageSize, width: CGFloat)?

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.replacingUnspecifiedDimensions().width
    return CGSize(width: width, height: height(at: width))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }

  private func height(at width: CGFloat) -> CGFloat {
    // What the page said holds for the width it said it at.
    if let size, abs(size.width - width) < 1 { return size.frame.height }
    let points = Int(width.rounded())
    return (frames.first { $0.maxWidth >= points } ?? frames.last)?.height ?? 0
  }
}
