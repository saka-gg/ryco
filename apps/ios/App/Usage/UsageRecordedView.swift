import RycoDesign
import RycoRuntime
import SwiftUI

/// What the providers recorded: cost and tokens, by day, model and provider.
struct UsageRecordedView: View {
  let usage: UsageContentUsage
  let days: [UsageUsageDay]

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x8) {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        providers
        Text(usage.intro)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      if !usage.issues.isEmpty {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          ForEach(usage.issues, id: \.id) { UsageNote($0.text) }
        }
      }
      if let imports = usage.imports { ImportsPanel(imports: imports) }
      if let empty = usage.empty {
        UsagePanel(title: empty.title) { UsageNote(empty.detail) }
          .accessibilityElement(children: .contain)
          .accessibilityIdentifier("usage.empty")
      }
      if let report = usage.report {
        CostCard(cost: report.cost, chart: report.chart, days: days)
        MetricsGrid(facts: report.metrics)
        BreakdownPanel(breakdown: report.breakdown)
        CoveragePanel(coverage: report.coverage)
      }
    }
  }

  /// Which providers count; the last one stays.
  private var providers: some View {
    // Room between the lines, so that no chip takes the taps of another.
    RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x3) {
      ForEach(usage.providers, id: \.id) { provider in
        Button {
          core.send(UsageToggleProviderCommand(provider: provider.id))
        } label: {
          HStack(spacing: .ryco.x1_5) {
            Circle().fill(Color(usage: provider.color)).frame(width: 6, height: 6)
            Text(provider.label)
              .rycoFont(.caption, provider.isShown ? .medium : .regular)
              .foregroundStyle(provider.isShown ? .ryco.foreground : .ryco.foregroundMuted)
          }
          .padding(.horizontal, .ryco.x3)
          .frame(minHeight: 32)
          .rycoSurface(
            provider.isShown ? .ryco.subtleStrong : .clear, border: .ryco.border, in: .capsule
          )
          .padding(.vertical, 6)
          .contentShape(.rect)
          .padding(.vertical, -6)
        }
        .buttonStyle(.rycoPress)
        .accessibilityAddTraits(provider.isShown ? .isSelected : [])
        .accessibilityIdentifier("usage.provider.\(provider.id.rawValue)")
      }
    }
  }
}

/// Cursor's own bill, which is not an estimate and stays apart.
private struct ImportsPanel: View {
  let imports: UsageImports

  @Environment(RycoCore.self) private var core

  var body: some View {
    UsagePanel(title: imports.title) {
      UsageNote(imports.note)
      ForEach(imports.totals, id: \.self) { total in
        Text(total).rycoFont(.body).foregroundStyle(.ryco.foreground)
      }
      ForEach(imports.rows, id: \.id) { UsageRow(label: $0.label, value: $0.value, isQuiet: true) }
      if let paging = imports.paging {
        HStack(spacing: .ryco.x4) {
          pageButton(paging.previousLabel, page: paging.previous)
          Text(paging.label).rycoFont(.footnote).foregroundStyle(.ryco.foreground)
          pageButton(paging.nextLabel, page: paging.next)
        }
      }
    }
  }

  private func pageButton(_ title: String, page: Int?) -> some View {
    Button(title) {
      if let page { core.send(UsageShowImportPageCommand(page: page)) }
    }
    .buttonStyle(.rycoRowAction)
    .disabled(page == nil)
  }
}

/// The estimated cost, what it is made of, and the days.
private struct CostCard: View {
  let cost: UsageCost
  let chart: UsageChart
  let days: [UsageUsageDay]

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: .ryco.x5) {
        VStack(alignment: .leading, spacing: .ryco.x3) {
          HStack(spacing: .ryco.x2) {
            RycoGlyphIcon(.coin, size: 14)
            Text(cost.title).rycoFont(.micro, .bold).tracking(1.32)
          }
          .foregroundStyle(.ryco.foregroundMuted)
          Text(cost.value)
            .rycoFont(size: 40, lineHeight: 48, .bold)
            .tracking(-1.8)
            .lineLimit(1)
            .minimumScaleFactor(0.4)
            .foregroundStyle(.ryco.foreground)
            .textSelection(.enabled)
            .accessibilityIdentifier("usage.cost")
          UsageNote(cost.note)
        }
        Divider().overlay(.ryco.border)
        ForEach(cost.facts, id: \.label) {
          UsageRow(label: $0.label, value: $0.value, isQuiet: true)
        }
        if let byType = cost.byType {
          Divider().overlay(.ryco.border)
          CostByType(split: byType)
        }
      }
      .padding(.ryco.x5)
      Divider().overlay(.ryco.border)
      VStack(alignment: .leading, spacing: .ryco.x3) {
        UsageSideBySide {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(chart.title)
              .rycoFont(.footnote, .bold)
              .foregroundStyle(.ryco.foreground)
            Text(chart.detail)
              .rycoFont(.micro)
              .foregroundStyle(.ryco.foregroundMuted)
          }
        } trailing: {
          UsageSwitch(
            chart.metricsLabel, choices: chart.metrics.map { RycoChoice($0.label, value: $0.id) },
            selection: Binding {
              chart.metric
            } set: {
              core.send(UsageSelectChartMetricCommand(metric: $0))
            }
          )
          .accessibilityIdentifier("usage.chart.metrics")
        }
        UsageDaysChart(chart: chart, days: days)
      }
      .padding(.ryco.x4)
    }
    .rycoSurface(.ryco.card, border: .ryco.border)
  }
}

private struct CostByType: View {
  let split: UsageCostByType

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text(split.title)
        .rycoFont(.caption, .medium)
        .foregroundStyle(.ryco.foreground)
      GeometryReader { bar in
        let room = bar.size.width - CGFloat(split.shares.count - 1)
        HStack(spacing: 1) {
          ForEach(split.shares, id: \.id) { share in
            Rectangle()
              .fill(Color(usage: share.color))
              .frame(width: max(0, room * share.share))
          }
        }
      }
      .frame(height: 8)
      .background(.ryco.subtle)
      .clipShape(.capsule)
      .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: .ryco.x2) {
        ForEach(split.shares, id: \.id) { share in
          UsageSideBySide {
            HStack(spacing: .ryco.x2) {
              UsageLegendDot(color: Color(usage: share.color))
              Text(share.label)
                .rycoFont(.caption)
                .foregroundStyle(.ryco.foregroundMuted)
            }
          } trailing: {
            HStack(spacing: .ryco.x2) {
              Text(share.cost).rycoFont(.caption, .medium).foregroundStyle(.ryco.foreground)
              Text(share.percent)
                .rycoFont(.caption)
                .foregroundStyle(.ryco.foregroundMuted)
                .frame(minWidth: 36, alignment: .trailing)
            }
          }
          .accessibilityElement(children: .combine)
        }
      }
      if let premium = split.speedPremium {
        UsageRow(label: premium.label, value: premium.value, isQuiet: true)
      }
      if let note = split.note { UsageNote(note) }
    }
  }
}

/// Numbers in two columns between two lines.
private struct MetricsGrid: View {
  let facts: [UsageFact]

  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(spacing: 0) {
      Divider().overlay(.ryco.border)
      LazyVGrid(
        columns: Array(
          repeating: GridItem(.flexible(), spacing: .ryco.x4, alignment: .topLeading),
          count: typeSize.isAccessibilitySize ? 1 : 2),
        alignment: .leading, spacing: .ryco.x5
      ) {
        ForEach(facts, id: \.label) { UsageMetric(fact: $0) }
      }
      .padding(.vertical, .ryco.x5)
      Divider().overlay(.ryco.border)
    }
  }
}

private struct BreakdownPanel: View {
  let breakdown: UsageBreakdownTable

  @Environment(RycoCore.self) private var core

  var body: some View {
    UsagePanel(title: breakdown.title, glyph: .stack, isFlush: true) {
      UsageSwitch(
        breakdown.title, choices: breakdown.dimensions.map { RycoChoice($0.label, value: $0.id) },
        selection: Binding {
          breakdown.dimension
        } set: {
          core.send(UsageSelectBreakdownCommand(dimension: $0))
        }
      )
      .accessibilityIdentifier("usage.breakdown")
    } content: {
      ForEach(breakdown.rows, id: \.id) { row in
        if row.id != breakdown.rows.first?.id { Divider().overlay(.ryco.border) }
        BreakdownRowView(row: row)
      }
    }
  }
}

private struct BreakdownRowView: View {
  let row: UsageBreakdownRow

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x3) {
        name.frame(minWidth: 96, maxWidth: .infinity, alignment: .leading)
        amount(row.tokens, row.tokensDetail, alignment: .trailing).fixedSize()
        amount(row.cost, row.costDetail, alignment: .trailing)
          .frame(minWidth: 76, alignment: .trailing)
          .fixedSize()
      }
      VStack(alignment: .leading, spacing: .ryco.x1) {
        name
        amount(row.tokens, row.tokensDetail, alignment: .leading)
        amount(row.cost, row.costDetail, alignment: .leading)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3_5)
    .accessibilityElement(children: .combine)
  }

  private var name: some View { amount(row.title, row.detail, alignment: .leading) }

  private func amount(
    _ value: String, _ detail: String, alignment: HorizontalAlignment
  ) -> some View {
    VStack(alignment: alignment, spacing: 0) {
      Text(value).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
      Text(detail).rycoFont(.micro).foregroundStyle(.ryco.foregroundMuted)
    }
  }
}

private struct CoveragePanel: View {
  let coverage: UsageCoverage

  var body: some View {
    UsagePanel(title: coverage.title, glyph: .brain) {
      ForEach(coverage.facts, id: \.id) { fact in
        HStack(alignment: .top, spacing: .ryco.x3) {
          RycoGlyphIcon(glyph(of: fact.id), size: 16)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(width: 32, height: 32)
            .background(.ryco.subtle, in: .ryco(.block))
          VStack(alignment: .leading, spacing: .ryco.x1) {
            Text(fact.label).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
            Text(fact.value).rycoFont(.footnote, .medium).foregroundStyle(.ryco.foreground)
            UsageNote(fact.detail)
          }
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  private func glyph(of kind: UsageCoverageKind) -> RycoGlyph {
    switch kind {
    case .sources: .database
    case .scan: .sparkles
    case .pricing: .coin
    case .state: .alertCircle
    }
  }
}
