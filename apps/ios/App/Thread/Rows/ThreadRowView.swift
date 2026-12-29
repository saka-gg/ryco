import RycoDesign
import RycoRuntime
import SwiftUI

/// One row of the conversation. It reads the row itself, so a change to one redraws only that one.
struct ThreadRowView: View {
  let row: KeyedRow<ThreadRow>
  let steps: KeyedList<ThreadStep>

  @Environment(ThreadFeedModel.self) private var feed

  var body: some View {
    let row = row.value
    let isMarked =
      feed.highlightedRow == row.id || (feed.found?.row == row.id && feed.found?.isShown == false)
    content(row)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isMarked ? Color.ryco.primary.opacity(0.1) : .clear)
      .animation(.easeOut(duration: 0.3), value: isMarked)
  }

  @ViewBuilder private func content(_ row: ThreadRow) -> some View {
    if let message = row.message {
      MessageRow(row: row, message: message)
    } else if let work = row.work {
      WorkRow(row: row, work: work, steps: steps)
    } else if let plan = row.plan {
      PlanRow(row: row, plan: plan)
    } else if let exchange = row.exchange {
      ExchangeRow(exchange: exchange)
    } else if let marker = row.marker {
      MarkerRow(row: row, marker: marker)
    }
  }
}
