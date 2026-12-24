// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoDesign",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "RycoDesign", targets: ["RycoDesign"])
  ],
  targets: [
    .target(
      name: "RycoDesign",
      resources: [
        .process("Resources/Marks.xcassets"),
        .copy("Resources/Fonts"),
        .copy("Resources/TablerIcons-LICENSE.txt"),
      ]
    ),
    .testTarget(name: "RycoDesignTests", dependencies: ["RycoDesign"]),
  ],
  swiftLanguageModes: [.v6]
)
