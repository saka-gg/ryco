import RycoDesign
import SwiftUI

/// What a phone without a machine or an account shows: the ways in.
struct FirstRunScreen: View {
  var body: some View {
    HubSignInScreen()
      .screenBackground()
      .toolbarVisibility(.hidden, for: .navigationBar)
  }
}

/// A line with a word in it.
struct LabeledDivider<Label: View>: View {
  @ViewBuilder let label: Label

  var body: some View {
    HStack(spacing: .ryco.x3) {
      line
      label.fixedSize()
      line
    }
  }

  private var line: some View { Rectangle().fill(.ryco.border).frame(height: 1) }
}
