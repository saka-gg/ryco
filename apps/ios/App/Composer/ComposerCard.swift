import RycoDesign
import RycoRuntime
import SwiftUI

/// The card: attachments, the text and the controls.
struct ComposerCard: View {
  static let sideInset: CGFloat = 10

  let model: ComposerModel

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: .ryco.x3) {
        ComposerAttachmentStrip(model: model)
        ComposerEditor(model: model, placeholder: model.chat.state?.placeholder ?? "")
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.top, .ryco.x3_5)
      .padding(.bottom, .ryco.x2)
      ComposerFooter(model: model)
    }
    .background(.ryco.composerSurface, in: .ryco(.sheet))
    // The room around the text belongs to it.
    .contentShape(.ryco(.sheet))
    .onTapGesture { model.field.focus() }
  }
}
