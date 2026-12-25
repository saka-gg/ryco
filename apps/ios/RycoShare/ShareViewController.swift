import SwiftUI
import UIKit

/// The share sheet's page. It holds no account and talks to no server: what is shared goes into
/// the App Group, and the app opens with it.
final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    let model = ShareModel(
      openApp: { [weak self] in await self?.openApp($0) ?? false },
      close: { [weak self] in self?.close(cancelled: $0) })
    let host = UIHostingController(rootView: ShareView(model: model))
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    Task { await model.load(items) }
  }

  private func close(cancelled: Bool) {
    if cancelled {
      extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    } else {
      extensionContext?.completeRequest(returningItems: nil)
    }
  }

  /// A share extension may not open an app through its context, but the application object is
  /// among its responders. False when iOS did not do it.
  private func openApp(_ path: String) async -> Bool {
    guard let scheme = Bundle.main.object(forInfoDictionaryKey: "RycoURLScheme") as? String,
      let url = URL(string: "\(scheme)://\(path)")
    else { return false }
    var responder: UIResponder? = self
    while let current = responder {
      if let application = current as? UIApplication {
        return await withCheckedContinuation { opened in
          application.open(url, options: [:]) { opened.resume(returning: $0) }
        }
      }
      responder = current.next
    }
    return false
  }
}
