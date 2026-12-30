import RycoDesign
import RycoRuntime
import SwiftUI

extension View {
  /// Says how a project copy goes while no page shows it, and opens what a tap on that asks for.
  /// Once for the app.
  func projectCopies() -> some View { modifier(ProjectCopies()) }
}

private struct ProjectCopies: ViewModifier {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var notices: TopicStore<ProjectCopyNoticeTopic>?
  @State private var openings: TopicStore<ProjectCopyOpeningTopic>?
  /// The last one opened; the first reading is history.
  @State private var opened: Int?

  func body(content: Content) -> some View {
    let notice = notices?.state?.notice
    content
      .safeAreaInset(edge: .top, spacing: 0) {
        if let notice {
          ProjectCopyNoticeBar(notice: notice)
            .transition(reduceMotion ? .identity : .move(edge: .top).combined(with: .opacity))
        }
      }
      .animation(reduceMotion ? nil : .ryco(.enter), value: notice?.copyId)
      .onAppear {
        notices = notices ?? core.subscribe(to: ProjectCopyNoticeTopic())
        openings = openings ?? core.subscribe(to: ProjectCopyOpeningTopic())
      }
      .onChange(of: openings?.state) { _, state in
        guard let state else { return }
        defer { opened = state.count }
        guard let opened, opened != state.count else { return }
        if let page = state.page {
          router.openOverSheets(
            CopyProjectRoute(
              environmentId: page.environmentId, projectId: page.projectId,
              targetEnvironmentId: page.targetEnvironmentId, copyId: page.copyId,
              resumeCopyId: page.resumeCopyId))
        } else if let project = state.project {
          router.openOverSheets(
            ProjectRoute(environmentId: project.environmentId, projectId: project.projectId))
        }
      }
  }
}

private struct ProjectCopyNoticeBar: View {
  let notice: ProjectCopyNotice

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      HStack(alignment: .top, spacing: .ryco.x3) {
        RycoSymbol(notice.kind.symbol, size: 18)
          .foregroundStyle(notice.kind == .failed ? .ryco.dangerForeground : .ryco.iconMuted)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(notice.title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
          Text(notice.detail)
            .rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("copy.bar")
        // A copy that runs is only shown; how it ended can be put away.
        if notice.kind != .running {
          Button {
            run(.dismiss)
          } label: {
            RycoSymbol("xmark", size: 13)
              .foregroundStyle(.ryco.iconMuted)
              .frame(width: 44, height: 44)
              .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .padding(-.ryco.x2_5)
          .accessibilityLabel(notice.dismiss)
          .accessibilityIdentifier("copy.bar.dismiss")
        }
      }
      if notice.primary != nil || notice.discard != nil {
        RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x4) {
          if let primary = notice.primary {
            Button(primary) { run(.primary) }
              .buttonStyle(.rycoNotice(isPrimary: true))
              .accessibilityIdentifier("copy.bar.primary")
          }
          if let discard = notice.discard {
            Button(discard) { run(.discard) }
              .buttonStyle(.rycoNotice())
              .accessibilityIdentifier("copy.bar.discard")
          }
        }
        .padding(.leading, 18 + .ryco.x3)
      }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x3)
    .background(Color.ryco.card.ignoresSafeArea(edges: .top))
    .overlay(alignment: .bottom) {
      if notice.kind == .running, let fraction = notice.fraction {
        RycoLoadingStrip(progress: fraction)
      } else {
        Rectangle().fill(.ryco.border).frame(height: 1)
      }
    }
    .onChange(of: notice.kind, initial: true) {
      AccessibilityNotification.Announcement("\(notice.title). \(notice.detail)").post()
    }
  }

  private func run(_ action: ProjectCopyNoticeAction) {
    core.send(ProjectCopyRunNoticeCommand(copyId: notice.copyId, action: action))
  }
}

extension ProjectCopyNoticeKind {
  fileprivate var symbol: String {
    switch self {
    case .running: "arrow.right.circle"
    case .done: "checkmark.circle"
    case .failed: "exclamationmark.circle"
    case .cancelled, .stopped: "pause.circle"
    }
  }
}
