/**
 * Writes the TextMate grammars and the two themes the highlighter reads.
 *
 *   node Scripts/sync-grammars.mjs <directory with node_modules>
 *
 * They come from the same `@shikijs/langs` and `@shikijs/themes` versions the other clients use
 * (`apps/mobile/package.json`), so code has the same colors everywhere. A grammar is raw deflate of
 * its JSON; `index.json` says which grammars a language needs.
 */
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";

const [source] = process.argv.slice(2);
if (!source) throw new Error("Usage: node Scripts/sync-grammars.mjs <directory with node_modules>");
const require = createRequire(path.resolve(source, "package.json"));
const load = async (id) => (await import(pathToFileURL(require.resolve(id)).href)).default;
const out = path.resolve(import.meta.dirname, "../Sources/RycoMarkdown/Resources/Grammars");

// The languages of the Expo app's highlighter (apps/mobile/src/features/review/shikiReviewHighlighter.ts).
const LANGUAGES =
  `astro bash c clojure cmake cpp csharp css dart diff docker elixir erlang fish fsharp
  go graphql groovy haskell hcl html ini java javascript json jsonc jsx kotlin less lua makefile
  markdown mdx nim nix objective-c ocaml perl php powershell prisma python r regex ruby rust scala
  scss shellscript sql svelte swift tex toml tsx typescript viml vue xml yaml zig`.split(/\s+/);
const THEMES = { light: "github-light-default", dark: "github-dark-default" };

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const written = new Set();
const languages = {};
for (const language of LANGUAGES) {
  const grammars = await load(`@shikijs/langs/${language}`);
  // The language's own grammar is the module's last; the ones before it are what it embeds.
  languages[language] = [...new Set(grammars.map((grammar) => grammar.name).reverse())].reverse();
  for (const grammar of grammars) {
    if (written.has(grammar.name)) continue;
    written.add(grammar.name);
    const { scopeName, patterns, repository, injections, injectTo, injectionSelector } = grammar;
    const kept = { scopeName, patterns, repository, injections, injectTo, injectionSelector };
    fs.writeFileSync(
      path.join(out, `${grammar.name}.z`),
      deflateRawSync(JSON.stringify(kept), { level: 9 }),
    );
  }
}
const themes = {};
for (const [scheme, name] of Object.entries(THEMES)) {
  const theme = await load(`@shikijs/themes/${name}`);
  themes[scheme] = {
    foreground: theme.colors["editor.foreground"],
    settings: (theme.settings ?? theme.tokenColors).filter((entry) => entry.scope),
  };
}
fs.writeFileSync(path.join(out, "index.json"), JSON.stringify({ languages, themes }));
fs.copyFileSync(
  path.join(path.dirname(require.resolve("@shikijs/langs/json")), "../LICENSE"),
  path.join(out, "LICENSE.txt"),
);
console.log(`${written.size} grammars for ${LANGUAGES.length} languages`);
