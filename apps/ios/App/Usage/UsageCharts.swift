import Charts
import RycoDesign
import RycoRuntime
import SwiftUI

/// What the providers recorded by day. A day without an answer is a gap, not a zero.
struct UsageDaysChart: View {
  let chart: UsageChart
  let days: [UsageUsageDay]

  @State private var selected: Int?

  var body: some View {
    let day = selected.flatMap { days.indices.contains($0) ? days[$0] : nil }
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Chart {
        ForEach(runs, id: \.id) { run in
          if run.points.count == 1, let point = run.points.first {
            PointMark(x: .value("Day", point.day), y: .value("Amount", point.value))
              .foregroundStyle(run.color)
              .symbolSize(28)
          } else {
            ForEach(run.points, id: \.day) { point in
              LineMark(
                x: .value("Day", point.day), y: .value("Amount", point.value),
                series: .value("Provider", run.id)
              )
              .foregroundStyle(run.color)
              .interpolationMethod(.monotone)
              .lineStyle(StrokeStyle(lineWidth: 1.75))
            }
          }
        }
        if day != nil, let selected { UsageSelectionRule(day: selected) }
      }
      .modifier(
        UsageChartFrame(
          dayCount: days.count, amounts: 0...chart.maximum, ticks: chart.ticks, dates: chart.dates,
          isDashed: true, height: 300, selected: $selected)
      )
      .modifier(
        UsageChartAccessibility(
          label: day?.accessibilityLabel ?? chart.prompt, dayCount: days.count, selected: $selected)
      )
      .accessibilityIdentifier("usage.chart")
      RycoFlow(spacing: .ryco.x3) {
        ForEach(Array(chart.series.enumerated()), id: \.element.id) { index, series in
          UsageLegend(
            color: Color(usage: series.color),
            text: [series.label, amount(index)].compactMap(\.self).joined(separator: " "))
        }
      }
      if let day { UsageNote(day.label).accessibilityIdentifier("usage.chart.day") }
    }
  }

  /// What a provider has on the selected day. The days may be older than the series.
  private func amount(_ series: Int) -> String? {
    guard let texts = day?.texts, texts.indices.contains(series) else { return nil }
    return texts[series]
  }

  private struct Run {
    let id: String
    let color: Color
    var points: [(day: Int, value: Double)]
  }

  /// Each provider's days in a row that have an answer.
  private var runs: [Run] {
    chart.series.enumerated().flatMap { place, series in
      var runs: [Run] = []
      var isOpen = false
      for (day, values) in days.lazy.map(\.values).enumerated() {
        guard values.indices.contains(place), let value = values[place] else {
          isOpen = false
          continue
        }
        if !isOpen {
          runs.append(
            Run(id: "\(series.id.rawValue):\(day)", color: Color(usage: series.color), points: []))
          isOpen = true
        }
        runs[runs.count - 1].points.append((day, value))
      }
      return runs
    }
  }
}

/// Lines added above the axis and removed below it, by day.
struct UsageChangesChart: View {
  let changes: UsageChanges
  let days: [UsageWorkDay]

  @State private var selected: Int?

  var body: some View {
    let day = selected.flatMap { days.indices.contains($0) ? days[$0] : nil }
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Chart {
        ForEach(Array(days.enumerated()), id: \.element.id) { index, day in
          BarMark(
            x: .value("Day", index), y: .value("Lines", day.additions), width: .ratio(0.7)
          )
          .foregroundStyle(.ryco.diffAdd)
          .cornerRadius(2)
          BarMark(
            x: .value("Day", index), y: .value("Lines", -day.deletions), width: .ratio(0.7)
          )
          .foregroundStyle(.ryco.diffDel)
          .cornerRadius(2)
        }
        if day != nil, let selected { UsageSelectionRule(day: selected) }
      }
      .modifier(
        UsageChartFrame(
          dayCount: days.count, amounts: changes.minimum...changes.maximum, ticks: changes.ticks,
          dates: changes.dates, isDashed: false, height: 200, selected: $selected)
      )
      .modifier(
        UsageChartAccessibility(
          label: day.map { "\($0.label), \($0.added), \($0.removed)" } ?? changes.prompt,
          dayCount: days.count, selected: $selected)
      )
      RycoFlow(spacing: .ryco.x3) {
        UsageLegend(
          color: .ryco.diffAdd,
          text: [changes.addedLabel, day?.added].compactMap(\.self).joined(separator: " "))
        UsageLegend(
          color: .ryco.diffDel,
          text: [changes.removedLabel, day?.removed].compactMap(\.self).joined(separator: " "))
      }
      if let day { UsageNote(day.label) }
    }
  }
}

private struct UsageLegend: View {
  let color: Color
  let text: String

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      UsageLegendDot(color: color)
      Text(text)
        .rycoFont(.micro)
        .foregroundStyle(.ryco.foregroundMuted)
    }
    .accessibilityElement(children: .combine)
  }
}

private struct UsageSelectionRule: ChartContent {
  let day: Int

  var body: some ChartContent {
    RuleMark(x: .value("Day", day))
      .foregroundStyle(.ryco.foregroundMuted)
      .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
  }
}

/// The axes, as the core labelled them, and the day a finger is on.
private struct UsageChartFrame: ViewModifier {
  let dayCount: Int
  let amounts: ClosedRange<Double>
  let ticks: [UsageChartTick]
  let dates: [UsageChartDate]
  let isDashed: Bool
  let height: CGFloat
  @Binding var selected: Int?

  func body(content: Content) -> some View {
    let last = dayCount - 1
    content
      .chartLegend(.hidden)
      .chartYScale(domain: amounts)
      // One day stands in the middle; a bar at the edge keeps its half.
      .chartXScale(domain: isDashed && last > 0 ? 0...Double(last) : -0.5...Double(last) + 0.5)
      .chartYAxis {
        AxisMarks(position: .leading, values: ticks.map(\.value)) { mark in
          AxisGridLine(stroke: StrokeStyle(lineWidth: 1, dash: isDashed ? [3, 5] : []))
            .foregroundStyle(.ryco.border)
          AxisValueLabel { label(ticks[mark.index].label) }
        }
      }
      .chartXAxis {
        AxisMarks(values: dates.map { Double($0.index) }) { mark in
          let index = dates[mark.index].index
          AxisValueLabel(anchor: index == 0 ? .topLeading : index == last ? .topTrailing : .top) {
            label(dates[mark.index].label)
          }
        }
      }
      .chartOverlay { chart in
        // A tap or a sideways drag; an up-and-down one scrolls the page.
        GeometryReader { geometry in
          Rectangle()
            .fill(.clear)
            .contentShape(.rect)
            .gesture(
              SpatialTapGesture().onEnded { select($0.location, in: chart, geometry) }
            )
            .gesture(
              DragGesture(minimumDistance: 12).onChanged {
                guard abs($0.translation.width) > abs($0.translation.height) else { return }
                select($0.location, in: chart, geometry)
              })
        }
      }
      .frame(height: height)
  }

  /// The day's values stand below in the reader's size; the axis has to leave room for the chart.
  private func label(_ text: String) -> some View {
    Text(text)
      .rycoFont(size: 10)
      .foregroundStyle(.ryco.foregroundMuted)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }

  private func select(_ location: CGPoint, in chart: ChartProxy, _ geometry: GeometryProxy) {
    guard dayCount > 0, let plot = chart.plotFrame,
      let day: Double = chart.value(atX: location.x - geometry[plot].minX)
    else { return }
    selected = min(dayCount - 1, max(0, Int(day.rounded())))
  }
}

/// One element for VoiceOver, which steps through the days.
private struct UsageChartAccessibility: ViewModifier {
  let label: String
  let dayCount: Int
  @Binding var selected: Int?

  func body(content: Content) -> some View {
    content
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(label)
      .accessibilityAdjustableAction { direction in
        guard dayCount > 0 else { return }
        let next = (selected ?? 0) + (direction == .increment ? 1 : -1)
        selected = min(dayCount - 1, max(0, next))
      }
  }
}

/// How much was done on each day, a column for each week. One drawing, however many days.
struct UsageHeatmap: View {
  let rhythm: UsageRhythm
  let days: [UsageWorkDay]

  @State private var selected: String?

  private static let cell: CGFloat = 10
  private static let step: CGFloat = 13

  var body: some View {
    let day = days.first { $0.id == selected }
    VStack(alignment: .leading, spacing: .ryco.x2) {
      ScrollView(.horizontal) {
        let columns = CGFloat((days.count + rhythm.leadingDays + 6) / 7)
        Canvas { context, _ in
          for (index, day) in days.enumerated() {
            fill(day.level, at: place(of: index), in: context, isSelected: day.id == selected)
          }
        }
        .frame(width: max(0, columns * Self.step - 3), height: 7 * Self.step - 3)
        .contentShape(.rect)
        .onTapGesture { select($0) }
      }
      .scrollIndicators(.hidden)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(day.map { "\($0.label): \($0.amount)" } ?? rhythm.prompt)
      .accessibilityAdjustableAction { step($0 == .increment ? 1 : -1) }
      .accessibilityIdentifier("usage.heatmap")
      HStack(spacing: .ryco.x1_5) {
        Text(rhythm.less)
        ForEach(rhythm.opacities, id: \.self) { opacity in
          RoundedRectangle(cornerRadius: 3)
            .fill(Self.color(opacity))
            .frame(width: Self.cell, height: Self.cell)
        }
        Text(rhythm.more)
      }
      .rycoFont(.micro)
      .foregroundStyle(.ryco.foregroundMuted)
      .frame(maxWidth: .infinity, alignment: .trailing)
      .accessibilityHidden(true)
      UsageNote(day.map { "\($0.label) · \($0.amount)" } ?? rhythm.prompt)
    }
  }

  private static func color(_ opacity: Double) -> Color {
    opacity == 0 ? .ryco.subtleStrong : .ryco.primary.opacity(opacity)
  }

  private func place(of index: Int) -> CGRect {
    let (column, row) = (index + rhythm.leadingDays).quotientAndRemainder(dividingBy: 7)
    return CGRect(
      x: CGFloat(column) * Self.step, y: CGFloat(row) * Self.step, width: Self.cell,
      height: Self.cell)
  }

  private func fill(
    _ level: Int, at place: CGRect, in context: GraphicsContext, isSelected: Bool
  ) {
    let shape = Path(roundedRect: place, cornerRadius: 3)
    let opacity = rhythm.opacities.indices.contains(level) ? rhythm.opacities[level] : 1
    context.fill(shape, with: .color(Self.color(opacity)))
    if isSelected { context.stroke(shape, with: .color(.ryco.accentStrong), lineWidth: 1.5) }
  }

  private func select(_ point: CGPoint) {
    let column = Int(point.x / Self.step)
    let row = min(6, max(0, Int(point.y / Self.step)))
    let index = column * 7 + row - rhythm.leadingDays
    if days.indices.contains(index) { selected = days[index].id }
  }

  private func step(_ by: Int) {
    guard !days.isEmpty else { return }
    let current = days.firstIndex { $0.id == selected }
    let next = current.map { $0 + by } ?? 0
    selected = days[min(days.count - 1, max(0, next))].id
  }
}
