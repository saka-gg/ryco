import AuthenticationServices

#if os(iOS)
  import UIKit
#else
  import AppKit
#endif

/// The window a system sign-in sheet belongs to.
@MainActor
func signInPresentationAnchor() -> ASPresentationAnchor {
  #if os(iOS)
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    return scene?.keyWindow ?? scene?.windows.first ?? ASPresentationAnchor()
  #else
    return NSApplication.shared.mainWindow ?? ASPresentationAnchor()
  #endif
}
