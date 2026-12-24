import RycoDesign
import RycoRuntime
import SwiftUI

/// A plan the agent proposes, with what can be done with it.
struct PlanRow: View {
  private enum Action: String {
    case implementElsewhere, copy, save, share
  }

  let row: ThreadRow
  let plan: ThreadPlan

  @Environment(ThreadFeedModel.self) private var feed
  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @State private var isStarting = false

  var body: some View {
    let isOpen = plan.preview == nil || feed.isOpen(row.id)
    VStack(alignment: .leading, spacing: .ryco.x2) {
      header
      Text(plan.title).rycoFont(.body, .bold)
      ThreadText(isOpen ? row.text : plan.preview ?? row.text)
      if plan.preview != nil {
        Button(isOpen ? "Show less" : "Show full plan") { feed.toggle(row.id) }
          .rycoFont(.label, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .buttonStyle(.rycoPress)
      }
      if plan.canImplement {
        Button { implement(inNewChat: false) } label: {
          Text(isStarting ? "Starting…" : "Implement")
            .rycoFont(.footnote, .bold)
            .foregroundStyle(.ryco.primaryForeground)
            .padding(.horizontal, .ryco.x5)
            .frame(height: 40)
            .background(.ryco.primary, in: .capsule)
        }
        .buttonStyle(.rycoPress)
        .disabled(isStarting)
        .padding(.top, .ryco.x1)
        .accessibilityIdentifier("thread.plan.implement")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x4)
    .background(.ryco.planBg, in: .ryco(.card))
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x2)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.plan")
  }

  private var header: some View {
    HStack(spacing: .ryco.x2) {
      Text("Plan").rycoCapsLabel().foregroundStyle(.ryco.plan)
      Spacer(minLength: 0)
      if plan.implemented {
        HStack(spacing: .ryco.x1) {
          RycoSymbol("checkmark", size: 10)
          Text("Implemented").rycoFont(.label)
        }
        .foregroundStyle(.ryco.foregroundMuted)
      }
      RycoMenu(menu) { action in
        switch Action(rawValue: action) {
        case .implementElsewhere: implement(inNewChat: true)
        case .copy: Task { UIPasteboard.general.string = await actions.exportPlan(plan.planId)?.contents }
        case .save:
          Task {
            guard let file = await actions.exportPlan(plan.planId) else { return }
            actions.planFile = .init(planId: plan.planId, path: file.filename)
          }
        case .share: Task { await actions.sharePlan(plan.planId) }
        case nil: break
        }
      } label: {
        RycoSymbol("ellipsis", size: 15).foregroundStyle(.ryco.icon)
          .frame(width: 28, height: 28)
          .contentShape(Circle().inset(by: -8))
      }
      // Else its icons are blue.
      .tint(.ryco.icon)
      .accessibilityLabel("Plan actions")
      .accessibilityIdentifier("thread.plan.menu")
    }
  }

  private var menu: [RycoMenuAction] {
    [
      .init(
        id: Action.implementElsewhere.rawValue, title: "Implement in a new chat",
        systemImage: "plus.bubble", isHidden: !plan.canImplement),
      .init(id: Action.copy.rawValue, title: "Copy as Markdown", systemImage: "doc.on.doc"),
      .init(
        id: Action.save.rawValue, title: "Save to workspace…",
        systemImage: "square.and.arrow.down"),
      .init(id: Action.share.rawValue, title: "Share…", systemImage: "square.and.arrow.up"),
    ]
  }

  private func implement(inNewChat: Bool) {
    isStarting = true
    Task {
      let threadId = await actions.implementPlan(plan.planId, inNewChat: inNewChat)
      isStarting = false
      if let threadId {
        router.open(ThreadRoute(environmentId: actions.environmentId, threadId: threadId))
      }
    }
  }
}
