import SwiftUI

extension View {
  /// The system's `.alert`, with its buttons in the text color instead of the root's accent: what
  /// the system shows in an app without a tint, and the Expo app with it. Use it for every alert.
  public func rycoAlert<Value, Actions: View, Message: View>(
    _ title: String, isPresented: Binding<Bool>, presenting value: Value?,
    @ViewBuilder actions: @escaping (Value) -> Actions,
    @ViewBuilder message: @escaping (Value) -> Message
  ) -> some View {
    alertHost {
      $0.alert(
        title, isPresented: isPresented, presenting: value, actions: actions, message: message)
    }
  }

  public func rycoAlert(
    _ title: String, isPresented: Binding<Bool>, @ViewBuilder actions: () -> some View,
    @ViewBuilder message: () -> some View = { EmptyView() }
  ) -> some View {
    let (actions, message) = (actions(), message())
    return alertHost {
      $0.alert(title, isPresented: isPresented) { actions } message: { message }
    }
  }

  /// An alert takes the tint of the view it is attached to. That is one of its own, so that the
  /// content keeps the accent. It has none: a color would stay as it was when the alert opened,
  /// unreadable once the phone turns dark.
  private func alertHost(_ alert: (Color) -> some View) -> some View {
    background { alert(Color.clear).tint(nil) }
  }
}
