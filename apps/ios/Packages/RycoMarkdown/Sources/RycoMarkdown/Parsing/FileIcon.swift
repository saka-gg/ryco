import Foundation

/// The icon beside a workspace file's name, one of `Resources/FileIcons`.
enum FileIcon {
  static func name(for path: String) -> String {
    let file = path.lowercased()
    if let icon = byName[file] { return icon }
    if file.hasPrefix("tsconfig."), file.hasSuffix(".json") { return "tsconfig" }
    // The longest known extension wins: "mdx.tsx" before "tsx".
    var rest = file[...]
    while let dot = rest.firstIndex(of: ".") {
      rest = rest[rest.index(after: dot)...]
      if let icon = byExtension[String(rest)] { return icon }
    }
    return "default"
  }

  static func isKnownName(_ file: String) -> Bool { byName[file.lowercased()] != nil }

  private static let byName = inverted([
    "agents": "agents.md",
    "babel": """
      .babelrc .babelrc.json babel.config.cjs babel.config.js babel.config.json
      babel.config.mjs
      """,
    "bash": ".bash_profile .bashrc .zprofile .zshenv .zshrc",
    "biome": "biome.json biome.jsonc",
    "browserslist": ".browserslistrc",
    "bun": "bun.lock bun.lockb bunfig.toml",
    "claude": "claude.md",
    "docker": """
      .dockerignore compose.yaml compose.yml docker-compose.override.yml
      docker-compose.yaml docker-compose.yml dockerfile
      """,
    "eslint": """
      .eslintignore .eslintrc .eslintrc.cjs .eslintrc.js .eslintrc.json
      .eslintrc.yaml .eslintrc.yml eslint.config.cjs eslint.config.js
      eslint.config.mjs eslint.config.mts eslint.config.ts
      """,
    "git": ".gitattributes .gitignore .gitkeep .gitmodules",
    "nextjs": "next.config.js next.config.mjs next.config.mts next.config.ts",
    "oxc": ".oxlintrc.json",
    "package": "package.json",
    "pnpm": "pnpm-lock.yaml pnpm-workspace.yaml",
    "postcss": """
      .postcssrc .postcssrc.json .postcssrc.yaml .postcssrc.yml postcss.config.cjs
      postcss.config.js postcss.config.mjs postcss.config.ts
      """,
    "prettier": """
      .prettierignore .prettierrc .prettierrc.cjs .prettierrc.js .prettierrc.json
      .prettierrc.mjs .prettierrc.toml .prettierrc.yaml .prettierrc.yml
      prettier.config.cjs prettier.config.js prettier.config.mjs
      """,
    "readme": "readme.md",
    "ruby": "gemfile rakefile",
    "stylelint": """
      .stylelintignore .stylelintrc .stylelintrc.cjs .stylelintrc.js
      .stylelintrc.json .stylelintrc.mjs .stylelintrc.yaml .stylelintrc.yml
      stylelint.config.cjs stylelint.config.js stylelint.config.mjs
      """,
    "svgo": "svgo.config.cjs svgo.config.js svgo.config.mjs svgo.config.ts",
    "tailwind": """
      tailwind.config.cjs tailwind.config.js tailwind.config.mjs tailwind.config.ts
      """,
    "terraform": ".terraform.lock.hcl",
    "tsconfig": "tsconfig.json",
    "vite": "vite.config.js vite.config.mjs vite.config.mts vite.config.ts",
    "webpack": """
      webpack.config.babel.js webpack.config.cjs webpack.config.js webpack.config.mjs
      webpack.config.ts
      """,
  ])

  private static let byExtension = inverted([
    "astro": "astro",
    "bash": "bash fish sh zsh",
    "c": "c h",
    "cpp": "cc cpp cxx hh hpp hxx inl",
    "css": "css less postcss",
    "database": "db sql sqlite sqlite3",
    "font": "eot woff woff2",
    "go": "go",
    "graphql": "gql graphql",
    "html": "htm html",
    "image": "avif bmp gif icns ico jpeg jpg png webp",
    "javascript": "js mjs",
    "json": "json jsonc",
    "markdown": "md mdx mdx.tsx",
    "python": "py pyi pyw pyx",
    "react": "jsx tsx",
    "ruby": "erb rake rb",
    "rust": "rs",
    "sass": "sass scss",
    "svelte": "svelte",
    "svg": "svg",
    "swift": "swift",
    "table": "csv tsv",
    "terraform": "tf tfstate tfvars",
    "text": "env env.development env.local env.production ini txt",
    "typescript": "cts mts ts",
    "vscode": "code-workspace",
    "vue": "vue",
    "wasm": "wasm",
    "yml": "yaml yml",
    "zig": "zig",
    "zip": "7z bz2 gz jar rar tar tgz zip",
  ])

  private static func inverted(_ table: [String: String]) -> [String: String] {
    var icons: [String: String] = [:]
    for (icon, names) in table {
      for name in names.split(whereSeparator: \.isWhitespace) { icons[String(name)] = icon }
    }
    return icons
  }
}
