/**
 * Writes Shiki's own colors for some code, which the tests compare the native tokenizer with.
 *
 *   node Scripts/shiki-fixtures.mjs <directory with node_modules> <samples> <out.json>
 *
 * `samples` is a directory of files named `<language>.sample`. Besides the packages of
 * `sync-grammars.mjs` it needs `@shikijs/core` and `@shikijs/engine-oniguruma`.
 */
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const [source, samples, out] = process.argv.slice(2);
const require = createRequire(path.resolve(source, "package.json"));
const load = (id) => import(pathToFileURL(require.resolve(id)).href);
const { createHighlighterCore } = await load("@shikijs/core");
const { createOnigurumaEngine } = await load("@shikijs/engine-oniguruma");
const engine = await createOnigurumaEngine(load("@shikijs/engine-oniguruma/wasm-inlined"));
const themes = [];
for (const name of ["github-light-default", "github-dark-default"]) {
  themes.push((await load(`@shikijs/themes/${name}`)).default);
}

const result = [];
for (const file of fs.readdirSync(samples).sort()) {
  const language = path.basename(file, ".sample");
  const code = fs.readFileSync(path.join(samples, file), "utf8").replaceAll("\r\n", "\n");
  let grammars;
  try {
    grammars = (await load(`@shikijs/langs/${language}`)).default;
  } catch {
    console.log(`skipped ${language}`);
    continue;
  }
  const highlighter = await createHighlighterCore({ themes, langs: [grammars], engine });
  const byTheme = themes.map((theme) =>
    highlighter.codeToTokensBase(code, {
      lang: grammars.at(-1).name,
      theme: theme.name,
      tokenizeTimeLimit: 0,
    }),
  );
  // Both themes cut a line at the same places or finer; walk them together and join equal runs.
  const lines = byTheme[0].map((_, index) => {
    const [light, dark] = byTheme.map((tokens) =>
      tokens[index].flatMap((token) =>
        Array.from({ length: token.content.length }, () => [
          token.color.toUpperCase(),
          String(token.fontStyle),
        ]),
      ),
    );
    const runs = [];
    light.forEach(([color, style], position) => {
      const run = [color, dark[position][0], style, dark[position][1]];
      const last = runs.at(-1);
      if (last && last.slice(1).join() === run.join()) last[0] += 1;
      else runs.push([1, ...run]);
    });
    return runs.map(([length, ...rest]) => [String(length), ...rest]);
  });
  result.push({ language, code, lines });
  highlighter.dispose();
}
fs.writeFileSync(out, JSON.stringify(result));
console.log(`${result.length} samples`);
