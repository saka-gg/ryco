import SwiftUI

/// The system's share sheet, inside a sheet of the app, over a file or a text.
struct ShareSheet<Item>: UIViewControllerRepresentable {
  let item: Item

  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [item], applicationActivities: nil)
    let dismiss = context.environment.dismiss
    // Its cross closes nothing by itself inside a sheet. One activity called off leaves the
    // others, which still need the item.
    controller.completionWithItemsHandler = { activity, isCompleted, _, _ in
      if isCompleted || activity == nil { dismiss() }
    }
    return controller
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
