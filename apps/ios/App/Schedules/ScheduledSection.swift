import RycoDesign
import RycoRuntime
import SwiftUI

/// The automations over the person's tasks: the runs that wait and those a machine missed, the next
/// few, and the way to all of them. Nothing while no machine can have any.
struct ScheduledSection: View {
  let scheduled: TasksScheduled
  /// The machines are asked only while somebody looks; behind other screens it stays as it was.
  let isInFront: Bool

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var store: TopicStore<AutomationsSectionTopic>?
  @State private var last: AutomationsSectionTopic.State?

  var body: some View {
    // Its own place in the list even while empty: what listens hangs on it.
    VStack(alignment: .leading, spacing: 0) {
      if let section = (store?.state ?? last)?.section { content(section) }
    }
    .frame(maxWidth: .infinity)
    .onChange(of: isInFront, initial: true) {
      if isInFront {
        store = core.subscribe(
          to: AutomationsSectionTopic(
            environmentId: scheduled.environmentId, projectId: scheduled.projectId))
      } else {
        last = store?.state ?? last
        store = nil
      }
    }
  }

  private func content(_ section: AutomationsSection) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      HStack(alignment: .firstTextBaseline) {
        AutomationHeading(section.title)
        Spacer(minLength: .ryco.x2)
        if let count = section.waitingCount {
          Text(count)
            .rycoFont(size: 13, .medium)
            .foregroundStyle(.ryco.foreground)
            .padding(.horizontal, .ryco.x2)
        }
      }
      ForEach(section.missed, id: \.id) { AutomationMissed(missed: $0) }
      ForEach(section.waiting, id: \.id) { AutomationWaiting(run: $0) }
      RycoListSection(hasSymbols: true) {
        ForEach(section.rows, id: \.id) { row($0) }
        Button {
          router.open(
            ScheduledRoute(environmentId: scheduled.environmentId, projectId: scheduled.projectId))
        } label: {
          RycoListRow(section.all.label, value: section.all.value, symbol: section.all.icon) {
            RycoRowChevron()
          }
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .accessibilityIdentifier("tasks.scheduled.all")
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x3)
    .padding(.bottom, .ryco.x2)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("tasks.scheduled")
  }

  private func row(_ row: AutomationsPreview) -> some View {
    Button {
      router.open(ScheduleDetailRoute(row.reference))
    } label: {
      HStack(spacing: .ryco.x3) {
        RycoSymbol(row.icon, size: 17).foregroundStyle(.ryco.iconMuted).frame(width: 24)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(row.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
          Text(row.next).rycoFont(.footnote).foregroundStyle(row.nextTone.color)
          Text(row.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        RycoRowChevron().accessibilityHidden(true)
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x2_5)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("tasks.scheduled.\(row.reference.automationId)")
  }
}
