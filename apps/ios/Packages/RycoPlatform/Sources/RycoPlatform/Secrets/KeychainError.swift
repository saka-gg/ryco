import Foundation

public enum KeychainError: Error, Equatable {
  /// Empty, or with characters expo-secure-store refuses.
  case invalidKey
  case status(OSStatus)
}
