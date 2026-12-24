// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoMarkdown",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "RycoMarkdown", targets: ["RycoMarkdown"])
  ],
  dependencies: [
    .package(path: "../RycoDesign"),
    .package(url: "https://github.com/swiftlang/swift-cmark", exact: "0.9.0"),
  ],
  targets: [
    // Oniguruma, the regex engine TextMate grammars are written for. See the README.
    .target(
      name: "COniguruma",
      exclude: ["oniguruma/COPYING"],
      sources: [
        "ryco_regex.c",
        "oniguruma/ascii.c", "oniguruma/regcomp.c", "oniguruma/regenc.c", "oniguruma/regerror.c",
        "oniguruma/regexec.c", "oniguruma/regparse.c", "oniguruma/regsyntax.c",
        "oniguruma/regtrav.c", "oniguruma/regversion.c", "oniguruma/st.c", "oniguruma/unicode.c",
        "oniguruma/unicode_fold1_key.c", "oniguruma/unicode_fold2_key.c",
        "oniguruma/unicode_fold3_key.c", "oniguruma/unicode_unfold_key.c", "oniguruma/utf8.c",
      ],
      cSettings: [
        .headerSearchPath("oniguruma"),
        .define("ONIG_STATIC"),
      ]
    ),
    .target(
      name: "RycoMarkdown",
      dependencies: [
        "COniguruma",
        .product(name: "RycoDesign", package: "RycoDesign"),
        .product(name: "cmark-gfm", package: "swift-cmark"),
        .product(name: "cmark-gfm-extensions", package: "swift-cmark"),
      ],
      resources: [.copy("Resources/Grammars"), .copy("Resources/FileIcons")]
    ),
    .testTarget(
      name: "RycoMarkdownTests",
      dependencies: ["RycoMarkdown"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
