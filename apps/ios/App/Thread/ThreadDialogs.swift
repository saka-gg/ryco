import QuickLook
import RycoDesign
import RycoRuntime
import SwiftUI

extension View {
  /// What the chat's actions ask, say and open.
  func threadDialogs(_ actions: ThreadActions) -> some View {
    modifier(ThreadDialogs(actions: actions))
  }
}

private struct ThreadDialogs: ViewModifier {
  @Bindable var actions: ThreadActions
  @State private var path = ""

  func body(content: Content) -> some View {
    content
      .rycoAlert(
        actions.notice?.title ?? "", isPresented: $actions.notice.isSome(), presenting: actions.notice
      ) { _ in
      } message: {
        Text($0.detail)
      }
      .rycoAlert(
        actions.revert?.choice.title ?? "", isPresented: $actions.revert.isSome(),
        presenting: actions.revert
      ) { revert in
        ForEach(revert.choice.options, id: \.mode) { option in
          Button(option.label, role: option.destructive ? .destructive : nil) {
            actions.carryOut(revert, option.mode)
          }
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text($0.choice.message)
      }
      .rycoAlert(
        "Save to workspace", isPresented: $actions.planFile.isSome(), presenting: actions.planFile
      ) { file in
        TextField("Path", text: $path)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .onAppear { path = file.path }
        Button("Save") { actions.savePlan(.init(planId: file.planId, path: path)) }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text("Where to write the plan, from the chat's folder.")
      }
      .quickLookPreview($actions.openedFile)
      .sheet(isPresented: $actions.sharedFile.isSome()) {
        if let file = actions.sharedFile {
          ShareSheet(file: file).presentationDetents([.medium, .large])
        }
      }
  }
}

extension Binding {
  /// Whether there is a value; false takes it away.
  fileprivate func isSome<Wrapped>() -> Binding<Bool> where Value == Wrapped? {
    Binding<Bool> {
      wrappedValue != nil
    } set: {
      if !$0 { wrappedValue = nil }
    }
  }
}

private struct ShareSheet: UIViewControllerRepresentable {
  let file: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [file], applicationActivities: nil)
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
