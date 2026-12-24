// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoPlatform",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "RycoPlatform", targets: ["RycoPlatform"])
  ],
  targets: [
    .target(name: "RycoPlatform"),
    .testTarget(
      name: "RycoPlatformTests",
      dependencies: ["RycoPlatform"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
