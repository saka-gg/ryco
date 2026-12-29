// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoTerminal",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "RycoTerminal", targets: ["RycoTerminal"])
  ],
  targets: [
    .target(name: "RycoTerminal"),
    .testTarget(
      name: "RycoTerminalTests",
      dependencies: ["RycoTerminal"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
