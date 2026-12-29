import RycoDesign
import RycoRuntime
import SwiftUI

/// Every account's subscription limits by provider.
struct UsageLimitsView: View {
  let limits: UsageContentLimits

  var body: some View {
    LazyVStack(alignment: .leading, spacing: .ryco.x4) {
      UsageNote(limits.intro)
      ForEach(limits.notices, id: \.id) { notice in
        UsagePanel(title: notice.title) { UsageNote(notice.text) }
      }
      if let empty = limits.empty { UsageNote(empty) }
      ForEach(limits.groups, id: \.id) { group in
        Text(group.label)
          .rycoFont(.headline, .bold)
          .foregroundStyle(.ryco.foreground)
          .accessibilityAddTraits(.isHeader)
        if let pooled = group.pooled { PooledLimits(pooled: pooled) }
        ForEach(group.panels, id: \.id) { AccountLimits(panel: $0) }
        ForEach(group.notes, id: \.self) { UsageNote($0) }
      }
      ForEach(limits.notes, id: \.self) { UsageNote($0) }
    }
  }
}

/// Several accounts of a hub, averaged.
private struct PooledLimits: View {
  let pooled: UsagePooledLimits

  var body: some View {
    UsagePanel(title: pooled.title) {
      ForEach(pooled.windows, id: \.id) { window in
        VStack(alignment: .leading, spacing: .ryco.x1) {
          UsageRow(label: window.label, value: window.value)
          if let reset = window.reset { UsageNote(reset) }
        }
      }
      UsageNote(pooled.note)
    }
  }
}

/// One account: its plan and machines, when it was read, then its limits.
private struct AccountLimits: View {
  let panel: UsageLimitsPanel

  var body: some View {
    UsagePanel(title: panel.title) {
      HStack(spacing: .ryco.x3) {
        RycoProviderIcon(driver: panel.driver, size: 22)
        VStack(alignment: .leading, spacing: 0) {
          Text(panel.detail)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundSecondary)
          UsageNote(panel.checked)
        }
      }
      .accessibilityElement(children: .combine)
      ForEach(panel.resetCredits, id: \.id) { ResetCredits(credits: $0) }
      ForEach(panel.windows, id: \.id) { LimitWindow(window: $0) }
      ForEach(panel.notes, id: \.self) { UsageNote($0) }
      if let credits = panel.credits { UsageRow(label: credits.label, value: credits.value) }
      if let reached = panel.reached { UsageNote(reached) }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("usage.limits.\(panel.id)")
  }
}

private struct LimitWindow: View {
  let window: UsageLimitWindow

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      UsageRow(label: window.label, value: window.value)
      if let remaining = window.remaining {
        Capsule()
          .fill(.ryco.subtleStrong)
          .frame(height: 6)
          .overlay(alignment: .leading) {
            GeometryReader { bar in
              Capsule()
                .fill(color)
                .frame(width: bar.size.width * min(1, max(0, remaining / 100)))
            }
          }
          .clipShape(.capsule)
          .accessibilityHidden(true)
      }
      ForEach(window.notes, id: \.self) { UsageNote($0) }
    }
  }

  private var color: Color {
    switch window.level {
    case .low: Color(usage: "#ef4444")
    case .medium: Color(usage: "#f59e0b")
    case .high: Color(usage: "#22c55e")
    }
  }
}

/// A Codex account's banked resets. Spending one is asked twice.
private struct ResetCredits: View {
  let credits: UsageResetCredits

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let heading = credits.heading { UsageNote(heading) }
      Text(credits.title)
        .rycoFont(.footnote, .bold)
        .foregroundStyle(.ryco.foreground)
      ForEach(credits.notes, id: \.self) { UsageNote($0) }
      if let confirmation = credits.confirmation { UsageNote(confirmation) }
      RycoFlow(spacing: .ryco.x2) {
        ForEach(credits.buttons, id: \.action) { button in
          Button(button.label) {
            core.send(
              UsageResetCreditsCommand(
                environmentId: credits.environmentId, instanceId: credits.instanceId,
                action: button.action))
          }
          .buttonStyle(.rycoRowAction)
          .disabled(!button.isEnabled)
          .accessibilityIdentifier("usage.reset.\(button.action.rawValue)")
        }
      }
    }
  }
}
